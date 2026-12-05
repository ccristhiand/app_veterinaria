-- ============================================================
-- MIGRACIÓN MASTER v24 — Permisos por plan (vet_master).
-- Va junto con la migración de clínicas v24-roles-permisos.sql.
--
-- · saas_planes.permisos: lista de permisos que incluye cada plan ("modulo.*" o
--   "modulo.accion"). Es el TECHO de lo que cualquier rol de la clínica puede hacer.
--   El plan de una clínica sale de saas_suscripciones.plan_id; tenants.plan queda
--   solo como respaldo para clínicas sin suscripción.
-- · tenant_permisos_extra: excepciones por clínica sobre su plan (agregar / quitar).
--   Reemplaza a tenant_config.modulo_* (se migran los que hoy tienen efecto).
-- · tenant_config.permisos_modo: off / auditar / estricto por clínica
--   (NULL = lo que diga PERMISOS_MODO en el .env; por defecto "auditar").
-- · permisos_auditoria: accesos que el control de permisos habría bloqueado.
-- · Se puede ejecutar varias veces. Ejecutar ANTES de subir el código nuevo:
--     mysql -u root -p < sql/migraciones-master/v24-permisos-planes.sql
-- ============================================================

USE vet_master;

-- ── saas_planes.permisos ─────────────────────────────────────
SET @db := DATABASE();
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='saas_planes' AND COLUMN_NAME='permisos') = 0,
  'ALTER TABLE saas_planes ADD COLUMN permisos JSON NULL COMMENT ''Permisos que incluye el plan: ["modulo.*","modulo.accion"]'' AFTER modulos',
  'SELECT ''saas_planes.permisos ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Permisos por plan (generado por scripts/sql-permisos.js)
UPDATE saas_planes SET permisos = '["dashboard.*","citas.*","propietarios.*","mascotas.*","historia.*","examenes.*","preventivo.*","estetica.*","carnet.*","servicios.*","asistencia.*","usuarios.*","roles.*","sedes.*","configuracion.*","whatsapp.*","whatsapp_meta.*"]' WHERE codigo = 'basico' AND permisos IS NULL;
UPDATE saas_planes SET permisos = '["dashboard.*","citas.*","propietarios.*","mascotas.*","historia.*","examenes.*","preventivo.*","estetica.*","carnet.*","servicios.*","asistencia.*","usuarios.*","roles.*","sedes.*","configuracion.*","whatsapp.*","whatsapp_meta.*","inventario.*","compras.*","reportes.*"]' WHERE codigo = 'profesional' AND permisos IS NULL;
UPDATE saas_planes SET permisos = '["dashboard.*","citas.*","propietarios.*","mascotas.*","historia.*","examenes.*","preventivo.*","estetica.*","consentimientos.*","carnet.*","inventario.*","compras.*","servicios.*","facturacion.*","proformas.*","punto_venta.*","caja.*","gastos.*","reportes.*","asistencia.*","usuarios.*","roles.*","sedes.*","configuracion.*","whatsapp.*","whatsapp_meta.*"]' WHERE codigo = 'clinica_pro' AND permisos IS NULL;

-- ── Excepciones por clínica ──────────────────────────────────
CREATE TABLE IF NOT EXISTS tenant_permisos_extra (
  tenant_id  INT UNSIGNED  NOT NULL,
  permiso    VARCHAR(80)   NOT NULL COMMENT '"modulo.*" o "modulo.accion"',
  tipo       ENUM('agregar','quitar') NOT NULL,
  motivo     VARCHAR(200)  NULL,
  created_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, permiso),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Módulos desactivados a mano que hoy sí tienen efecto (ocultan el menú en layout.js)
INSERT IGNORE INTO tenant_permisos_extra (tenant_id, permiso, tipo, motivo)
SELECT tc.tenant_id, m.permiso, 'quitar', 'v24: tenant_config.modulo_facturacion = 0'
  FROM tenant_config tc
  JOIN (SELECT 'facturacion.*' AS permiso UNION ALL SELECT 'punto_venta.*' UNION ALL SELECT 'caja.*'
        UNION ALL SELECT 'gastos.*' UNION ALL SELECT 'proformas.*') m
 WHERE tc.modulo_facturacion = 0;

INSERT IGNORE INTO tenant_permisos_extra (tenant_id, permiso, tipo, motivo)
SELECT tc.tenant_id, m.permiso, 'quitar', 'v24: tenant_config.modulo_inventario = 0'
  FROM tenant_config tc
  JOIN (SELECT 'inventario.*' AS permiso UNION ALL SELECT 'compras.*') m
 WHERE tc.modulo_inventario = 0;

INSERT IGNORE INTO tenant_permisos_extra (tenant_id, permiso, tipo, motivo)
SELECT tc.tenant_id, 'consentimientos.*', 'quitar', 'v24: tenant_config.modulo_consentimientos = 0'
  FROM tenant_config tc
 WHERE tc.modulo_consentimientos = 0;

-- ── Modo del control de permisos por clínica ─────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='tenant_config' AND COLUMN_NAME='permisos_modo') = 0,
  'ALTER TABLE tenant_config ADD COLUMN permisos_modo ENUM(''off'',''auditar'',''estricto'') NULL DEFAULT NULL COMMENT ''NULL = PERMISOS_MODO del .env'' AFTER motivo_suspension',
  'SELECT ''tenant_config.permisos_modo ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Auditoría: accesos que se habrían bloqueado ──────────────
CREATE TABLE IF NOT EXISTS permisos_auditoria (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  tenant_id    INT UNSIGNED  NOT NULL,
  rol          VARCHAR(60)   NOT NULL,
  motivo       ENUM('plan','rol') NOT NULL COMMENT 'plan = el plan no incluye el módulo · rol = el rol no tiene permiso',
  permiso      VARCHAR(80)   NOT NULL,
  metodo       VARCHAR(8)    NOT NULL,
  ruta         VARCHAR(200)  NOT NULL,
  bloqueado    TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = modo estricto, se respondió 403',
  veces        INT UNSIGNED  NOT NULL DEFAULT 1,
  primera_vez  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ultima_vez   TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ultimo_usuario_id INT UNSIGNED NULL,
  UNIQUE KEY uq_evento (tenant_id, rol, motivo, permiso, metodo, ruta),
  INDEX idx_tenant (tenant_id, ultima_vez)
) ENGINE=InnoDB;

-- ── Revisión: clínicas cuyo plan viejo (tenants.plan, el que usa el menú hoy)
--    no coincide con el plan de su suscripción (el que se usará desde ahora).
SELECT t.id, t.slug, t.plan AS plan_menu, sp.codigo AS plan_suscripcion
  FROM tenants t
  LEFT JOIN saas_suscripciones ss ON ss.tenant_id = t.id
  LEFT JOIN saas_planes sp        ON sp.id = ss.plan_id
 WHERE sp.codigo IS NULL
    OR sp.codigo <> CASE t.plan WHEN 'basic' THEN 'basico' WHEN 'pro' THEN 'profesional' ELSE 'clinica_pro' END;
