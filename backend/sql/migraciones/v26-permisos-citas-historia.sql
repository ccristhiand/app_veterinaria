-- ============================================================
-- MIGRACIÓN v26 — Permisos que ahora sí se aplican (se conserva lo que cada rol hace hoy).
--
-- · citas.ver_todas: la API ahora muestra solo sus propias citas a quien no lo tiene.
--   Hoy todos ven todas → se agrega a todo rol que ve citas.
-- · historia.editar_ajenas: la API ahora exige este permiso para editar atenciones de otro.
--   Hoy cualquiera con "Editar" edita todas → se agrega a todo rol que edita historia.
-- Luego cada clínica puede quitarlos en "Roles y permisos".
-- Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v26 [--ejecutar]
-- ============================================================

INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'citas.ver_todas' FROM rol_permisos WHERE permiso = 'citas.ver';

INSERT IGNORE INTO rol_permisos (rol_id, permiso)
SELECT rol_id, 'historia.editar_ajenas' FROM rol_permisos WHERE permiso = 'historia.editar';
