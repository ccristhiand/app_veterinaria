'use strict';

/**
 * Reglas comunes de las mascotas: estado (activa / fallecida, migración v34) y edad.
 *
 * Una mascota fallecida conserva toda su historia, pero no se le agendan citas ni se le
 * registran vacunas, desparasitaciones o baños posteriores a su fallecimiento, y no sale
 * en recordatorios ni campañas. Clínicas sin la migración: todas cuentan como activas.
 */
const { columnaExiste } = require('./esquema.service');

const conEstado = req => columnaExiste(req, 'mascotas', 'estado');

/** Condición SQL para dejar fuera a las fallecidas ('' si la clínica aún no tiene la v34). */
async function sqlViva(req, alias = 'm') {
  return (await conEstado(req)) ? ` AND ${alias}.estado = 'activa'` : '';
}

/**
 * ¿Se puede registrar algo nuevo para esta mascota? null = sí.
 * fecha (opcional): lo ocurrido hasta el día del fallecimiento sí se puede registrar después.
 */
async function bloqueoFallecida(req, mascotaId, fecha = null) {
  if (!mascotaId || !(await conEstado(req))) return null;
  const [m] = await req.db.query(
    `SELECT nombre, DATE_FORMAT(fecha_fallecimiento, '%Y-%m-%d') AS fecha
       FROM mascotas WHERE id = ? AND estado = 'fallecida'`, [mascotaId]);
  if (!m) return null;
  if (fecha && m.fecha && String(fecha).slice(0, 10) <= m.fecha) return null;
  const cuando = m.fecha ? ` el ${m.fecha.split('-').reverse().join('/')}` : '';
  return {
    success: false, code: 'MASCOTA_FALLECIDA',
    message: `${m.nombre} figura como fallecida${cuando}. ` + (fecha
      ? 'Solo se puede registrar lo realizado hasta esa fecha.'
      : 'No se le pueden agendar citas.'),
  };
}

// ── Edad ──────────────────────────────────────────────────────────
const ANIOS_MAX = 100;

/** Años cumplidos, o null si no hay fecha o es imposible (año 0001, futura…). */
function edadAnios(fechaNacimiento, hasta = new Date()) {
  if (!fechaNacimiento) return null;
  const n = new Date(fechaNacimiento);
  if (Number.isNaN(n.getTime())) return null;
  const anios = Math.floor((hasta - n) / 31557600000);
  return anios < 0 || anios > ANIOS_MAX ? null : anios;
}

function edadTexto(fechaNacimiento, hasta) {
  const a = edadAnios(fechaNacimiento, hasta);
  if (a === null) return '';
  return a < 1 ? 'Menos de 1 año' : a === 1 ? '1 año' : `${a} años`;
}

/** Mensaje de error si la fecha de nacimiento enviada es imposible; null si está bien o vacía. */
function errorNacimiento(fecha) {
  if (!fecha) return null;
  const f = String(fecha).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(Date.parse(f))) {
    // 1 día de margen: el servidor puede ir adelantado o atrasado respecto a la clínica
    const t = Date.parse(f);
    if (t <= Date.now() + 86400000 && edadAnios(f, new Date(Date.now() + 86400000)) !== null) return null;
  }
  return 'La fecha de nacimiento no es válida. Revisa el año.';
}

module.exports = { conEstado, sqlViva, bloqueoFallecida, edadAnios, edadTexto, errorNacimiento };
