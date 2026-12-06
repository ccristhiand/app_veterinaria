'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { puede } = require('../services/permisos.service');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { leerCitaProxima, crearCitaProxima, enlazarCita, avisarCitaNueva, textoCita, selectCita } = require('../services/cita-proxima.service');
const { obtenerBlobsExamenes, borrarBlobsExamenes } = require('./examenes.routes'); // ← NUEVO: limpiar archivos de exámenes en Azure

const router = Router();
router.use(authenticate);

// GET /api/v1/historia?mascota_id=X
router.get('/', async (req, res, next) => {
  try {
    const { mascota_id } = req.query;
    if (!mascota_id) return res.status(422).json({ success: false, message: 'mascota_id requerido.' });
    const ci = await selectCita(req, 'historia_clinica', 'h');
    const rows = await req.db.query(
      `SELECT h.*, u.nombre AS veterinario_nombre${ci.cols}
       FROM historia_clinica h
       JOIN usuarios u ON u.id = h.veterinario_id${ci.join}
       WHERE h.mascota_id = ?
       ORDER BY h.fecha DESC`, [mascota_id]
    );
    if (!rows.length) return res.json({ success: true, data: rows });

    // Recetas y seguimientos de todas las atenciones en 2 consultas en paralelo.
    // Antes eran 2 consultas por atención, una tras otra: con mucho historial la carga se volvía lenta.
    const ids    = rows.map(h => h.id);
    const marcas = ids.map(() => '?').join(',');
    const [recetas, seguimientos] = await Promise.all([
      req.db.query(
        `SELECT * FROM recetas WHERE historia_clinica_id IN (${marcas})
         ORDER BY historia_clinica_id, id`, ids
      ),
      req.db.query(
        `SELECT s.*, u.nombre AS veterinario_nombre
         FROM historia_seguimientos s
         JOIN usuarios u ON u.id = s.veterinario_id
         WHERE s.historia_id IN (${marcas})
         ORDER BY s.fecha ASC, s.id ASC`, ids
      ),
    ]);

    // Repartir a cada atención conservando el orden de cada consulta
    const porHistoria = new Map(rows.map(h => [h.id, h]));
    rows.forEach(h => { h.recetas = []; h.seguimientos = []; });
    recetas.forEach(r => porHistoria.get(r.historia_clinica_id)?.recetas.push(r));
    seguimientos.forEach(s => porHistoria.get(s.historia_id)?.seguimientos.push(s));

    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── GET /api/v1/historia/recientes ────────────────────────────────
// Histórico general de atenciones + seguimientos (todas las mascotas) por rango de fechas.
//   ?desde=YYYY-MM-DD&hasta=YYYY-MM-DD   (obligatorios)
//   &tipo=todos|atencion|seguimiento     (opcional, por defecto todos)
//   &veterinario_id=X                    (opcional)
//   &q=texto                             (opcional: mascota, propietario o DNI)
//   &limit=50&offset=0
// Va ANTES de '/:id' para que Express no tome "recientes" como un id.
router.get('/recientes', async (req, res, next) => {
  try {
    const reFecha = /^\d{4}-\d{2}-\d{2}$/;
    let { desde, hasta, tipo = 'todos', veterinario_id, q = '' } = req.query;
    if (!reFecha.test(desde || '') || !reFecha.test(hasta || '')) {
      return res.status(422).json({ success: false, message: 'desde y hasta son requeridos (YYYY-MM-DD).' });
    }
    if (desde > hasta) [desde, hasta] = [hasta, desde];
    const limit  = Math.min(parseInt(req.query.limit)  || 50, 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const vetId  = parseInt(veterinario_id) || null;
    const texto  = String(q || '').trim();

    // Filtros comunes (se aplican igual a atenciones y seguimientos)
    const filtros = (aliasFecha, aliasVet) => {
      let sql = ` AND ${aliasFecha} >= ? AND ${aliasFecha} < DATE_ADD(?, INTERVAL 1 DAY)`;
      const params = [desde, hasta];
      if (vetId) { sql += ` AND ${aliasVet} = ?`; params.push(vetId); }
      if (texto) {
        sql += ` AND (m.nombre LIKE ? OR p.nombre LIKE ? OR p.apellido LIKE ?
                  OR CONCAT(p.nombre,' ',p.apellido) LIKE ? OR p.dni LIKE ?)`;
        const like = '%' + texto + '%';
        params.push(like, like, like, like, like);
      }
      return { sql, params };
    };

    const fa = filtros('h.fecha', 'h.veterinario_id');
    const fs = filtros('s.fecha', 's.veterinario_id');

    const sqlAtenciones = `
      SELECT 'atencion' AS tipo, h.id AS historia_id, NULL AS seguimiento_id, h.fecha,
             h.motivo, h.diagnostico AS detalle, h.cita_id,
             h.mascota_id, m.nombre AS mascota_nombre, m.especie, m.foto_updated_at,
             CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
             h.veterinario_id, u.nombre AS veterinario_nombre
      FROM historia_clinica h
      JOIN mascotas m     ON m.id = h.mascota_id
      JOIN propietarios p ON p.id = m.propietario_id
      JOIN usuarios u     ON u.id = h.veterinario_id
      WHERE 1=1 ${fa.sql}`;

    const sqlSeguimientos = `
      SELECT 'seguimiento' AS tipo, s.historia_id, s.id AS seguimiento_id, s.fecha,
             h.motivo, s.evolucion AS detalle, h.cita_id,
             h.mascota_id, m.nombre AS mascota_nombre, m.especie, m.foto_updated_at,
             CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
             s.veterinario_id, u.nombre AS veterinario_nombre
      FROM historia_seguimientos s
      JOIN historia_clinica h ON h.id = s.historia_id
      JOIN mascotas m         ON m.id = h.mascota_id
      JOIN propietarios p     ON p.id = m.propietario_id
      JOIN usuarios u         ON u.id = s.veterinario_id
      WHERE 1=1 ${fs.sql}`;

    let sql, params;
    if (tipo === 'atencion')         { sql = sqlAtenciones;   params = [...fa.params]; }
    else if (tipo === 'seguimiento') { sql = sqlSeguimientos; params = [...fs.params]; }
    else { sql = sqlAtenciones + ' UNION ALL ' + sqlSeguimientos; params = [...fa.params, ...fs.params]; }

    // Pedimos 1 más para saber si hay más páginas
    const rows = await req.db.query(
      `SELECT * FROM (${sql}) t ORDER BY t.fecha DESC, t.historia_id DESC LIMIT ${limit + 1} OFFSET ${offset}`,
      params
    );
    const hayMas = rows.length > limit;
    if (hayMas) rows.pop();

    // Totales del rango (sin filtro de tipo) para los contadores
    const [{ total: totalAtenciones }] = await req.db.query(
      `SELECT COUNT(*) AS total FROM (${sqlAtenciones}) a`, fa.params);
    const [{ total: totalSeguimientos }] = await req.db.query(
      `SELECT COUNT(*) AS total FROM (${sqlSeguimientos}) b`, fs.params);

    // Veterinarios que atendieron en el rango (para el filtro)
    const fr = [desde, hasta, desde, hasta];
    const veterinarios = await req.db.query(
      `SELECT DISTINCT u.id, u.nombre FROM usuarios u
       WHERE u.id IN (
         SELECT veterinario_id FROM historia_clinica
          WHERE fecha >= ? AND fecha < DATE_ADD(?, INTERVAL 1 DAY)
         UNION
         SELECT veterinario_id FROM historia_seguimientos
          WHERE fecha >= ? AND fecha < DATE_ADD(?, INTERVAL 1 DAY)
       )
       ORDER BY u.nombre`, fr);

    return res.json({
      success: true,
      data   : rows,
      hay_mas: hayMas,
      totales: { atenciones: totalAtenciones, seguimientos: totalSeguimientos },
      veterinarios,
    });
  } catch (err) { next(err); }
});

// GET /api/v1/historia/:id
router.get('/:id', async (req, res, next) => {
  try {
    const [h] = await req.db.query(
      `SELECT h.*, u.nombre AS veterinario_nombre,
              m.nombre AS mascota_nombre, m.especie, m.raza, m.peso_kg,
              m.fecha_nacimiento,
              CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              p.telefono AS propietario_tel, p.dni
       FROM historia_clinica h
       JOIN usuarios u ON u.id = h.veterinario_id
       JOIN mascotas m ON m.id = h.mascota_id
       JOIN propietarios p ON p.id = m.propietario_id
       WHERE h.id = ?`, [req.params.id]
    );
    if (!h) return res.status(404).json({ success: false, message: 'Consulta no encontrada.' });
    h.recetas      = await req.db.query('SELECT * FROM recetas WHERE historia_clinica_id = ?', [h.id]);
    h.seguimientos = await req.db.query(
      `SELECT s.*, u.nombre AS veterinario_nombre
       FROM historia_seguimientos s
       JOIN usuarios u ON u.id = s.veterinario_id
       WHERE s.historia_id = ?
       ORDER BY s.fecha ASC`, [h.id]
    );
    return res.json({ success: true, data: h });
  } catch (err) { next(err); }
});

// POST /api/v1/historia
router.post('/', requirePermiso('historia.crear'), auditMiddleware('historia_clinica:creado', 'historia_clinica'), async (req, res, next) => {
  try {
    const { mascota_id, cita_id, fecha, motivo, anamnesis, exploracion,
            diagnostico, tratamiento, pruebas_complementarias,
            observaciones, peso_kg, temperatura_c, recetas } = req.body;

    if (!mascota_id || !motivo)
      return res.status(422).json({ success: false, message: 'mascota_id y motivo requeridos.' });

    // Cita de control (opcional): la fecha la elige el profesional
    const fechaAtencion = String(fecha || '').slice(0, 10) || null;
    const cp = await leerCitaProxima(req, req.body.cita_proxima,
      { tipo: 'medica', motivo: `Control: ${String(motivo).trim()}`, fechaMinima: fechaAtencion,
        notas: 'Control agendado al registrar la atención' });
    if (cp?.error) return res.status(cp.status).json({ success: false, code: cp.code, message: cp.message });

    const result = await req.db.withTransaction(async (conn) => {
      const [ins] = await conn.execute(
        `INSERT INTO historia_clinica
           (mascota_id, veterinario_id, cita_id, fecha, motivo, anamnesis,
            exploracion, diagnostico, tratamiento, pruebas_complementarias,
            observaciones, peso_kg, temperatura_c)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [mascota_id, req.user.id, cita_id||null, fecha||new Date(), motivo,
         anamnesis||null, exploracion||null, diagnostico||null, tratamiento||null,
         pruebas_complementarias||null, observaciones||null,
         peso_kg||null, temperatura_c||null]
      );
      const hId = ins.insertId;
      if (recetas?.length) {
        for (const r of recetas) {
          await conn.execute(
            'INSERT INTO recetas (historia_clinica_id, medicamento, dosis, frecuencia, duracion_dias, instrucciones) VALUES (?,?,?,?,?,?)',
            [hId, r.medicamento, r.dosis, r.frecuencia, r.duracion_dias||null, r.instrucciones||null]
          );
        }
      }
      if (cita_id) {
        await conn.execute("UPDATE citas SET estado='completada' WHERE id=?", [cita_id]);
      }
      const cita = cp ? await crearCitaProxima(conn, req, cp, mascota_id) : null;
      if (cita) await enlazarCita(conn, req, 'historia_clinica', hId, cita.id);
      return { id: hId, cita };
    });
    await avisarCitaNueva(req, result.cita);
    return res.status(201).json({ success: true,
      data: { id: result.id, cita_proxima_id: result.cita?.id || null },
      message: 'Atención registrada' + textoCita(result.cita) + '.' });
  } catch (err) { next(err); }
});

// PUT /api/v1/historia/:id
router.put('/:id', requirePermiso('historia.editar'), auditMiddleware('historia_clinica:actualizado', 'historia_clinica'), async (req, res, next) => {
  try {
    // Atenciones de otro profesional: solo con historia.editar_ajenas
    const [hc] = await req.db.query('SELECT veterinario_id FROM historia_clinica WHERE id = ?', [req.params.id]);
    if (!hc) return res.status(404).json({ success: false, message: 'Consulta no encontrada.' });
    if (hc.veterinario_id && hc.veterinario_id !== req.user.id && !puede(req, 'historia.editar_ajenas'))
      return res.status(403).json({ success: false, code: 'SIN_PERMISO', message: 'Solo puedes editar tus propias atenciones.' });
    const { motivo, anamnesis, exploracion, diagnostico, tratamiento,
            pruebas_complementarias, observaciones, peso_kg, temperatura_c, recetas } = req.body;

    await req.db.withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE historia_clinica SET motivo=?, anamnesis=?, exploracion=?,
         diagnostico=?, tratamiento=?, pruebas_complementarias=?,
         observaciones=?, peso_kg=?, temperatura_c=?
         WHERE id=?`,
        [motivo, anamnesis||null, exploracion||null, diagnostico||null,
         tratamiento||null, pruebas_complementarias||null,
         observaciones||null, peso_kg||null, temperatura_c||null, req.params.id]
      );
      if (recetas) {
        await conn.execute('DELETE FROM recetas WHERE historia_clinica_id = ?', [req.params.id]);
        for (const r of recetas) {
          await conn.execute(
            'INSERT INTO recetas (historia_clinica_id, medicamento, dosis, frecuencia, duracion_dias, instrucciones) VALUES (?,?,?,?,?,?)',
            [req.params.id, r.medicamento, r.dosis, r.frecuencia, r.duracion_dias||null, r.instrucciones||null]
          );
        }
      }
    });
    return res.json({ success: true, message: 'Consulta actualizada.' });
  } catch (err) { next(err); }
});

// ── SEGUIMIENTOS ──────────────────────────────────────────────────

// GET /api/v1/historia/:id/seguimientos
router.get('/:id/seguimientos', async (req, res, next) => {
  try {
    const rows = await req.db.query(
      `SELECT s.*, u.nombre AS veterinario_nombre
       FROM historia_seguimientos s
       JOIN usuarios u ON u.id = s.veterinario_id
       WHERE s.historia_id = ?
       ORDER BY s.fecha ASC`, [req.params.id]
    );
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// POST /api/v1/historia/:id/seguimientos
router.post('/:id/seguimientos', requirePermiso('historia.crear', 'historia.editar'), auditMiddleware('historia_clinica:actualizado', 'historia_clinica'), async (req, res, next) => {
  try {
    const { evolucion, tratamiento, pruebas_complementarias, observaciones, peso_kg, temperatura_c, fecha } = req.body;
    if (!evolucion?.trim())
      return res.status(422).json({ success: false, message: 'La evolución es obligatoria.' });
    const [historia] = await req.db.query('SELECT id FROM historia_clinica WHERE id = ?', [req.params.id]);
    if (!historia) return res.status(404).json({ success: false, message: 'Consulta no encontrada.' });
    const result = await req.db.query(
      `INSERT INTO historia_seguimientos
         (historia_id, veterinario_id, fecha, evolucion, tratamiento, pruebas_complementarias, observaciones, peso_kg, temperatura_c)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [req.params.id, req.user.id, fecha || new Date(),
       evolucion.trim(), tratamiento?.trim()||null, pruebas_complementarias?.trim()||null,
       observaciones?.trim()||null, peso_kg||null, temperatura_c||null]
    );
    return res.status(201).json({
      success: true,
      message: 'Seguimiento agregado correctamente.',
      data: { id: result.insertId },
    });
  } catch (err) { next(err); }
});

// PUT /api/v1/historia/:id/seguimientos/:segId
router.put('/:id/seguimientos/:segId', requirePermiso('historia.editar'), auditMiddleware('historia_clinica:actualizado', 'historia_clinica'), async (req, res, next) => {
  try {
    const { evolucion, tratamiento, pruebas_complementarias, observaciones, peso_kg, temperatura_c, fecha } = req.body;
    if (!evolucion?.trim())
      return res.status(422).json({ success: false, message: 'La evolución es obligatoria.' });
    const [seg] = await req.db.query(
      'SELECT id FROM historia_seguimientos WHERE id = ? AND historia_id = ?',
      [req.params.segId, req.params.id]
    );
    if (!seg) return res.status(404).json({ success: false, message: 'Seguimiento no encontrado.' });
    await req.db.query(
      `UPDATE historia_seguimientos SET
         fecha=?, evolucion=?, tratamiento=?, pruebas_complementarias=?, observaciones=?, peso_kg=?, temperatura_c=?
       WHERE id=?`,
      [fecha || new Date(), evolucion.trim(),
       tratamiento?.trim()||null, pruebas_complementarias?.trim()||null,
       observaciones?.trim()||null, peso_kg||null, temperatura_c||null, req.params.segId]
    );
    return res.json({ success: true, message: 'Seguimiento actualizado.' });
  } catch (err) { next(err); }
});

// DELETE /api/v1/historia/:id/seguimientos/:segId
router.delete('/:id/seguimientos/:segId', requirePermiso('historia.eliminar'), async (req, res, next) => {
  try {
    // ← NUEVO: guardar rutas de archivos de exámenes antes de borrar (los registros caen por CASCADE)
    const blobsExamenes = await obtenerBlobsExamenes(req.db, { seguimientoId: req.params.segId });
    await req.db.query(
      'DELETE FROM historia_seguimientos WHERE id = ? AND historia_id = ?',
      [req.params.segId, req.params.id]
    );
    borrarBlobsExamenes(blobsExamenes); // fire & forget
    return res.json({ success: true, message: 'Seguimiento eliminado.' });
  } catch (err) { next(err); }
});

// DELETE /api/v1/historia/:id
router.delete('/:id', requirePermiso('historia.eliminar'), auditMiddleware('historia_clinica:eliminado', 'historia_clinica'), async (req, res, next) => {
  try {
    const [h] = await req.db.query('SELECT id FROM historia_clinica WHERE id = ?', [req.params.id]);
    if (!h) return res.status(404).json({ success: false, message: 'Consulta no encontrada.' });
    // ← NUEVO: guardar rutas de archivos de exámenes antes de borrar (los registros caen por CASCADE)
    const blobsExamenes = await obtenerBlobsExamenes(req.db, { historiaId: req.params.id });
    await req.db.withTransaction(async (conn) => {
      await conn.execute('DELETE FROM historia_seguimientos WHERE historia_id = ?', [req.params.id]);
      await conn.execute('DELETE FROM recetas WHERE historia_clinica_id = ?', [req.params.id]);
      await conn.execute('DELETE FROM historia_clinica WHERE id = ?', [req.params.id]);
    });
    borrarBlobsExamenes(blobsExamenes); // fire & forget
    return res.json({ success: true, message: 'Consulta eliminada correctamente.' });
  } catch (err) { next(err); }
});

// ── GET /api/v1/historia/:id/receta-pdf ──────────────────────
router.get('/:id/receta-pdf', async (req, res, next) => {
  try {
    // Auth: acepta token por query param o por header Authorization
    const token = req.query.token || req.headers.authorization?.replace('Bearer ','');
    if (!token) return res.status(401).send('<h1>No autorizado</h1>');
    const jwt = require('jsonwebtoken');
    try {
      req.user = jwt.verify(token, process.env.JWT_SECRET);
    } catch { return res.status(401).send('<h1>Token inválido o expirado</h1>'); }

    // 1. Obtener historia con recetas
    const [historia] = await req.db.query(
      `SELECT h.*, u.nombre AS vet_nombre, u.email AS vet_email,
              m.nombre AS mascota_nombre, m.especie, m.raza, m.peso_kg,
              m.fecha_nacimiento,
              CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              p.telefono AS propietario_tel, p.dni
       FROM historia_clinica h
       JOIN usuarios u ON u.id = h.veterinario_id
       JOIN mascotas m ON m.id = h.mascota_id
       JOIN propietarios p ON p.id = m.propietario_id
       WHERE h.id = ?`, [req.params.id]
    );
    if (!historia) return res.status(404).json({ success:false, message:'Consulta no encontrada.' });

    const recetas = await req.db.query(
      'SELECT * FROM recetas WHERE historia_clinica_id = ?', [req.params.id]
    );
    if (!recetas.length) return res.status(422).json({ success:false, message:'Sin recetas para imprimir.' });

    // 2. Datos de la clínica
    const [empresa] = await req.db.query(
      'SELECT nombre, ruc, direccion, telefono, email, logo_url, igv_porcentaje FROM empresa_config LIMIT 1'
    );

    // 3. Calcular edad mascota
    let edad = '';
    if (historia.fecha_nacimiento) {
      const diff = Math.floor((new Date() - new Date(historia.fecha_nacimiento)) / (1000*60*60*24*365));
      edad = diff < 1 ? 'Menos de 1 año' : diff === 1 ? '1 año' : diff + ' años';
    }

    // 4. Generar HTML de la receta
    const fecha = new Date(historia.fecha).toLocaleDateString('es-PE', {
      day:'numeric', month:'long', year:'numeric'
    });

    const recetasHtml = recetas.map((r, i) => `
      <div style="margin-bottom:1rem;padding-bottom:1rem;border-bottom:1px solid #e5e7eb">
        <p style="font-weight:700;font-size:14px;margin-bottom:.3rem">${i+1}. ${r.medicamento}</p>
        <p style="font-size:13px;color:#374151;margin:.2rem 0">
          <strong>Dosis:</strong> ${r.dosis}
        </p>
        <p style="font-size:13px;color:#374151;margin:.2rem 0">
          <strong>Frecuencia:</strong> ${r.frecuencia}
        </p>
        ${r.duracion_dias ? `<p style="font-size:13px;color:#374151;margin:.2rem 0"><strong>Duración:</strong> ${r.duracion_dias} días</p>` : ''}
        ${r.instrucciones ? `<p style="font-size:12px;color:#6b7280;margin-top:.3rem;font-style:italic">📝 ${r.instrucciones}</p>` : ''}
      </div>
    `).join('');

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8"/>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Helvetica Neue',Arial,sans-serif; font-size:13px; color:#1f2937; padding:40px; max-width:680px; margin:0 auto; }
    .header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:24px; padding-bottom:16px; border-bottom:3px solid #15803d; }
    .logo-area { display:flex; align-items:center; gap:12px; }
    .logo { width:60px; height:60px; object-fit:contain; }
    .clinica-nombre { font-size:20px; font-weight:800; color:#15803d; }
    .clinica-info { font-size:11px; color:#6b7280; margin-top:4px; }
    .titulo { text-align:center; margin:20px 0; }
    .titulo h1 { font-size:16px; font-weight:700; text-transform:uppercase; letter-spacing:.15em; color:#1f2937; }
    .titulo p { font-size:12px; color:#6b7280; margin-top:4px; }
    .seccion { margin-bottom:20px; }
    .seccion-titulo { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.1em; color:#6b7280; margin-bottom:8px; padding-bottom:4px; border-bottom:1px solid #e5e7eb; }
    .grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
    .campo { margin-bottom:6px; }
    .campo-label { font-size:10px; color:#9ca3af; text-transform:uppercase; }
    .campo-valor { font-size:13px; font-weight:600; color:#1f2937; }
    .recetas-box { background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:16px; margin:20px 0; }
    .recetas-titulo { font-size:13px; font-weight:700; color:#15803d; margin-bottom:12px; }
    .firma-area { margin-top:40px; display:flex; justify-content:flex-end; }
    .firma-box { text-align:center; min-width:200px; }
    .firma-linea { border-top:1px solid #374151; margin-bottom:6px; }
    .firma-nombre { font-size:13px; font-weight:700; }
    .firma-cargo { font-size:11px; color:#6b7280; }
    .footer { margin-top:30px; padding-top:12px; border-top:1px solid #e5e7eb; text-align:center; font-size:10px; color:#9ca3af; }
    @media print {
      body { padding:20px; }
      @page { margin:1cm; }
    }
  </style>
</head>
<body>
  <!-- Header con branding -->
  <div class="header">
    <div class="logo-area">
      ${empresa?.logo_url ? `<img src="${empresa.logo_url}" class="logo" alt="Logo"/>` : ''}
      <div>
        <div class="clinica-nombre">${empresa?.nombre || 'VetClinic'}</div>
        <div class="clinica-info">
          ${empresa?.ruc ? `RUC: ${empresa.ruc}<br/>` : ''}
          ${empresa?.direccion ? `${empresa.direccion}<br/>` : ''}
          ${empresa?.telefono ? `Tel: ${empresa.telefono}` : ''}
          ${empresa?.email ? ` · ${empresa.email}` : ''}
        </div>
      </div>
    </div>
    <div style="text-align:right;font-size:11px;color:#6b7280">
      <div style="font-weight:700;font-size:13px;color:#1f2937">RECETA MÉDICA</div>
      <div>Lima, ${fecha}</div>
      <div>Nº HC-${String(historia.id).padStart(5,'0')}</div>
    </div>
  </div>

  <!-- Datos del paciente -->
  <div class="seccion">
    <div class="seccion-titulo">Datos del Paciente</div>
    <div class="grid-2">
      <div>
        <div class="campo">
          <div class="campo-label">Nombre</div>
          <div class="campo-valor">${historia.mascota_nombre}</div>
        </div>
        <div class="campo">
          <div class="campo-label">Especie / Raza</div>
          <div class="campo-valor">${historia.especie}${historia.raza ? ' · '+historia.raza : ''}</div>
        </div>
      </div>
      <div>
        <div class="campo">
          <div class="campo-label">Peso</div>
          <div class="campo-valor">${historia.peso_kg ? historia.peso_kg+' kg' : '—'}</div>
        </div>
        <div class="campo">
          <div class="campo-label">Edad</div>
          <div class="campo-valor">${edad || '—'}</div>
        </div>
      </div>
    </div>
  </div>

  <!-- Datos del propietario -->
  <div class="seccion">
    <div class="seccion-titulo">Propietario</div>
    <div class="grid-2">
      <div class="campo">
        <div class="campo-label">Nombre</div>
        <div class="campo-valor">${historia.propietario_nombre}</div>
      </div>
      <div class="campo">
        <div class="campo-label">DNI / Teléfono</div>
        <div class="campo-valor">${historia.dni || '—'} · ${historia.propietario_tel || '—'}</div>
      </div>
    </div>
  </div>

  ${historia.diagnostico ? `
  <div class="seccion">
    <div class="seccion-titulo">Diagnóstico</div>
    <p style="font-size:13px;color:#1f2937;line-height:1.5">${historia.diagnostico}</p>
  </div>` : ''}

  <!-- Recetas -->
  <div class="recetas-box">
    <div class="recetas-titulo">💊 Prescripción Médica</div>
    ${recetasHtml}
  </div>

  <!-- Firma del veterinario -->
  <div class="firma-area">
    <div class="firma-box">
      <div style="height:50px"></div>
      <div class="firma-linea"></div>
      <div class="firma-nombre">Dr/a. ${historia.vet_nombre}</div>
      <div class="firma-cargo">Médico Veterinario</div>
    </div>
  </div>

  <div class="footer">
    ${empresa?.nombre || 'VetClinic'} · ${empresa?.direccion || ''} · ${empresa?.telefono || ''}
    <br/>Documento generado el ${new Date().toLocaleString('es-PE')}
  </div>

  <script>window.onload = function(){ window.print(); }</script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="receta_${req.params.id}.html"`);
    return res.send(html);

  } catch (err) { next(err); }
});

module.exports = router;