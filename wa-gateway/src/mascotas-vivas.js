'use strict';

/** " AND <alias>.estado = 'activa'" si la clínica ya tiene la migración v34 (mascotas fallecidas); si no, ''. */
async function sqlViva(conn, alias = 'm') {
  const [[r]] = await conn.execute(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mascotas' AND COLUMN_NAME = 'estado'`);
  return Number(r?.n) > 0 ? ` AND ${alias}.estado = 'activa'` : '';
}

module.exports = { sqlViva };
