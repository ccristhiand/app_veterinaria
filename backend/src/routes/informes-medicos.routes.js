'use strict';

/**
 * Informes médicos de una atención (migración v34). Montado en /api/v1/historia.
 *
 *   GET  /:id/informes/borrador   → datos y textos de la atención, listos para corregir
 *   GET  /:id/informes            → informes ya emitidos de esa atención
 *   POST /:id/informes            → emite: guarda el informe tal como sale  { veterinario_id?, secciones:[{titulo,texto}] }
 *   POST /:id/informes/previa     → mismo body: devuelve el PDF sin guardar nada
 *   GET  /informes/:informeId/pdf → PDF de un informe emitido
 */
const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { columnaExiste, tablaExiste } = require('../services/esquema.service');
const { edadTexto } = require('../services/mascota.service');
const { hoyEn } = require('../services/cita-proxima.service');
const informe = require('../services/informe-medico.service');

const router = Router();
router.use(authenticate);

const SIN_V34 = { success: false, code: 'SIN_MIGRACION', message: 'Los informes médicos aún no están activados en tu clínica. Contacta a soporte.' };
const hayInformes = req => tablaExiste(req, 'informes_medicos');

const MAX_SECCIONES = 15, MAX_TEXTO = 20000;

// Mismo criterio que el carnet y los consentimientos: el logo de la clínica en el SaaS, y si no, el de Configuración
async function logoDe(req) {
  if (req.tenant?.logo_url) return req.tenant.logo_url;
  const [e] = await req.db.query('SELECT logo_url FROM empresa_config LIMIT 1');
  return e?.logo_url || null;
}

/** Datos fijos del informe (clínica, paciente, tutor…) leídos de la atención. null si no existe. */
async function datosAtencion(req, id) {
  const [h] = await req.db.query(
    `SELECT h.*, DATE_FORMAT(h.fecha, '%Y-%m-%d') AS fecha_atencion, u.nombre AS veterinario_nombre
       FROM historia_clinica h JOIN usuarios u ON u.id = h.veterinario_id WHERE h.id = ?`, [id]);
  if (!h) return null;
  const conEstado = await columnaExiste(req, 'mascotas', 'estado');
  const [m] = await req.db.query(
    `SELECT m.id, m.nombre, m.especie, m.raza, m.sexo, m.fecha_nacimiento, m.peso_kg,
            ${conEstado ? "m.estado, m.causa_fallecimiento, DATE_FORMAT(m.fecha_fallecimiento, '%Y-%m-%d') AS fecha_fallecimiento," : ''}
            p.nombre AS prop_nombre, p.apellido AS prop_apellido, p.razon_social, p.tipo_documento, p.dni, p.ruc
       FROM mascotas m JOIN propietarios p ON p.id = m.propietario_id WHERE m.id = ?`, [h.mascota_id]);
  const [e] = await req.db.query('SELECT nombre, ruc, direccion, distrito, telefono, email FROM empresa_config LIMIT 1');
  const doc = m.tipo_documento === 'RUC' ? (m.ruc || m.dni) : (m.dni || m.ruc);
  return {
    historia: h, mascota: m,
    fijos: {
      clinica: {
        nombre: e?.nombre || req.tenant?.nombre_clinica || 'Clínica Veterinaria', ruc: e?.ruc || null,
        direccion: [e?.direccion, e?.distrito].filter(Boolean).join(', ') || null,
        telefono: e?.telefono || null, email: e?.email || null,
      },
      paciente: {
        nombre: m.nombre, especie: m.especie, raza: m.raza, sexo: m.sexo,
        edad: edadTexto(m.fecha_nacimiento, new Date(h.fecha)),
        peso_kg: h.peso_kg || m.peso_kg || null, temperatura_c: h.temperatura_c || null,
      },
      tutor: {
        nombre: [m.prop_nombre, m.prop_apellido].filter(Boolean).join(' ').trim() || m.razon_social || '',
        documento: doc ? `${m.ruc === doc ? 'RUC' : (m.tipo_documento || 'DNI')} ${doc}` : '',
      },
      fecha_atencion: h.fecha_atencion, tratante: h.veterinario_nombre,
    },
  };
}

async function medico(req, id) {
  const col = await columnaExiste(req, 'usuarios', 'colegiatura');
  const [u] = await req.db.query(`SELECT id, nombre${col ? ', colegiatura' : ''} FROM usuarios WHERE id = ?`, [id]);
  return u || null;
}

router.get('/:id/informes/borrador', requirePermiso('historia.crear', 'historia.editar'), async (req, res, next) => {
  try {
    if (!(await hayInformes(req))) return res.status(409).json(SIN_V34);
    const d = await datosAtencion(req, req.params.id);
    if (!d) return res.status(404).json({ success: false, message: 'Consulta no encontrada.' });
    const id = d.historia.id;
    const [recetas, seguimientos, examenes, vet, logoUrl] = await Promise.all([
      req.db.query('SELECT medicamento, dosis, frecuencia, duracion_dias FROM recetas WHERE historia_clinica_id = ? ORDER BY id', [id]),
      req.db.query(
        `SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, evolucion, tratamiento, pruebas_complementarias, observaciones, peso_kg, temperatura_c
           FROM historia_seguimientos s WHERE s.historia_id = ? ORDER BY s.fecha, s.id`, [id]),
      req.db.query('SELECT nombre_examen FROM historia_examenes WHERE historia_id = ? ORDER BY fecha, id', [id]),
      medico(req, d.historia.veterinario_id),
      logoDe(req),
    ]);

    // Lo que conviene revisar antes de entregar el informe
    const avisos = [];
    if (seguimientos.length && seguimientos[0].fecha < d.fijos.fecha_atencion)
      avisos.push(`La atención tiene fecha ${informe.fechaLarga(d.fijos.fecha_atencion)}, pero hay seguimientos anteriores (desde el ${informe.fechaLarga(seguimientos[0].fecha)}). Revisa las fechas.`);
    if (!logoUrl) avisos.push('La clínica no tiene logo en Configuración: el informe saldrá solo con el nombre.');
    else if (!(await informe.leerLogo(logoUrl))) avisos.push('No se pudo usar el logo de la clínica (debe ser PNG o JPG): el informe saldrá solo con el nombre.');
    if (!vet?.colegiatura) avisos.push('El médico no tiene N.° de colegiatura; se agrega en Usuarios.');

    return res.json({ success: true, data: {
      ...d.fijos, fecha_emision: hoyEn(req),
      medico: { id: vet?.id, nombre: vet?.nombre, colegiatura: vet?.colegiatura || null },
      secciones: informe.borrador({ historia: d.historia, mascota: d.mascota, seguimientos, recetas, examenes }),
      avisos,
    } });
  } catch (err) { next(err); }
});

/** Valida el body y arma el informe completo: { status, message } o { contenido, historiaId, mascotaId, vetId } */
async function armarInforme(req) {
  const error = (message, status = 422) => ({ status, message });
  if (!Array.isArray(req.body.secciones) || req.body.secciones.length > MAX_SECCIONES)
    return error('El contenido del informe no es válido.');
  const secciones = req.body.secciones
    .map(s => ({ titulo: String(s?.titulo || '').trim().slice(0, 100), texto: String(s?.texto || '').trim() }))
    .filter(s => s.titulo && s.texto);
  if (!secciones.length) return error('El informe está vacío: completa al menos una sección.');
  const larga = secciones.find(s => s.texto.length > MAX_TEXTO);
  if (larga) return error(`"${larga.titulo}" es demasiado larga (máx. ${MAX_TEXTO} caracteres).`);

  const d = await datosAtencion(req, req.params.id);
  if (!d) return error('Consulta no encontrada.', 404);
  const vet = await medico(req, parseInt(req.body.veterinario_id, 10) || d.historia.veterinario_id);
  if (!vet) return error('El médico elegido no existe.');
  return {
    historiaId: d.historia.id, mascotaId: d.mascota.id, vetId: vet.id,
    contenido: {
      ...d.fijos, fecha_emision: hoyEn(req), secciones, logo_url: await logoDe(req),
      medico: { nombre: vet.nombre, colegiatura: vet.colegiatura || null },
    },
  };
}

async function enviarPDF(res, contenido, archivo) {
  const pdf = await informe.generarPDF(contenido, await informe.leerLogo(contenido.logo_url));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${archivo}.pdf"`);
  return res.send(pdf);
}

router.get('/:id/informes', requirePermiso('historia.ver'), async (req, res, next) => {
  try {
    if (!(await hayInformes(req))) return res.json({ success: true, data: [] });
    const rows = await req.db.query(
      `SELECT i.id, DATE_FORMAT(i.fecha_emision, '%Y-%m-%d') AS fecha_emision, i.created_at,
              v.nombre AS veterinario_nombre, u.nombre AS emitido_por
         FROM informes_medicos i
         JOIN usuarios v ON v.id = i.veterinario_id
         JOIN usuarios u ON u.id = i.emitido_por_id
        WHERE i.historia_id = ? ORDER BY i.id DESC`, [req.params.id]);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

router.post('/:id/informes/previa', requirePermiso('historia.crear', 'historia.editar'), async (req, res, next) => {
  try {
    if (!(await hayInformes(req))) return res.status(409).json(SIN_V34);
    const r = await armarInforme(req);
    if (!r.contenido) return res.status(r.status).json({ success: false, message: r.message });
    return await enviarPDF(res, r.contenido, 'informe-medico-previa');
  } catch (err) { next(err); }
});

router.post('/:id/informes', requirePermiso('historia.crear', 'historia.editar'), auditMiddleware('historia_clinica:informe_emitido', 'historia_clinica'), async (req, res, next) => {
  try {
    if (!(await hayInformes(req))) return res.status(409).json(SIN_V34);
    const r = await armarInforme(req);
    if (!r.contenido) return res.status(r.status).json({ success: false, message: r.message });
    const ins = await req.db.query(
      `INSERT INTO informes_medicos (historia_id, mascota_id, veterinario_id, emitido_por_id, fecha_emision, contenido)
       VALUES (?,?,?,?,?,?)`,
      [r.historiaId, r.mascotaId, r.vetId, req.user.id, r.contenido.fecha_emision, JSON.stringify(r.contenido)]);
    return res.status(201).json({ success: true, message: 'Informe emitido.', data: { id: ins.insertId } });
  } catch (err) { next(err); }
});

router.get('/informes/:informeId/pdf', requirePermiso('historia.ver'), async (req, res, next) => {
  try {
    if (!(await hayInformes(req))) return res.status(409).json(SIN_V34);
    const [i] = await req.db.query('SELECT id, contenido FROM informes_medicos WHERE id = ?', [req.params.informeId]);
    if (!i) return res.status(404).json({ success: false, message: 'Informe no encontrado.' });
    return await enviarPDF(res, JSON.parse(i.contenido), `informe-medico-${i.id}`);
  } catch (err) { next(err); }
});

module.exports = router;
