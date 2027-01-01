'use strict';

/**
 * Cita de la próxima dosis / control (migración v30).
 *
 * Al registrar una vacuna, una desparasitación o una atención se puede marcar
 * "Agendar cita": viene en el cuerpo como
 *   cita_proxima: { fecha:'YYYY-MM-DD', hora:'HH:mm', veterinario_id?, duracion_min?, motivo? }
 * La cita se crea en la misma transacción que el registro (si falla una, no queda ninguna)
 * y el registro guarda su id en cita_proxima_id para mostrar "Cita agendada".
 *
 *   const cp = await leerCitaProxima(req, req.body.cita_proxima, { tipo:'vacuna', … });
 *   if (cp?.error) return res.status(cp.status).json(...)
 *   … dentro de la transacción: const r = await crearCitaProxima(conn, req, cp, mascotaId)
 *   … después del commit:       avisarCitaNueva(req, r)
 */
const { puede } = require('./permisos.service');
const { sedeEscritura } = require('./sede.service');
const { columnaExiste } = require('./esquema.service');
const { bloqueoFallecida } = require('./mascota.service');
const { emitirTenant } = require('../sockets/emitir');

const TIPOS = ['medica', 'vacuna', 'desparasitacion'];
const fallo = (status, message, code) => ({ error: true, status, message, code });

function hoyEn(req) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: req.tenant?.zona_horaria || 'America/Lima' }).format(new Date());
  } catch { return new Date().toISOString().slice(0, 10); }
}

/**
 * Valida lo enviado. null = no se pidió cita.
 * opts: { tipo, motivo (por defecto), fechaMinima (la de aplicación/atención, 'YYYY-MM-DD') }
 */
async function leerCitaProxima(req, cp, opts) {
  if (!cp || cp === false || typeof cp !== 'object') return null;
  if (!puede(req, 'citas.crear'))
    return fallo(403, 'Tu rol no puede agendar citas. Guarda el registro sin la cita o pide que la agenden.', 'SIN_PERMISO');

  const bloqueo = await bloqueoFallecida(req, req.body?.mascota_id);
  if (bloqueo) return fallo(409, bloqueo.message, bloqueo.code);

  const fecha = String(cp.fecha || '').slice(0, 10);
  const hora  = String(cp.hora || '').slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(fecha + 'T00:00:00Z')))
    return fallo(422, 'Cita: indica la fecha de la próxima cita.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora))
    return fallo(422, 'Cita: indica la hora de la cita.');
  if (fecha < hoyEn(req))
    return fallo(422, 'Cita: la fecha de la cita ya pasó.');
  if (opts.fechaMinima && fecha <= String(opts.fechaMinima).slice(0, 10))
    return fallo(422, 'Cita: la fecha debe ser posterior a la de este registro.');

  const veterinarioId = parseInt(cp.veterinario_id, 10) || req.user.id;
  const [vet] = await req.db.query('SELECT id, activo FROM usuarios WHERE id = ?', [veterinarioId]);
  if (!vet) return fallo(422, 'Cita: el profesional elegido no existe.');
  if (!vet.activo) return fallo(422, 'Cita: el profesional elegido está inactivo.');

  const duracion = Math.min(480, Math.max(5, parseInt(cp.duracion_min, 10) || 30));
  const motivo = String(cp.motivo || opts.motivo || 'Control').trim().slice(0, 255);
  const sedeId = sedeEscritura(req);   // lanza 403/422 si no hay sede activa
  return {
    tipo: TIPOS.includes(opts.tipo) ? opts.tipo : 'medica',
    fecha, hora, fechaHora: `${fecha}T${hora}`,   // igual que el formulario de Citas
    veterinarioId, duracion, motivo, sedeId,
    notas: opts.notas || null,
  };
}

/**
 * Crea la cita (o reutiliza una pendiente del mismo tipo ese día para la misma mascota).
 * conn: conexión de la transacción (conn.execute devuelve [resultado]).
 */
async function crearCitaProxima(conn, req, cp, mascotaId) {
  const [previas] = await conn.execute(
    `SELECT id FROM citas
      WHERE mascota_id = ? AND tipo_cita = ? AND DATE(fecha_hora) = ?
        AND estado IN ('pendiente','confirmada')
      ORDER BY id LIMIT 1`, [mascotaId, cp.tipo, cp.fecha]);
  if (previas?.length) return { id: previas[0].id, existente: true, fecha: cp.fecha, hora: cp.hora };

  const [ins] = await conn.execute(
    `INSERT INTO citas
       (mascota_id, veterinario_id, creada_por_id, sede_id, fecha_hora, duracion_min, motivo, notas, tipo_cita)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [mascotaId, cp.veterinarioId, req.user.id, cp.sedeId, cp.fechaHora, cp.duracion, cp.motivo, cp.notas, cp.tipo]);
  return { id: ins.insertId, existente: false, fecha: cp.fecha, hora: cp.hora };
}

/** Guarda en el registro el id de su cita (si la clínica ya tiene la v30). */
async function enlazarCita(conn, req, tabla, registroId, citaId) {
  if (!citaId || !(await columnaExiste(req, tabla, 'cita_proxima_id'))) return;
  await conn.execute(`UPDATE ${tabla} SET cita_proxima_id = ? WHERE id = ?`, [citaId, registroId]);
}

/** Aviso en vivo a Citas/Calendario (después del commit). */
async function avisarCitaNueva(req, r) {
  if (!r || r.existente || !req.app?.get?.('io')) return;
  try {
    const [cita] = await req.db.query(
      `SELECT c.*, m.nombre AS mascota_nombre, m.especie, m.raza,
              CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre, p.telefono
         FROM citas c
         JOIN mascotas m ON m.id = c.mascota_id
         JOIN propietarios p ON p.id = m.propietario_id
        WHERE c.id = ?`, [r.id]);
    if (cita) emitirTenant(req, 'cita:nueva', { type: 'cita:nueva', payload: cita });
  } catch { /* el aviso en vivo no debe romper el registro */ }
}

/** Texto para el mensaje de éxito. */
function textoCita(r) {
  if (!r) return '';
  const [a, m, d] = r.fecha.split('-');
  return r.existente
    ? ` · Ya tenía una cita el ${d}/${m}/${a}; quedó enlazada`
    : ` · Cita agendada el ${d}/${m}/${a} ${r.hora}`;
}

/** LEFT JOIN para listar el registro con su cita (si la columna existe). */
async function selectCita(req, tabla, alias) {
  if (!(await columnaExiste(req, tabla, 'cita_proxima_id'))) return { cols: '', join: '' };
  return {
    cols: `, cp.id AS cita_proxima_id, cp.fecha_hora AS cita_proxima_fecha, cp.estado AS cita_proxima_estado`,
    join: ` LEFT JOIN citas cp ON cp.id = ${alias}.cita_proxima_id`,
  };
}

module.exports = { hoyEn, leerCitaProxima, crearCitaProxima, enlazarCita, avisarCitaNueva, textoCita, selectCita };
