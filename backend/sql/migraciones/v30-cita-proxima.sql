-- ============================================================
-- MIGRACIÓN v30 — Cita de la próxima dosis / control.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- Al registrar una vacuna, una desparasitación o una atención se puede marcar
-- "Agendar cita": se crea la cita y el registro guarda su id aquí, para mostrar
-- "📅 Cita agendada" en la historia. Sin FK: si la cita se elimina, el registro
-- simplemente deja de mostrarla.
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v30 [--ejecutar]
-- ============================================================

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'vacunas' AND COLUMN_NAME = 'cita_proxima_id') = 0,
  'ALTER TABLE vacunas ADD COLUMN cita_proxima_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Cita agendada para la próxima dosis'' AFTER proxima_dosis',
  'SELECT ''vacunas.cita_proxima_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'desparasitaciones' AND COLUMN_NAME = 'cita_proxima_id') = 0,
  'ALTER TABLE desparasitaciones ADD COLUMN cita_proxima_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Cita agendada para la próxima dosis'' AFTER proxima_dosis',
  'SELECT ''desparasitaciones.cita_proxima_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'historia_clinica' AND COLUMN_NAME = 'cita_proxima_id') = 0,
  'ALTER TABLE historia_clinica ADD COLUMN cita_proxima_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Cita de control agendada'' AFTER cita_id',
  'SELECT ''historia_clinica.cita_proxima_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
