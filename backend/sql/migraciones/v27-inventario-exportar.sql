-- ============================================================
-- MIGRACIÓN v27 — Permiso inventario.exportar (botón "Descargar Excel" del inventario).
--
-- Se da a todo rol que hoy importa inventario desde Excel (los que gestionan el inventario).
-- Los administradores ya lo tienen (acceso total). Luego cada clínica puede quitarlo en
-- "Roles y permisos". Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v27 [--ejecutar]
-- ============================================================

INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'inventario.exportar' FROM rol_permisos WHERE permiso = 'inventario.importar';
