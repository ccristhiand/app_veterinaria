-- ============================================================
-- MIGRACIÓN v24 — Roles configurables con permisos, para clínicas YA CREADAS.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
-- Va junto con la migración master sql/migraciones-master/v24-permisos-planes.sql.
--
-- · roles: roles de la clínica. Los 5 de siempre quedan como roles del sistema
--   (es_sistema = 1, no se borran); la clínica puede crear los suyos.
--   es_admin = 1 → tiene todo lo que incluye el plan (no guarda permisos).
--   atiende_citas = 1 → sus usuarios aparecen como profesionales en la agenda.
--   rol_base → en roles propios, el rol fijo (usuarios.rol) que se le asigna al usuario
--   para las partes de la API que todavía deciden por rol (hasta la fase 3).
-- · rol_permisos: permisos "modulo.accion" de cada rol (catálogo en
--   src/config/permisos.catalogo.js). Las semillas reproducen lo que cada rol
--   puede hacer hoy.
-- · usuarios.rol_id: rol del usuario. usuarios.rol se mantiene mientras dure la
--   transición; si rol_id está vacío, la API usa el rol del sistema con ese código.
-- · Se puede ejecutar varias veces. Ejecutar ANTES de subir el código nuevo:
--     node scripts/migrar-clinicas.js v24 --ejecutar
-- ============================================================

USE vet_mascotilandia;          -- ← clínica a migrar

CREATE TABLE IF NOT EXISTS roles (
  id            INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  codigo        VARCHAR(40)   NULL COMMENT 'Solo roles del sistema (admin, veterinario, ...)',
  nombre        VARCHAR(60)   NOT NULL,
  descripcion   VARCHAR(255)  NULL,
  es_sistema    TINYINT(1)    NOT NULL DEFAULT 0,
  es_admin      TINYINT(1)    NOT NULL DEFAULT 0,
  atiende_citas TINYINT(1)    NOT NULL DEFAULT 0,
  rol_base      ENUM('veterinario','recepcionista','veterinario_recepcionista','groomer') NULL DEFAULT NULL
                COMMENT 'Roles propios: rol fijo equivalente para la API mientras dure la transición',
  activo        TINYINT(1)    NOT NULL DEFAULT 1,
  created_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_roles_codigo (codigo),
  UNIQUE KEY uq_roles_nombre (nombre)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rol_permisos (
  rol_id  INT UNSIGNED NOT NULL,
  permiso VARCHAR(80)  NOT NULL,
  PRIMARY KEY (rol_id, permiso),
  FOREIGN KEY (rol_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Roles del sistema (generado por scripts/sql-permisos.js)
INSERT IGNORE INTO roles (codigo, nombre, descripcion, es_sistema, es_admin, atiende_citas) VALUES
  ('admin', 'Administrador', 'Acceso total a todo lo que incluye el plan.', 1, 1, 0),
  ('veterinario', 'Veterinario', 'Atención médica: citas propias, historia clínica, exámenes y vacunas.', 1, 0, 1),
  ('recepcionista', 'Recepcionista', 'Agenda, clientes, ventas, caja y gastos.', 1, 0, 0),
  ('veterinario_recepcionista', 'Veterinario + Recepción', 'Atención médica más ventas, caja y gastos.', 1, 0, 1),
  ('groomer', 'Groomer', 'Estética: sus citas de baño y corte, clientes y mascotas.', 1, 0, 1);

-- Veterinario (44 permisos)
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT r.id, p.permiso FROM roles r JOIN (
  SELECT 'asistencia.marcar' AS permiso
  UNION ALL SELECT 'carnet.ver' AS permiso
  UNION ALL SELECT 'citas.cancelar' AS permiso
  UNION ALL SELECT 'citas.crear' AS permiso
  UNION ALL SELECT 'citas.editar' AS permiso
  UNION ALL SELECT 'citas.eliminar' AS permiso
  UNION ALL SELECT 'citas.ver' AS permiso
  UNION ALL SELECT 'citas.ver_todas' AS permiso
  UNION ALL SELECT 'compras.crear' AS permiso
  UNION ALL SELECT 'compras.ver' AS permiso
  UNION ALL SELECT 'consentimientos.crear' AS permiso
  UNION ALL SELECT 'consentimientos.ver' AS permiso
  UNION ALL SELECT 'dashboard.ver' AS permiso
  UNION ALL SELECT 'estetica.crear' AS permiso
  UNION ALL SELECT 'estetica.editar' AS permiso
  UNION ALL SELECT 'estetica.eliminar' AS permiso
  UNION ALL SELECT 'estetica.ver' AS permiso
  UNION ALL SELECT 'examenes.crear' AS permiso
  UNION ALL SELECT 'examenes.eliminar' AS permiso
  UNION ALL SELECT 'examenes.ver' AS permiso
  UNION ALL SELECT 'historia.crear' AS permiso
  UNION ALL SELECT 'historia.editar' AS permiso
  UNION ALL SELECT 'historia.editar_ajenas' AS permiso
  UNION ALL SELECT 'historia.eliminar' AS permiso
  UNION ALL SELECT 'historia.ver' AS permiso
  UNION ALL SELECT 'inventario.ajustar_stock' AS permiso
  UNION ALL SELECT 'inventario.crear' AS permiso
  UNION ALL SELECT 'inventario.editar' AS permiso
  UNION ALL SELECT 'inventario.exportar' AS permiso
  UNION ALL SELECT 'inventario.importar' AS permiso
  UNION ALL SELECT 'inventario.ingresar' AS permiso
  UNION ALL SELECT 'inventario.recibir_traslado' AS permiso
  UNION ALL SELECT 'inventario.trasladar' AS permiso
  UNION ALL SELECT 'inventario.ver' AS permiso
  UNION ALL SELECT 'mascotas.crear' AS permiso
  UNION ALL SELECT 'mascotas.editar' AS permiso
  UNION ALL SELECT 'mascotas.ver' AS permiso
  UNION ALL SELECT 'preventivo.crear' AS permiso
  UNION ALL SELECT 'preventivo.editar' AS permiso
  UNION ALL SELECT 'preventivo.eliminar' AS permiso
  UNION ALL SELECT 'preventivo.ver' AS permiso
  UNION ALL SELECT 'propietarios.crear' AS permiso
  UNION ALL SELECT 'propietarios.editar' AS permiso
  UNION ALL SELECT 'propietarios.ver' AS permiso
) p WHERE r.codigo = 'veterinario';

-- Recepcionista (47 permisos)
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT r.id, p.permiso FROM roles r JOIN (
  SELECT 'asistencia.marcar' AS permiso
  UNION ALL SELECT 'caja.crear_borrador' AS permiso
  UNION ALL SELECT 'caja.ver' AS permiso
  UNION ALL SELECT 'carnet.ver' AS permiso
  UNION ALL SELECT 'citas.cancelar' AS permiso
  UNION ALL SELECT 'citas.crear' AS permiso
  UNION ALL SELECT 'citas.editar' AS permiso
  UNION ALL SELECT 'citas.eliminar' AS permiso
  UNION ALL SELECT 'citas.ver' AS permiso
  UNION ALL SELECT 'citas.ver_todas' AS permiso
  UNION ALL SELECT 'compras.crear' AS permiso
  UNION ALL SELECT 'compras.pagar' AS permiso
  UNION ALL SELECT 'compras.ver' AS permiso
  UNION ALL SELECT 'dashboard.ver' AS permiso
  UNION ALL SELECT 'estetica.crear' AS permiso
  UNION ALL SELECT 'estetica.editar' AS permiso
  UNION ALL SELECT 'estetica.ver' AS permiso
  UNION ALL SELECT 'examenes.ver' AS permiso
  UNION ALL SELECT 'facturacion.crear' AS permiso
  UNION ALL SELECT 'facturacion.emitir_fe' AS permiso
  UNION ALL SELECT 'facturacion.ver' AS permiso
  UNION ALL SELECT 'gastos.anular' AS permiso
  UNION ALL SELECT 'gastos.crear' AS permiso
  UNION ALL SELECT 'gastos.editar' AS permiso
  UNION ALL SELECT 'gastos.ver' AS permiso
  UNION ALL SELECT 'historia.ver' AS permiso
  UNION ALL SELECT 'inventario.ajustar_stock' AS permiso
  UNION ALL SELECT 'inventario.crear' AS permiso
  UNION ALL SELECT 'inventario.editar' AS permiso
  UNION ALL SELECT 'inventario.exportar' AS permiso
  UNION ALL SELECT 'inventario.importar' AS permiso
  UNION ALL SELECT 'inventario.ingresar' AS permiso
  UNION ALL SELECT 'inventario.recibir_traslado' AS permiso
  UNION ALL SELECT 'inventario.trasladar' AS permiso
  UNION ALL SELECT 'inventario.ver' AS permiso
  UNION ALL SELECT 'mascotas.crear' AS permiso
  UNION ALL SELECT 'mascotas.editar' AS permiso
  UNION ALL SELECT 'mascotas.ver' AS permiso
  UNION ALL SELECT 'preventivo.ver' AS permiso
  UNION ALL SELECT 'proformas.crear' AS permiso
  UNION ALL SELECT 'proformas.ver' AS permiso
  UNION ALL SELECT 'propietarios.crear' AS permiso
  UNION ALL SELECT 'propietarios.editar' AS permiso
  UNION ALL SELECT 'propietarios.ver' AS permiso
  UNION ALL SELECT 'punto_venta.usar' AS permiso
  UNION ALL SELECT 'servicios.ver' AS permiso
  UNION ALL SELECT 'whatsapp.enviar' AS permiso
) p WHERE r.codigo = 'recepcionista';

-- Veterinario + Recepción (59 permisos)
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT r.id, p.permiso FROM roles r JOIN (
  SELECT 'asistencia.marcar' AS permiso
  UNION ALL SELECT 'caja.crear_borrador' AS permiso
  UNION ALL SELECT 'caja.ver' AS permiso
  UNION ALL SELECT 'carnet.ver' AS permiso
  UNION ALL SELECT 'citas.cancelar' AS permiso
  UNION ALL SELECT 'citas.crear' AS permiso
  UNION ALL SELECT 'citas.editar' AS permiso
  UNION ALL SELECT 'citas.eliminar' AS permiso
  UNION ALL SELECT 'citas.ver' AS permiso
  UNION ALL SELECT 'citas.ver_todas' AS permiso
  UNION ALL SELECT 'compras.crear' AS permiso
  UNION ALL SELECT 'compras.pagar' AS permiso
  UNION ALL SELECT 'compras.ver' AS permiso
  UNION ALL SELECT 'consentimientos.crear' AS permiso
  UNION ALL SELECT 'consentimientos.ver' AS permiso
  UNION ALL SELECT 'dashboard.ver' AS permiso
  UNION ALL SELECT 'estetica.crear' AS permiso
  UNION ALL SELECT 'estetica.editar' AS permiso
  UNION ALL SELECT 'estetica.eliminar' AS permiso
  UNION ALL SELECT 'estetica.ver' AS permiso
  UNION ALL SELECT 'examenes.crear' AS permiso
  UNION ALL SELECT 'examenes.eliminar' AS permiso
  UNION ALL SELECT 'examenes.ver' AS permiso
  UNION ALL SELECT 'facturacion.crear' AS permiso
  UNION ALL SELECT 'facturacion.emitir_fe' AS permiso
  UNION ALL SELECT 'facturacion.ver' AS permiso
  UNION ALL SELECT 'gastos.anular' AS permiso
  UNION ALL SELECT 'gastos.crear' AS permiso
  UNION ALL SELECT 'gastos.editar' AS permiso
  UNION ALL SELECT 'gastos.ver' AS permiso
  UNION ALL SELECT 'historia.crear' AS permiso
  UNION ALL SELECT 'historia.editar' AS permiso
  UNION ALL SELECT 'historia.editar_ajenas' AS permiso
  UNION ALL SELECT 'historia.eliminar' AS permiso
  UNION ALL SELECT 'historia.ver' AS permiso
  UNION ALL SELECT 'inventario.ajustar_stock' AS permiso
  UNION ALL SELECT 'inventario.crear' AS permiso
  UNION ALL SELECT 'inventario.editar' AS permiso
  UNION ALL SELECT 'inventario.exportar' AS permiso
  UNION ALL SELECT 'inventario.importar' AS permiso
  UNION ALL SELECT 'inventario.ingresar' AS permiso
  UNION ALL SELECT 'inventario.recibir_traslado' AS permiso
  UNION ALL SELECT 'inventario.trasladar' AS permiso
  UNION ALL SELECT 'inventario.ver' AS permiso
  UNION ALL SELECT 'mascotas.crear' AS permiso
  UNION ALL SELECT 'mascotas.editar' AS permiso
  UNION ALL SELECT 'mascotas.ver' AS permiso
  UNION ALL SELECT 'preventivo.crear' AS permiso
  UNION ALL SELECT 'preventivo.editar' AS permiso
  UNION ALL SELECT 'preventivo.eliminar' AS permiso
  UNION ALL SELECT 'preventivo.ver' AS permiso
  UNION ALL SELECT 'proformas.crear' AS permiso
  UNION ALL SELECT 'proformas.ver' AS permiso
  UNION ALL SELECT 'propietarios.crear' AS permiso
  UNION ALL SELECT 'propietarios.editar' AS permiso
  UNION ALL SELECT 'propietarios.ver' AS permiso
  UNION ALL SELECT 'punto_venta.usar' AS permiso
  UNION ALL SELECT 'servicios.ver' AS permiso
  UNION ALL SELECT 'whatsapp.enviar' AS permiso
) p WHERE r.codigo = 'veterinario_recepcionista';

-- Groomer (17 permisos)
INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT r.id, p.permiso FROM roles r JOIN (
  SELECT 'asistencia.marcar' AS permiso
  UNION ALL SELECT 'carnet.ver' AS permiso
  UNION ALL SELECT 'citas.cancelar' AS permiso
  UNION ALL SELECT 'citas.crear' AS permiso
  UNION ALL SELECT 'citas.editar' AS permiso
  UNION ALL SELECT 'citas.ver' AS permiso
  UNION ALL SELECT 'citas.ver_todas' AS permiso
  UNION ALL SELECT 'estetica.crear' AS permiso
  UNION ALL SELECT 'estetica.editar' AS permiso
  UNION ALL SELECT 'estetica.ver' AS permiso
  UNION ALL SELECT 'mascotas.crear' AS permiso
  UNION ALL SELECT 'mascotas.editar' AS permiso
  UNION ALL SELECT 'mascotas.ver' AS permiso
  UNION ALL SELECT 'preventivo.ver' AS permiso
  UNION ALL SELECT 'propietarios.crear' AS permiso
  UNION ALL SELECT 'propietarios.editar' AS permiso
  UNION ALL SELECT 'propietarios.ver' AS permiso
) p WHERE r.codigo = 'groomer';

-- ── usuarios.rol_id ──────────────────────────────────────────
SET @db := DATABASE();
-- roles.rol_base (por si la clínica se migró con una versión anterior de este archivo)
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='roles' AND COLUMN_NAME='rol_base') = 0,
  'ALTER TABLE roles ADD COLUMN rol_base ENUM(''veterinario'',''recepcionista'',''veterinario_recepcionista'',''groomer'') NULL DEFAULT NULL AFTER atiende_citas',
  'SELECT ''roles.rol_base ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='usuarios' AND COLUMN_NAME='rol_id') = 0,
  'ALTER TABLE usuarios ADD COLUMN rol_id INT UNSIGNED NULL DEFAULT NULL AFTER rol',
  'SELECT ''usuarios.rol_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA=@db AND TABLE_NAME='usuarios' AND CONSTRAINT_NAME='fk_usuarios_rol') = 0,
  'ALTER TABLE usuarios ADD CONSTRAINT fk_usuarios_rol FOREIGN KEY (rol_id) REFERENCES roles(id) ON DELETE RESTRICT',
  'SELECT ''fk_usuarios_rol ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Cada usuario queda con el rol del sistema equivalente a su rol actual
UPDATE usuarios u JOIN roles r ON r.codigo = u.rol
   SET u.rol_id = r.id
 WHERE u.rol_id IS NULL AND u.id > 0;
