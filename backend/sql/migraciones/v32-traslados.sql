-- ============================================================
-- MIGRACIÓN v32 — Traslados de inventario entre sedes.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql. Requiere la v31 (lotes).
--
-- · Envío: la sede de origen descuenta el stock (por lotes, FEFO) y el traslado queda "enviado".
-- · Recepción: la sede de destino indica a qué producto suyo entra cada ítem
--   (equivalencia guardada → código de barras → nombre con confirmación → producto nuevo);
--   el stock se suma a ese producto con sus mismos lotes y vencimientos.
-- · Quién envía y quién recibe (y cuándo) queda registrado.
-- · inventario_equivalencias recuerda la homologación para los próximos traslados.
-- · Permisos: inventario.trasladar (enviar/anular) e inventario.recibir_traslado, para
--   los roles que hoy ingresan mercadería.
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v32 [--ejecutar]
-- ============================================================

CREATE TABLE IF NOT EXISTS traslados (
  id               INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  sede_origen_id   INT UNSIGNED  NOT NULL,
  sede_destino_id  INT UNSIGNED  NOT NULL,
  estado           ENUM('enviado','recibido','anulado') NOT NULL DEFAULT 'enviado',
  observaciones    VARCHAR(500)  NULL DEFAULT NULL,
  enviado_por_id   INT UNSIGNED  NOT NULL,
  enviado_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  recibido_por_id  INT UNSIGNED  NULL DEFAULT NULL,
  recibido_at      DATETIME      NULL DEFAULT NULL,
  obs_recepcion    VARCHAR(500)  NULL DEFAULT NULL,
  anulado_por_id   INT UNSIGNED  NULL DEFAULT NULL,
  anulado_at       DATETIME      NULL DEFAULT NULL,
  motivo_anulacion VARCHAR(300)  NULL DEFAULT NULL,
  INDEX idx_tr_origen  (sede_origen_id, estado),
  INDEX idx_tr_destino (sede_destino_id, estado),
  INDEX idx_tr_fecha   (enviado_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traslado_items (
  id                    INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  traslado_id           INT UNSIGNED  NOT NULL,
  inventario_origen_id  INT UNSIGNED  NOT NULL,
  nombre                VARCHAR(200)  NOT NULL COMMENT 'Datos del producto al enviar (para crearlo en destino)',
  categoria             VARCHAR(30)   NOT NULL DEFAULT 'otro',
  codigo_barras         VARCHAR(50)   NULL DEFAULT NULL,
  unidad                VARCHAR(30)   NOT NULL DEFAULT 'unidad',
  cantidad              DECIMAL(10,2) NOT NULL,
  costo_unitario        DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT 'precio_compra en origen',
  precio_venta          DECIMAL(10,2) NULL DEFAULT NULL,
  inventario_destino_id INT UNSIGNED  NULL DEFAULT NULL,
  homologacion          ENUM('equivalencia','codigo','nombre','manual','creado') NULL DEFAULT NULL,
  INDEX idx_ti_traslado (traslado_id),
  INDEX idx_ti_origen   (inventario_origen_id),
  FOREIGN KEY (traslado_id) REFERENCES traslados(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Lotes que viajan con cada ítem (lo que no figura aquí viaja "sin lote")
CREATE TABLE IF NOT EXISTS traslado_item_lotes (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  traslado_item_id  INT UNSIGNED  NOT NULL,
  lote              VARCHAR(50)   NULL DEFAULT NULL,
  fecha_vencimiento DATE          NULL DEFAULT NULL,
  cantidad          DECIMAL(10,2) NOT NULL,
  INDEX idx_til_item (traslado_item_id),
  FOREIGN KEY (traslado_item_id) REFERENCES traslado_items(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- "Este producto de una sede es este otro en la otra sede" (sirve en ambos sentidos)
CREATE TABLE IF NOT EXISTS inventario_equivalencias (
  id                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inventario_origen_id  INT UNSIGNED NOT NULL,
  inventario_destino_id INT UNSIGNED NOT NULL,
  sede_destino_id       INT UNSIGNED NOT NULL,
  created_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_equiv (inventario_origen_id, sede_destino_id),
  INDEX idx_equiv_destino (inventario_destino_id),
  FOREIGN KEY (inventario_origen_id)  REFERENCES inventario(id) ON DELETE CASCADE,
  FOREIGN KEY (inventario_destino_id) REFERENCES inventario(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Permisos: a quien hoy ingresa mercadería
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'inventario.trasladar' FROM rol_permisos WHERE permiso IN ('inventario.ingresar', 'inventario.*');
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'inventario.recibir_traslado' FROM rol_permisos WHERE permiso IN ('inventario.ingresar', 'inventario.*');
