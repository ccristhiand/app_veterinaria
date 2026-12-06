'use strict';

/**
 * ¿La base de la clínica ya tiene esta columna? (para convivir con clínicas sin migrar)
 *
 * Se recuerda por base de datos: el "sí" para siempre (las columnas no se quitan) y el
 * "no" durante 60 s, así la migración se nota sin reiniciar la API.
 */
const cache = new Map();   // `${db}|${tabla}.${columna}` → { si, hasta }

async function columnaExiste(req, tabla, columna) {
  const base  = req.tenant?.db_name || req.tenant?.tenant_id || req.tenant?.id || 'x';
  const clave = `${base}|${tabla}.${columna}`;
  const c = cache.get(clave);
  if (c && (c.si || c.hasta > Date.now())) return c.si;
  const [r] = await req.db.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`, [tabla, columna]);
  const si = Number(r?.n) > 0;
  cache.set(clave, { si, hasta: Date.now() + 60 * 1000 });
  return si;
}

/** ¿Existe la tabla? (mismo recuerdo que columnaExiste) */
async function tablaExiste(req, tabla) {
  const base  = req.tenant?.db_name || req.tenant?.tenant_id || req.tenant?.id || 'x';
  const clave = `${base}|${tabla}`;
  const c = cache.get(clave);
  if (c && (c.si || c.hasta > Date.now())) return c.si;
  const [r] = await req.db.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [tabla]);
  const si = Number(r?.n) > 0;
  cache.set(clave, { si, hasta: Date.now() + 60 * 1000 });
  return si;
}

module.exports = { columnaExiste, tablaExiste };
