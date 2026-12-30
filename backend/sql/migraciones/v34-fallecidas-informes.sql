-- ============================================================
-- MIGRACIÓN v34 — Mascotas fallecidas + informes médicos.
-- Las clínicas nuevas ya lo traen en tenant_schema.sql.
--
-- · mascotas.estado ('activa' | 'fallecida') con fecha, causa y quién lo registró.
--   Una mascota fallecida conserva su historia, pero no recibe citas nuevas,
--   recordatorios ni campañas de WhatsApp.
-- · usuarios.colegiatura: N.° de colegiatura (CMVP) que sale en la firma del informe.
-- · informes_medicos: cada informe emitido queda guardado tal como salió (contenido en JSON),
--   aunque después se edite o se elimine la atención.
-- · Todas las mascotas quedan 'activa': nada cambia hasta que la clínica marque una.
-- · Se puede ejecutar varias veces.
--   node scripts/migrar-clinicas.js v34 [--ejecutar]
-- ============================================================

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'mascotas' AND COLUMN_NAME = 'fecha_fallecimiento') = 0,
  'ALTER TABLE mascotas ADD COLUMN fecha_fallecimiento DATE NULL DEFAULT NULL',
  'SELECT ''mascotas.fecha_fallecimiento ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'mascotas' AND COLUMN_NAME = 'causa_fallecimiento') = 0,
  'ALTER TABLE mascotas ADD COLUMN causa_fallecimiento VARCHAR(500) NULL DEFAULT NULL',
  'SELECT ''mascotas.causa_fallecimiento ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'mascotas' AND COLUMN_NAME = 'fallecimiento_por_id') = 0,
  'ALTER TABLE mascotas ADD COLUMN fallecimiento_por_id INT UNSIGNED NULL DEFAULT NULL COMMENT ''Usuario que registró el fallecimiento''',
  'SELECT ''mascotas.fallecimiento_por_id ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Al final: la API usa esta columna para saber que la clínica ya tiene toda la v34 de mascotas
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'mascotas' AND COLUMN_NAME = 'estado') = 0,
  'ALTER TABLE mascotas ADD COLUMN estado ENUM(''activa'',''fallecida'') NOT NULL DEFAULT ''activa''',
  'SELECT ''mascotas.estado ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'usuarios' AND COLUMN_NAME = 'colegiatura') = 0,
  'ALTER TABLE usuarios ADD COLUMN colegiatura VARCHAR(30) NULL DEFAULT NULL COMMENT ''N.° de colegiatura (CMVP)''',
  'SELECT ''usuarios.colegiatura ya existe'' AS info');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

CREATE TABLE IF NOT EXISTS informes_medicos (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  historia_id     INT UNSIGNED NULL DEFAULT NULL COMMENT 'NULL si la atención se eliminó después',
  mascota_id      INT UNSIGNED NOT NULL,
  veterinario_id  INT UNSIGNED NOT NULL COMMENT 'Médico que firma',
  emitido_por_id  INT UNSIGNED NOT NULL,
  fecha_emision   DATE         NOT NULL,
  contenido       LONGTEXT     NOT NULL COMMENT 'JSON con todo lo impreso: clínica, paciente, tutor, médico y secciones',
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (historia_id)    REFERENCES historia_clinica(id) ON DELETE SET NULL,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id)         ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id)         ON DELETE RESTRICT,
  FOREIGN KEY (emitido_por_id) REFERENCES usuarios(id)         ON DELETE RESTRICT,
  INDEX idx_inf_historia (historia_id),
  INDEX idx_inf_mascota  (mascota_id, fecha_emision)
) ENGINE=InnoDB;
