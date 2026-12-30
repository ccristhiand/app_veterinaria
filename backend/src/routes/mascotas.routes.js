'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditLog, auditMiddleware, auditAuth } = require('../middlewares/audit.middleware');
const { borrarFotoBlob } = require('./mascotas-foto.routes'); // ← NUEVO: limpiar foto en Azure al eliminar

const { conEstado, errorNacimiento } = require('../services/mascota.service');
const { hoyEn } = require('../services/cita-proxima.service');
const { tablaExiste } = require('../services/esquema.service');
const { emitirTenant } = require('../sockets/emitir');

const router = Router();
router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const { search = '', page = 1, limit = 20 } = req.query;
    const limitN  = Math.min(parseInt(limit) || 20, 100);
    const offsetN = (Math.max(parseInt(page) || 1, 1) - 1) * limitN;
    const q = `%${search}%`;
    // También por teléfono del propietario: "987 654 321", "987-654-321" o "+51987654321"
    const digitos = String(search).replace(/\D/g, '');
    // ?estado=activa | fallecida (sin él, todas). Clínicas sin la v34: no hay fallecidas
    const { estado } = req.query;
    const hayEstado  = await conEstado(req);
    const filtroEstado = !['activa', 'fallecida'].includes(estado) ? ''
      : hayEstado ? ` AND m.estado = '${estado}'` : estado === 'fallecida' ? ' AND 1 = 0' : '';
    const where = `WHERE (m.nombre LIKE ? OR m.raza LIKE ? OR m.microchip LIKE ?
          OR p.nombre LIKE ? OR p.apellido LIKE ? OR p.dni LIKE ? OR p.telefono LIKE ?` +
      (digitos.length >= 3 ? ` OR REPLACE(REPLACE(REPLACE(p.telefono, ' ', ''), '-', ''), '+', '') LIKE ?` : '') + ')' + filtroEstado;
    const params = [q, q, q, q, q, q, q, ...(digitos.length >= 3 ? [`%${digitos}%`] : [])];

    const rows = await req.db.query(
      `SELECT m.*, CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              p.telefono, p.dni AS propietario_dni
       FROM mascotas m
       JOIN propietarios p ON p.id = m.propietario_id
       ${where}
       ORDER BY m.nombre
       LIMIT ${limitN} OFFSET ${offsetN}`,
      params
    );

    const [{ total }] = await req.db.query(
      `SELECT COUNT(*) AS total
       FROM mascotas m
       JOIN propietarios p ON p.id = m.propietario_id
       ${where}`,
      params
    );

    return res.json({ success: true, data: rows, total, page: parseInt(page), limit: limitN, con_estado: hayEstado });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const [m] = await req.db.query(
      `SELECT m.*, CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              p.telefono, p.email, p.dni AS propietario_dni
       FROM mascotas m
       JOIN propietarios p ON p.id = m.propietario_id
       WHERE m.id = ?`,
      [req.params.id]
    );
    if (!m) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });

    const vacunas = await req.db.query(
      `SELECT v.*, u.nombre AS veterinario_nombre
       FROM vacunas v JOIN usuarios u ON u.id = v.veterinario_id
       WHERE v.mascota_id = ? ORDER BY v.fecha_aplicacion DESC LIMIT 10`,
      [req.params.id]
    );
    return res.json({ success: true, data: { ...m, vacunas } });
  } catch (err) { next(err); }
});

router.post('/', requirePermiso('mascotas.crear'), auditMiddleware('mascotas:creado', 'mascotas'), async (req, res, next) => {
  try {
    const { propietario_id, nombre, especie, raza, sexo, fecha_nacimiento,
            peso_kg, color, microchip, alergias, alertas_medicas } = req.body;
    if (!propietario_id) return res.status(422).json({ success: false, message: 'propietario_id requerido.' });
    if (!nombre?.trim()) return res.status(422).json({ success: false, message: 'Nombre obligatorio.' });
    if (!especie)        return res.status(422).json({ success: false, message: 'Especie obligatoria.' });
    const errNac = errorNacimiento(fecha_nacimiento);
    if (errNac)          return res.status(422).json({ success: false, message: errNac });

    const result = await req.db.query(
      `INSERT INTO mascotas (propietario_id, nombre, especie, raza, sexo, fecha_nacimiento,
       peso_kg, color, microchip, alergias, alertas_medicas)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [propietario_id, nombre.trim(), especie, raza?.trim()||null,
       sexo||'desconocido', fecha_nacimiento||null, peso_kg||null,
       color?.trim()||null, microchip?.trim()||null,
       alergias?.trim()||null, alertas_medicas?.trim()||null]
    );
    return res.status(201).json({ success: true, data: { id: result.insertId } });
  } catch (err) { next(err); }
});

router.put('/:id', requirePermiso('mascotas.editar'), auditMiddleware('mascotas:actualizado', 'mascotas'), async (req, res, next) => {
  try {
    const { nombre, especie, raza, sexo, fecha_nacimiento,
            peso_kg, color, microchip, alergias, alertas_medicas } = req.body;
    if (!nombre?.trim()) return res.status(422).json({ success: false, message: 'Nombre obligatorio.' });
    if (!especie)        return res.status(422).json({ success: false, message: 'Especie obligatoria.' });
    const errNac = errorNacimiento(fecha_nacimiento);
    if (errNac)          return res.status(422).json({ success: false, message: errNac });

    await req.db.query(
      `UPDATE mascotas SET nombre=?, especie=?, raza=?, sexo=?, fecha_nacimiento=?,
       peso_kg=?, color=?, microchip=?, alergias=?, alertas_medicas=? WHERE id=?`,
      [nombre.trim(), especie, raza?.trim()||null, sexo||'desconocido',
       fecha_nacimiento||null, peso_kg||null, color?.trim()||null,
       microchip?.trim()||null, alergias?.trim()||null,
       alertas_medicas?.trim()||null, req.params.id]
    );
    return res.json({ success: true, message: 'Mascota actualizada.' });
  } catch (err) { next(err); }
});

// ── Fallecimiento (v34) ───────────────────────────────────────────
const SIN_V34 = { success: false, code: 'SIN_MIGRACION', message: 'Esta función aún no está activada en tu clínica. Contacta a soporte.' };

// Citas por atender de hoy en adelante: son las que se cancelan al registrar el fallecimiento
const CITAS_POR_ATENDER = `FROM citas c WHERE c.mascota_id = ? AND c.estado IN ('pendiente','confirmada') AND c.fecha_hora >= ?`;

// GET /api/v1/mascotas/:id/fallecimiento — datos para la ventana (y citas que se cancelarían)
router.get('/:id/fallecimiento', requirePermiso('mascotas.editar'), async (req, res, next) => {
  try {
    if (!(await conEstado(req))) return res.status(409).json(SIN_V34);
    const [m] = await req.db.query(
      `SELECT id, nombre, especie, estado, causa_fallecimiento,
              DATE_FORMAT(fecha_fallecimiento, '%Y-%m-%d') AS fecha_fallecimiento
         FROM mascotas WHERE id = ?`, [req.params.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });
    const citas = await req.db.query(
      `SELECT c.id, c.fecha_hora, c.motivo ${CITAS_POR_ATENDER} ORDER BY c.fecha_hora`, [m.id, `${hoyEn(req)} 00:00:00`]);
    return res.json({ success: true, data: { ...m, citas } });
  } catch (err) { next(err); }
});

// POST /api/v1/mascotas/:id/fallecimiento   { fecha:'YYYY-MM-DD', causa? }
// Si ya estaba registrada, corrige la fecha o la causa.
router.post('/:id/fallecimiento', requirePermiso('mascotas.editar'), auditMiddleware('mascotas:fallecimiento', 'mascotas'), async (req, res, next) => {
  try {
    if (!(await conEstado(req))) return res.status(409).json(SIN_V34);
    const fecha = String(req.body.fecha || '');
    const causa = String(req.body.causa || '').trim().slice(0, 500) || null;
    const hoy   = hoyEn(req);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(fecha)))
      return res.status(422).json({ success: false, message: 'Indica la fecha del fallecimiento.' });
    if (fecha > hoy) return res.status(422).json({ success: false, message: 'La fecha del fallecimiento no puede ser futura.' });

    const [m] = await req.db.query(
      "SELECT id, nombre, DATE_FORMAT(fecha_nacimiento, '%Y-%m-%d') AS nacimiento FROM mascotas WHERE id = ?", [req.params.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });
    if (m.nacimiento && fecha < m.nacimiento)
      return res.status(422).json({ success: false, message: 'El fallecimiento no puede ser anterior a la fecha de nacimiento.' });

    const canceladas = await req.db.withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE mascotas SET estado='fallecida', fecha_fallecimiento=?, causa_fallecimiento=?, fallecimiento_por_id=? WHERE id=?`,
        [fecha, causa, req.user.id, m.id]);
      const [citas] = await conn.execute(`SELECT c.id ${CITAS_POR_ATENDER} FOR UPDATE`, [m.id, `${hoy} 00:00:00`]);
      for (const c of citas) await conn.execute("UPDATE citas SET estado='cancelada' WHERE id=?", [c.id]);
      return citas.map(c => c.id);
    });

    if (req.app.get('io')) for (const id of canceladas)
      emitirTenant(req, 'cita:actualizada', { type: 'cita:actualizada', payload: { id, estado: 'cancelada' } });
    const n = canceladas.length;
    return res.json({
      success: true, data: { citas_canceladas: n },
      message: `Fallecimiento de ${m.nombre} registrado` + (n ? ` · ${n} cita${n > 1 ? 's canceladas' : ' cancelada'}` : '') + '.',
    });
  } catch (err) { next(err); }
});

// DELETE /api/v1/mascotas/:id/fallecimiento — se marcó por error (las citas canceladas no se restauran)
router.delete('/:id/fallecimiento', requirePermiso('mascotas.editar'), auditMiddleware('mascotas:fallecimiento_revertido', 'mascotas'), async (req, res, next) => {
  try {
    if (!(await conEstado(req))) return res.status(409).json(SIN_V34);
    const [m] = await req.db.query('SELECT nombre FROM mascotas WHERE id = ?', [req.params.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });
    await req.db.query(
      `UPDATE mascotas SET estado='activa', fecha_fallecimiento=NULL, causa_fallecimiento=NULL, fallecimiento_por_id=NULL WHERE id=?`,
      [req.params.id]);
    return res.json({ success: true, message: `${m.nombre} vuelve a estar activa.` });
  } catch (err) { next(err); }
});

// Registros que impiden eliminar la mascota
async function vinculosDe(req) {
  // Verificar registros vinculados
  const checks = await Promise.all([
    req.db.query('SELECT COUNT(*) AS n FROM citas WHERE mascota_id = ?', [req.params.id]),
    req.db.query('SELECT COUNT(*) AS n FROM historia_clinica WHERE mascota_id = ?', [req.params.id]),
    req.db.query('SELECT COUNT(*) AS n FROM desparasitaciones WHERE mascota_id = ?', [req.params.id]),
    req.db.query('SELECT COUNT(*) AS n FROM vacunas WHERE mascota_id = ?', [req.params.id]),
    req.db.query('SELECT COUNT(*) AS n FROM servicios_estetica WHERE mascota_id = ?', [req.params.id]),
  ]);

  const [citas, historia, desparasitaciones, vacunas, estetica] = checks.map(r => r[0].n);
  const impedimentos = [];

  if (citas          > 0) impedimentos.push(`${citas} cita${citas > 1 ? 's' : ''}`);
  if (historia       > 0) impedimentos.push(`${historia} registro${historia > 1 ? 's' : ''} de historia clínica`);
  if (desparasitaciones > 0) impedimentos.push(`${desparasitaciones} desparasitación${desparasitaciones > 1 ? 'es' : ''}`);
  if (vacunas        > 0) impedimentos.push(`${vacunas} vacuna${vacunas > 1 ? 's' : ''}`);
  if (estetica       > 0) impedimentos.push(`${estetica} servicio${estetica > 1 ? 's' : ''} de estética`);

  // Informes médicos emitidos (v34): quedan aunque se elimine la atención
  if (await tablaExiste(req, 'informes_medicos')) {
    const [{ n }] = await req.db.query('SELECT COUNT(*) AS n FROM informes_medicos WHERE mascota_id = ?', [req.params.id]);
    if (n > 0) impedimentos.push(`${n} informe${n > 1 ? 's' : ''} médico${n > 1 ? 's' : ''} emitido${n > 1 ? 's' : ''}`);
  }
  return { impedimentos, detalle: { citas, historia, desparasitaciones, vacunas, estetica } };
}
const mensajeVinculos = (nombre, impedimentos) =>
  `No se puede eliminar a ${nombre} porque tiene: ${impedimentos.join(', ')}. Elimina primero esos registros.`;

// GET /api/v1/mascotas/:id/eliminacion — ¿se puede eliminar? Solo consulta: la ventana de confirmación lo usa
router.get('/:id/eliminacion', requirePermiso('mascotas.eliminar'), async (req, res, next) => {
  try {
    const [m] = await req.db.query('SELECT nombre FROM mascotas WHERE id = ?', [req.params.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });
    const { impedimentos, detalle } = await vinculosDe(req);
    const puede = !impedimentos.length;
    return res.json({ success: true, data: { puede, detalle, message: puede ? null : mensajeVinculos(m.nombre, impedimentos) } });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/mascotas/:id ───────────────────────────────────
router.delete('/:id', requirePermiso('mascotas.eliminar'), auditMiddleware('mascotas:eliminado', 'mascotas'), async (req, res, next) => {
  try {
    const [masc] = await req.db.query('SELECT id, nombre, foto_blob FROM mascotas WHERE id = ?', [req.params.id]);
    if (!masc) return res.status(404).json({ success: false, message: 'Mascota no encontrada.' });

    const { impedimentos, detalle } = await vinculosDe(req);
    if (impedimentos.length > 0) {
      return res.status(409).json({
        success      : false,
        code         : 'TIENE_REGISTROS',
        message      : mensajeVinculos(masc.nombre, impedimentos),
        detalle,
      });
    }

    // Sin registros vinculados — eliminar también el carnet digital si existe
    await req.db.query('DELETE FROM carnets_digitales WHERE mascota_id = ?', [req.params.id]);
    await req.db.query('DELETE FROM mascotas WHERE id = ?', [req.params.id]);
    if (masc.foto_blob) borrarFotoBlob(masc.foto_blob); // ← NUEVO: fire & forget
    return res.json({ success: true, message: 'Mascota eliminada correctamente.' });
  } catch (err) { next(err); }
});

module.exports = router;