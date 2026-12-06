-- ============================================================
-- MIGRACIÓN v29 — Costo de los servicios (para ver el margen en el catálogo y en Rentabilidad).
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · servicios_catalogo.costo: cuánto le cuesta a la clínica dar el servicio (insumos, honorario…).
-- · factura_items.servicio_id: la línea vendida queda unida al servicio del catálogo.
--   Su costo del momento se guarda en factura_items.precio_compra_snapshot (como los productos),
--   así un cambio de costo posterior no altera los reportes pasados.
-- · Ventas anteriores: se unen al servicio cuando la descripción coincide con un nombre
--   único del catálogo (quedan sin costo: el reporte muestra qué parte de las ventas lo tiene).
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v29 [--ejecutar]
-- ============================================================

SET @db := DATABASE();

-- ── 1. servicios_catalogo.costo ───────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'servicios_catalogo' AND COLUMN_NAME = 'costo') = 0,
  'ALTER TABLE servicios_catalogo ADD COLUMN costo DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT ''Costo para la clínica (margen)'' AFTER precio',
  'SELECT ''servicios_catalogo.costo ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── 2. factura_items.servicio_id ──────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'factura_items' AND COLUMN_NAME = 'servicio_id') = 0,
  'ALTER TABLE factura_items ADD COLUMN servicio_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Servicio del catálogo vendido'' AFTER inventario_id, ADD INDEX idx_fitem_servicio (servicio_id)',
  'SELECT ''factura_items.servicio_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── 3. Ventas anteriores: unir con el servicio por nombre (solo nombres únicos) ──
UPDATE factura_items fi
  JOIN (SELECT nombre, MIN(id) AS id FROM servicios_catalogo GROUP BY nombre HAVING COUNT(*) = 1) s
    ON s.nombre = fi.descripcion
   SET fi.servicio_id = s.id
 WHERE fi.servicio_id IS NULL AND fi.inventario_id IS NULL AND fi.id > 0;
