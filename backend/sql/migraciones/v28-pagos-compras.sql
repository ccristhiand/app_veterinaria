-- ============================================================
-- MIGRACIÓN v28 — Pagos de compras: cada pago al proveedor es un gasto.
-- Requiere v21 (gastos) y v23 (compras). Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · compras: condición (contado / crédito), fecha límite de pago, monto pagado y estado de pago.
-- · gastos.compra_id: el gasto es un pago (total o parcial) de esa compra.
-- · Las compras registradas ANTES de esta migración quedan como PAGADAS (pagado_externo = total):
--   se pagaron fuera del sistema y, si la clínica las anotó a mano en Gastos, no se duplican.
-- · Permiso compras.pagar para los roles que registran compras y gastos.
-- · Se puede ejecutar varias veces (las compras anteriores se marcan solo la primera vez).
--   node scripts/migrar-clinicas.js v28 [--ejecutar]
-- ============================================================

SET @db := DATABASE();

-- ── 1. Columnas de pago en compras ────────────────────────────
-- ¿Es la primera vez? (para marcar como pagadas solo las compras que ya existían)
SET @primera := (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'compras' AND COLUMN_NAME = 'estado_pago');

SET @sql := IF(@primera,
  'ALTER TABLE compras
     ADD COLUMN condicion_pago    ENUM(''contado'',''credito'') NOT NULL DEFAULT ''contado'' AFTER observaciones,
     ADD COLUMN fecha_limite_pago DATE          NULL AFTER condicion_pago,
     ADD COLUMN pagado_externo    DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT ''Pagado fuera del sistema (compras anteriores a v28)'' AFTER fecha_limite_pago,
     ADD COLUMN monto_pagado      DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT ''pagado_externo + pagos vigentes (gastos.compra_id)'' AFTER pagado_externo,
     ADD COLUMN estado_pago       ENUM(''pendiente'',''parcial'',''pagado'') NOT NULL DEFAULT ''pendiente'' AFTER monto_pagado,
     ADD INDEX idx_compras_pago (estado_pago, fecha_limite_pago)',
  'SELECT ''compras ya tiene las columnas de pago'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Compras anteriores: pagadas fuera del sistema (solo la primera vez)
UPDATE compras SET pagado_externo = total, monto_pagado = total, estado_pago = 'pagado'
 WHERE @primera = 1 AND id > 0;

-- ── 2. gastos.compra_id ───────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'gastos' AND COLUMN_NAME = 'compra_id') = 0,
  'ALTER TABLE gastos ADD COLUMN compra_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Pago de esta compra'' AFTER comprobante, ADD INDEX idx_compra (compra_id)',
  'SELECT ''gastos.compra_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── 3. Tipo de gasto para los pagos (por si la clínica lo borró o renombró) ──
INSERT IGNORE INTO gastos_categorias (nombre, icono, color, orden) VALUES ('Pago a proveedores', '📦', '#1d4ed8', 2);

-- ── 4. Permiso compras.pagar ──────────────────────────────────
-- A los roles que registran compras y además registran gastos (los que manejan dinero).
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT c.rol_id, 'compras.pagar'
  FROM rol_permisos c
  JOIN rol_permisos g ON g.rol_id = c.rol_id AND g.permiso = 'gastos.crear'
 WHERE c.permiso = 'compras.crear';
