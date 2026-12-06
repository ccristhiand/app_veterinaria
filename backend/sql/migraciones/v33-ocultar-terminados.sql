-- ============================================================
-- MIGRACIÓN v33 — Productos "Terminados" (stock 0) ocultos en la venta.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · empresa_config.ocultar_terminados: check de Configuración, para toda la clínica (todas las sedes).
--   Activado: los productos con stock 0 no aparecen al buscar en Facturación, Proformas ni
--   Punto de venta; en Inventario se ven con la etiqueta "Terminado". Al ingresar stock vuelven solos.
-- · Por defecto desactivado: nada cambia hasta que la clínica lo active.
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v33 [--ejecutar]
-- ============================================================

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'empresa_config' AND COLUMN_NAME = 'ocultar_terminados') = 0,
  'ALTER TABLE empresa_config ADD COLUMN ocultar_terminados TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''1 = productos con stock 0 no aparecen en la venta''',
  'SELECT ''empresa_config.ocultar_terminados ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
