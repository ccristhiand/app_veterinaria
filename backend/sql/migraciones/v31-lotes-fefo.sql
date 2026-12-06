-- ============================================================
-- MIGRACIÓN v31 — Lotes de inventario y salida FEFO.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · inventario_lotes: el stock de cada producto desglosado por lote y vencimiento.
--   inventario.cantidad sigue siendo el total; lo que no está en un lote es "sin lote".
-- · factura_item_lotes: de qué lote salió cada venta (para devolverlo al anular).
-- · inventario.fecha_vencimiento / lote pasan a reflejar el lote que vence antes.
-- · Stock actual: cada producto con lote o vencimiento queda con UN lote que cubre
--   todo su stock (lo que hoy dice el producto). Solo la primera vez.
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v31 [--ejecutar]
-- ============================================================

CREATE TABLE IF NOT EXISTS inventario_lotes (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  inventario_id     INT UNSIGNED  NOT NULL,
  lote              VARCHAR(50)   NULL DEFAULT NULL,
  fecha_vencimiento DATE          NULL DEFAULT NULL,
  cantidad          DECIMAL(10,2) NOT NULL DEFAULT 0,
  compra_id         INT UNSIGNED  NULL DEFAULT NULL COMMENT 'Compra que lo ingresó',
  created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_il_producto (inventario_id, fecha_vencimiento),
  FOREIGN KEY (inventario_id) REFERENCES inventario(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS factura_item_lotes (
  id              INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  factura_item_id INT UNSIGNED  NOT NULL,
  lote_id         INT UNSIGNED  NOT NULL,
  cantidad        DECIMAL(10,2) NOT NULL,
  INDEX idx_fil_item (factura_item_id),
  INDEX idx_fil_lote (lote_id)
) ENGINE=InnoDB;

-- Stock actual → un lote por producto (solo productos que aún no tienen lotes)
INSERT INTO inventario_lotes (inventario_id, lote, fecha_vencimiento, cantidad)
SELECT i.id, NULLIF(TRIM(i.lote), ''), i.fecha_vencimiento, i.cantidad
  FROM inventario i
 WHERE i.cantidad > 0
   AND (NULLIF(TRIM(i.lote), '') IS NOT NULL OR i.fecha_vencimiento IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM inventario_lotes l WHERE l.inventario_id = i.id);
