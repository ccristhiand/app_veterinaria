-- ============================================================
-- MIGRACIÓN v25 — Ajustes de roles para clínicas YA CREADAS (después de v24).
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · roles.rol_base admite 'admin': roles propios con ACCESO COMPLETO
--   (igual al Administrador, ej. "Veterinario Administrador").
-- · Permiso nuevo inventario.ingresar (sumar mercadería sin factura, sin poder
--   bajar ni corregir el stock). Se agrega a los roles que hoy ajustan stock,
--   para que nadie pierda lo que ya podía hacer.
-- · Se puede ejecutar varias veces:
--     node scripts/migrar-clinicas.js v25 --ejecutar
-- ============================================================

USE vet_mascotilandia;          -- ← clínica a migrar (el script la ignora)

ALTER TABLE roles
  MODIFY rol_base ENUM('admin','veterinario','recepcionista','veterinario_recepcionista','groomer') NULL DEFAULT NULL
  COMMENT 'Roles propios: rol fijo equivalente (usuarios.rol). admin = acceso completo';

INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'inventario.ingresar' FROM rol_permisos WHERE permiso = 'inventario.ajustar_stock';
