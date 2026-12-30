-- ============================================================
-- VETNETCODIP SaaS — TENANT SCHEMA v34
-- v6:  + sedes (multi-sedes) + sede_id en tablas operativas
-- v7:  + tipo_documento en propietarios + historia_seguimientos + estetica_fotos
-- v8:  + pruebas_complementarias + eutanasia/internamiento en catalogo
--       + consentimientos_plantillas + consentimientos_generados
-- v9:  + descuento_pct / descuento_monto en factura_items
--       + subtotal_bruto / descuento_items / descuento_global /
--         descuento_global_pct / comision_tarjeta / comision_tarjeta_pct en facturas
-- v11: + tipo_cita en citas (redirección automática)
--       + precio_compra en inventario (rentabilidad)
--       + precio_compra_snapshot en factura_items (historial rentabilidad)
-- v12: + campana_limite_dia / campana_delay_ms / campana_hora_inicio / campana_hora_fin en wa_config
--       + imagen_url / imagen_blob_name / enviados_hoy / fecha_ultimo_envio en wa_campanas
-- v13: + tabla wa_historias (WhatsApp Stories — imagen/texto, programable)
-- v14: + categoría 'imagenologia' en servicios_catalogo (maestra de exámenes = laboratorio + imagenologia)
--       + historia_examenes / historia_examen_archivos (exámenes en atenciones y seguimientos)
-- v15: + mascotas.foto_blob / foto_updated_at (foto de perfil, contenedor privado vet-mascotas)
-- v16: + proformas / proforma_items (cotizaciones) + facturas.proforma_id
--       + serie_proforma / correlativo_p / proforma_validez_dias / proforma_condiciones en empresa_config
-- v17: + Punto de Venta: propietarios.es_generico (+ cliente Publico General), facturas.origen,
--       inventario.codigo_barras / favorito, categorias alimento y accesorio
-- v19: + rol 'groomer' en usuarios (estética: citas de estética, baños, propietarios y mascotas)
-- v20: + servicios_catalogo.descripcion VARCHAR(255) → TEXT (descripciones largas)
-- v21: + Gastos diarios: gastos_categorias / gastos (tipo, método de pago, cierre)
--       + gastos_efectivo / _tarjeta / _transferencia / _yape / _plin en caja_cierres
-- v22: + usuario_sedes (un usuario con varias sedes) + empresa_config.gastos_afectan_caja
-- v23: + compras / compras_detalle (compras de inventario con costo promedio ponderado) + inventario.lote
-- v24: + roles / rol_permisos (roles configurables) + usuarios.rol_id
-- v25: + roles.rol_base admite admin (roles propios con acceso completo) + permiso inventario.ingresar
-- v26: + citas.ver_todas / historia.editar_ajenas en los roles que hoy ven y editan todo
-- v27: + permiso inventario.exportar (Excel del inventario)
-- v28: + pagos de compras (compras.condicion_pago/estado_pago…, gastos.compra_id) + permiso compras.pagar
-- v29: + servicios_catalogo.costo + factura_items.servicio_id (margen de servicios)
-- v30: + cita_proxima_id en vacunas, desparasitaciones e historia_clinica (cita de la próxima dosis / control)
-- v31: + inventario_lotes + factura_item_lotes (lotes por producto, salida FEFO)
-- v32: + traslados / traslado_items / traslado_item_lotes / inventario_equivalencias + permisos inventario.trasladar / recibir_traslado
-- v33: + empresa_config.ocultar_terminados (productos con stock 0 ocultos en la venta)
-- v34: + mascotas.estado / fecha_fallecimiento / causa_fallecimiento, usuarios.colegiatura e informes_medicos
-- v18: + WhatsApp Meta (API oficial): wa_meta_plantillas, wa_meta_conversaciones, wa_meta_mensajes
--       + wa_mensajes_log.proveedor / wamid / estados entregado y leido
--       + wa_campanas.proveedor / meta_plantilla_id
-- Ejecutar al crear nueva clínica
-- Compatible MySQL 5.7+ / MySQL 8+
-- ============================================================

-- ── Sedes ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sedes (
  id           INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  nombre       VARCHAR(150)  NOT NULL,
  direccion    VARCHAR(255)  NULL,
  telefono     VARCHAR(30)   NULL,
  email        VARCHAR(100)  NULL,
  ciudad       VARCHAR(100)  NULL,
  activo       TINYINT(1)    NOT NULL DEFAULT 1,
  es_principal TINYINT(1)    NOT NULL DEFAULT 0,
  created_at   TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT INTO sedes (nombre, es_principal, activo) VALUES ('Sede Principal', 1, 1);

-- ── Roles y permisos (v24) ───────────────────────────────────
-- Catálogo de permisos: src/config/permisos.catalogo.js. El permiso real de un usuario
-- es el de su rol recortado por el plan de la clínica (vet_master.saas_planes.permisos).
CREATE TABLE IF NOT EXISTS roles (
  id            INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  codigo        VARCHAR(40)   NULL COMMENT 'Solo roles del sistema (admin, veterinario, ...)',
  nombre        VARCHAR(60)   NOT NULL,
  descripcion   VARCHAR(255)  NULL,
  es_sistema    TINYINT(1)    NOT NULL DEFAULT 0,
  es_admin      TINYINT(1)    NOT NULL DEFAULT 0,
  atiende_citas TINYINT(1)    NOT NULL DEFAULT 0,
  rol_base      ENUM('admin','veterinario','recepcionista','veterinario_recepcionista','groomer') NULL DEFAULT NULL
                COMMENT 'Roles propios: rol fijo equivalente (usuarios.rol). admin = acceso completo',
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

-- ── Usuarios ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS usuarios (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre               VARCHAR(100) NOT NULL,
  email                VARCHAR(150) NOT NULL UNIQUE,
  password             VARCHAR(255) NOT NULL,
  rol                  ENUM('admin','veterinario','recepcionista','veterinario_recepcionista','groomer') NOT NULL DEFAULT 'recepcionista',
  rol_id               INT UNSIGNED NULL DEFAULT NULL COMMENT 'roles.id (v24). Si es NULL se usa el rol del sistema de usuarios.rol',
  sede_id              INT UNSIGNED NULL DEFAULT NULL,
  activo               TINYINT(1)   NOT NULL DEFAULT 1,
  must_change_password TINYINT(1)   NOT NULL DEFAULT 1,
  last_password_change TIMESTAMP    NULL DEFAULT NULL,
  colegiatura          VARCHAR(30)  NULL DEFAULT NULL COMMENT 'N.° de colegiatura (CMVP)',
  created_at           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sede (sede_id),
  CONSTRAINT fk_usuarios_rol FOREIGN KEY (rol_id) REFERENCES roles(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Sedes a las que entra cada usuario (usuarios.sede_id es su sede principal)
CREATE TABLE IF NOT EXISTS usuario_sedes (
  usuario_id INT UNSIGNED NOT NULL,
  sede_id    INT UNSIGNED NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usuario_id, sede_id),
  INDEX idx_sede (sede_id),
  FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
  FOREIGN KEY (sede_id)    REFERENCES sedes(id)    ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── Propietarios ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS propietarios (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  tipo_documento   ENUM('DNI','RUC','CE','PASAPORTE','OTRO') NOT NULL DEFAULT 'DNI',
  nombre           VARCHAR(100) NOT NULL,
  apellido         VARCHAR(100) NOT NULL,
  dni              VARCHAR(20)  NULL,
  telefono         VARCHAR(30)  NULL,
  email            VARCHAR(150) NULL,
  direccion        VARCHAR(255) NULL,
  ruc              VARCHAR(20)  NULL,
  razon_social     VARCHAR(200) NULL,
  direccion_fiscal VARCHAR(255) NULL,
  es_generico      TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = cliente Publico General del Punto de Venta',
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── Mascotas ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS mascotas (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  propietario_id   INT UNSIGNED NOT NULL,
  nombre           VARCHAR(100) NOT NULL,
  especie          VARCHAR(50)  NOT NULL,
  raza             VARCHAR(100) NULL,
  sexo             ENUM('macho','hembra','desconocido') NOT NULL DEFAULT 'desconocido',
  fecha_nacimiento DATE         NULL,
  peso_kg          DECIMAL(6,2) NULL,
  color            VARCHAR(100) NULL,
  microchip        VARCHAR(100) NULL,
  alergias         TEXT         NULL,
  alertas_medicas  TEXT         NULL,
  foto_blob        VARCHAR(500) NULL DEFAULT NULL,
  foto_updated_at  DATETIME     NULL DEFAULT NULL,
  fecha_fallecimiento  DATE         NULL DEFAULT NULL,
  causa_fallecimiento  VARCHAR(500) NULL DEFAULT NULL,
  fallecimiento_por_id INT UNSIGNED NULL DEFAULT NULL COMMENT 'Usuario que registró el fallecimiento',
  estado           ENUM('activa','fallecida') NOT NULL DEFAULT 'activa',
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (propietario_id) REFERENCES propietarios(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ── Citas ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS citas (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id     INT UNSIGNED NOT NULL,
  veterinario_id INT UNSIGNED NOT NULL,
  creada_por_id  INT UNSIGNED NOT NULL,
  sede_id        INT UNSIGNED NULL DEFAULT NULL,
  fecha_hora     DATETIME     NOT NULL,
  duracion_min   SMALLINT     NOT NULL DEFAULT 30,
  motivo         VARCHAR(255) NOT NULL,
  tipo_cita      ENUM('medica','vacuna','desparasitacion','estetica') NOT NULL DEFAULT 'medica'
                 COMMENT 'Tipo de atencion — define redireccion automatica al atender',
  notas          TEXT         NULL,
  estado         ENUM('pendiente','confirmada','en_curso','completada','cancelada') NOT NULL DEFAULT 'pendiente',
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id) ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  FOREIGN KEY (creada_por_id)  REFERENCES usuarios(id) ON DELETE RESTRICT,
  INDEX idx_fecha     (fecha_hora),
  INDEX idx_estado    (estado),
  INDEX idx_tipo_cita (tipo_cita),
  INDEX idx_sede      (sede_id)
) ENGINE=InnoDB;

-- ── Historia clínica ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS historia_clinica (
  id                      INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id              INT UNSIGNED NOT NULL,
  veterinario_id          INT UNSIGNED NOT NULL,
  cita_id                 INT UNSIGNED NULL,
  cita_proxima_id         INT UNSIGNED NULL DEFAULT NULL COMMENT 'Cita de control agendada (v30)',
  fecha                   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  motivo                  VARCHAR(255) NOT NULL,
  anamnesis               TEXT         NULL,
  exploracion             TEXT         NULL,
  diagnostico             TEXT         NULL,
  tratamiento             TEXT         NULL,
  pruebas_complementarias MEDIUMTEXT   NULL,
  observaciones           TEXT         NULL,
  peso_kg                 DECIMAL(6,2) NULL,
  temperatura_c           DECIMAL(4,1) NULL,
  created_at              TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id) ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  FOREIGN KEY (cita_id)        REFERENCES citas(id)    ON DELETE SET NULL,
  INDEX idx_mascota (mascota_id)
) ENGINE=InnoDB;

-- ── Seguimientos de consulta ─────────────────────────────────
CREATE TABLE IF NOT EXISTS historia_seguimientos (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  historia_id    INT UNSIGNED NOT NULL,
  veterinario_id INT UNSIGNED NOT NULL,
  fecha          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  evolucion      TEXT         NOT NULL,
  tratamiento    TEXT         NULL,
  pruebas_complementarias TEXT         NULL,
  observaciones  TEXT         NULL,
  peso_kg        DECIMAL(6,2) NULL,
  temperatura_c  DECIMAL(4,1) NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (historia_id)    REFERENCES historia_clinica(id) ON DELETE CASCADE,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id)         ON DELETE RESTRICT,
  INDEX idx_historia (historia_id)
) ENGINE=InnoDB;

-- ── Recetas ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS recetas (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  historia_clinica_id INT UNSIGNED NOT NULL,
  medicamento         VARCHAR(200) NOT NULL,
  dosis               VARCHAR(100) NOT NULL,
  frecuencia          VARCHAR(100) NOT NULL,
  duracion_dias       TINYINT      NULL,
  instrucciones       TEXT         NULL,
  FOREIGN KEY (historia_clinica_id) REFERENCES historia_clinica(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── Vacunas ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS vacunas (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id       INT UNSIGNED NOT NULL,
  veterinario_id   INT UNSIGNED NOT NULL,
  nombre           VARCHAR(150) NOT NULL,
  fabricante       VARCHAR(100) NULL,
  lote             VARCHAR(100) NULL,
  fecha_aplicacion DATE         NOT NULL,
  proxima_dosis    DATE         NULL,
  cita_proxima_id  INT UNSIGNED NULL DEFAULT NULL COMMENT 'Cita agendada para la próxima dosis (v30)',
  notas            TEXT         NULL,
  notificado       TINYINT(1)   NOT NULL DEFAULT 0,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id) ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  INDEX idx_mascota (mascota_id),
  INDEX idx_proxima (proxima_dosis)
) ENGINE=InnoDB;

-- ── Desparasitaciones ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS desparasitaciones (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id       INT UNSIGNED NOT NULL,
  veterinario_id   INT UNSIGNED NOT NULL,
  tipo             ENUM('interna','externa','interna_externa') NOT NULL DEFAULT 'interna',
  producto         VARCHAR(150) NOT NULL,
  dosis            VARCHAR(100) NULL,
  fecha_aplicacion DATE         NOT NULL,
  proxima_dosis    DATE         NULL,
  cita_proxima_id  INT UNSIGNED NULL DEFAULT NULL COMMENT 'Cita agendada para la próxima dosis (v30)',
  notas            TEXT         NULL,
  notificado       TINYINT(1)   NOT NULL DEFAULT 0,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id) ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  INDEX idx_mascota (mascota_id),
  INDEX idx_proxima (proxima_dosis),
  INDEX idx_notif   (notificado)
) ENGINE=InnoDB;

-- ── Inventario ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS inventario (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  nombre            VARCHAR(200)  NOT NULL,
  categoria         ENUM('medicamento','vacuna','insumo','alimento','accesorio','otro') NOT NULL DEFAULT 'medicamento',
  codigo_barras     VARCHAR(50)   NULL DEFAULT NULL COMMENT 'Codigo de barras (lector)',
  favorito          TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = boton rapido en el Punto de Venta',
  descripcion       TEXT          NULL,
  cantidad          DECIMAL(10,2) NOT NULL DEFAULT 0,
  unidad            VARCHAR(30)   NOT NULL DEFAULT 'unidad',
  precio_compra     DECIMAL(10,2) NOT NULL DEFAULT 0.00
                    COMMENT 'Precio de compra al proveedor (costo)',
  precio_unitario   DECIMAL(10,2) NULL
                    COMMENT 'Precio de venta al cliente',
  proveedor         VARCHAR(150)  NULL,
  stock_minimo      DECIMAL(10,2) NOT NULL DEFAULT 5,
  fecha_vencimiento DATE          NULL,
  lote              VARCHAR(50)   NULL DEFAULT NULL COMMENT 'Lote vigente (medicamentos)',
  sede_id           INT UNSIGNED  NULL DEFAULT NULL,
  created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_sede        (sede_id),
  INDEX idx_vencimiento (fecha_vencimiento),
  INDEX idx_inv_codigo_barras (codigo_barras)
) ENGINE=InnoDB;

-- ── Lotes de inventario (v31) ─────────────────────────────────
-- inventario.cantidad es el total; aquí, el desglose por lote/vencimiento (lo demás es "sin lote")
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

-- ── Traslados entre sedes (v32) ───────────────────────────────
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

-- ── Estética ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS servicios_estetica (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id      INT UNSIGNED NOT NULL,
  atendido_por_id INT UNSIGNED NOT NULL,
  cita_id         INT UNSIGNED NULL,
  fecha           DATE         NOT NULL,
  tipo_bano       ENUM('basico','completo','medicado','deslanado') NOT NULL DEFAULT 'basico',
  incluye_corte   TINYINT(1)   NOT NULL DEFAULT 0,
  incluye_unas    TINYINT(1)   NOT NULL DEFAULT 0,
  incluye_dental  TINYINT(1)   NOT NULL DEFAULT 0,
  productos       VARCHAR(255) NULL,
  precio          DECIMAL(8,2) NULL,
  observaciones   TEXT         NULL,
  sede_id         INT UNSIGNED NULL DEFAULT NULL,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (mascota_id)      REFERENCES mascotas(id) ON DELETE RESTRICT,
  FOREIGN KEY (atendido_por_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  FOREIGN KEY (cita_id)         REFERENCES citas(id)    ON DELETE SET NULL,
  INDEX idx_sede (sede_id)
) ENGINE=InnoDB;

-- ── Fotos de estética ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS estetica_fotos (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  estetica_id    INT UNSIGNED NOT NULL,
  momento        ENUM('antes','despues') NOT NULL,
  url            VARCHAR(500) NOT NULL,
  nombre_archivo VARCHAR(200) NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (estetica_id) REFERENCES servicios_estetica(id) ON DELETE CASCADE,
  INDEX idx_estetica (estetica_id)
) ENGINE=InnoDB;

-- ── Notificaciones ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notificaciones (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  usuario_id INT UNSIGNED NULL,
  tipo       VARCHAR(50)  NOT NULL,
  titulo     VARCHAR(200) NOT NULL,
  mensaje    TEXT         NULL,
  leida      TINYINT(1)   NOT NULL DEFAULT 0,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_usuario (usuario_id),
  INDEX idx_leida   (leida)
) ENGINE=InnoDB;

-- ── Catálogo de servicios ────────────────────────────────────
CREATE TABLE IF NOT EXISTS servicios_catalogo (
  id          INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  nombre      VARCHAR(150)  NOT NULL,
  categoria   ENUM('consulta','vacunacion','estetica','cirugia','laboratorio',
                   'medicamento','otro','eutanasia','internamiento','imagenologia') NOT NULL DEFAULT 'consulta',
  precio      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  costo       DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Costo para la clínica (margen) — v29',
  descripcion TEXT          NULL,
  activo      TINYINT(1)    NOT NULL DEFAULT 1,
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── Exámenes en atenciones y seguimientos (v14) ─────────────
-- servicio_id apunta a servicios_catalogo (categoria laboratorio / imagenologia)
-- nombre_examen guarda copia del nombre para no depender del catálogo
CREATE TABLE IF NOT EXISTS historia_examenes (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  historia_id       INT UNSIGNED  NOT NULL,
  seguimiento_id    INT UNSIGNED  NULL DEFAULT NULL,
  mascota_id        INT UNSIGNED  NOT NULL,
  servicio_id       INT UNSIGNED  NULL DEFAULT NULL,
  nombre_examen     VARCHAR(150)  NOT NULL,
  categoria         VARCHAR(30)   NULL DEFAULT NULL,
  fecha             DATETIME      NOT NULL,
  observaciones     TEXT          NULL,
  registrado_por_id INT UNSIGNED  NOT NULL,
  created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (historia_id)       REFERENCES historia_clinica(id)      ON DELETE CASCADE,
  FOREIGN KEY (seguimiento_id)    REFERENCES historia_seguimientos(id) ON DELETE CASCADE,
  FOREIGN KEY (mascota_id)        REFERENCES mascotas(id)              ON DELETE RESTRICT,
  FOREIGN KEY (servicio_id)       REFERENCES servicios_catalogo(id)    ON DELETE SET NULL,
  FOREIGN KEY (registrado_por_id) REFERENCES usuarios(id)              ON DELETE RESTRICT,
  INDEX idx_historia    (historia_id),
  INDEX idx_seguimiento (seguimiento_id),
  INDEX idx_mascota     (mascota_id, fecha)
) ENGINE=InnoDB;

-- Informes médicos emitidos (v34): se guardan tal como se imprimieron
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

-- Archivos adjuntos (contenedor privado de Azure: vet-examenes)
CREATE TABLE IF NOT EXISTS historia_examen_archivos (
  id              INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  examen_id       INT UNSIGNED  NOT NULL,
  blob_name       VARCHAR(500)  NOT NULL,
  nombre_original VARCHAR(255)  NOT NULL,
  mime_type       VARCHAR(100)  NOT NULL,
  tamano_bytes    INT UNSIGNED  NOT NULL DEFAULT 0,
  subido_por_id   INT UNSIGNED  NOT NULL,
  created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (examen_id)     REFERENCES historia_examenes(id) ON DELETE CASCADE,
  FOREIGN KEY (subido_por_id) REFERENCES usuarios(id)          ON DELETE RESTRICT,
  INDEX idx_examen (examen_id)
) ENGINE=InnoDB;

-- ── Empresa config ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS empresa_config (
  id                 INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  nombre             VARCHAR(150)  NOT NULL DEFAULT 'VetClinic',
  razon_social       VARCHAR(200)  NULL,
  ruc                VARCHAR(20)   NULL,
  direccion          VARCHAR(255)  NULL,
  distrito           VARCHAR(100)  NULL,
  ciudad             VARCHAR(100)  NULL DEFAULT 'Lima',
  telefono           VARCHAR(30)   NULL,
  email              VARCHAR(100)  NULL,
  web                VARCHAR(100)  NULL,
  logo_url           VARCHAR(500)  NULL,
  moneda             VARCHAR(10)   NOT NULL DEFAULT 'PEN',
  simbolo_moneda     VARCHAR(10)   NOT NULL DEFAULT 'S/.',
  igv_porcentaje     DECIMAL(5,2)  NOT NULL DEFAULT 18.00,
  serie_boleta       VARCHAR(10)   NOT NULL DEFAULT 'B001',
  serie_factura      VARCHAR(10)   NOT NULL DEFAULT 'F001',
  correlativo_b      INT UNSIGNED  NOT NULL DEFAULT 1,
  correlativo_f      INT UNSIGNED  NOT NULL DEFAULT 1,
  pie_documento      TEXT          NULL,
  ubigeo             VARCHAR(6)    NULL,
  sunat_activo       TINYINT(1)    NOT NULL DEFAULT 0,
  sunat_modo         ENUM('beta','produccion') NOT NULL DEFAULT 'beta',
  ose_proveedor      VARCHAR(20)   NULL DEFAULT 'nubefact',
  ose_api_key        TEXT          NULL,
  sunat_usuario_sol  VARCHAR(100)  NULL,
  sunat_clave_sol    TEXT          NULL,
  fe_serie_boleta    VARCHAR(4)    NOT NULL DEFAULT 'B001',
  fe_serie_factura   VARCHAR(4)    NOT NULL DEFAULT 'F001',
  fe_serie_nota_cred VARCHAR(4)    NOT NULL DEFAULT 'BC01',
  nubefact_ruta      VARCHAR(100)  NULL,
  nubefact_token     TEXT          NULL,
  serie_proforma        VARCHAR(10)       NOT NULL DEFAULT 'P001' COMMENT 'Serie interna de proformas (no SUNAT)',
  correlativo_p         INT UNSIGNED      NOT NULL DEFAULT 1      COMMENT 'Siguiente numero de proforma',
  proforma_validez_dias SMALLINT UNSIGNED NOT NULL DEFAULT 30     COMMENT 'Validez por defecto (dias)',
  proforma_condiciones  TEXT              NULL                    COMMENT 'Condiciones al pie (NULL = texto por defecto)',
  gastos_afectan_caja   TINYINT(1)        NOT NULL DEFAULT 1      COMMENT '1 = los gastos se descuentan en el cierre de caja',
  ocultar_terminados    TINYINT(1)        NOT NULL DEFAULT 0      COMMENT '1 = productos con stock 0 no aparecen en la venta',
  updated_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ── Facturas ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS facturas (
  id                       INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  numero                   VARCHAR(20)   NOT NULL UNIQUE,
  tipo                     ENUM('boleta','factura') NOT NULL DEFAULT 'boleta',
  propietario_id           INT UNSIGNED  NOT NULL,
  mascota_id               INT UNSIGNED  NULL,
  cita_id                  INT UNSIGNED  NULL,
  emitido_por_id           INT UNSIGNED  NOT NULL,
  sede_id                  INT UNSIGNED  NULL DEFAULT NULL,
  fecha                    DATE          NOT NULL,
  -- Desglose de montos
  subtotal_bruto           DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Suma bruta antes de descuentos',
  descuento_items          DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Suma de descuentos por item',
  descuento_global         DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Descuento global sobre subtotal',
  descuento_global_pct     DECIMAL(5,2)  NOT NULL DEFAULT 0.00 COMMENT 'Porcentaje de descuento global',
  comision_tarjeta         DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Comision bancaria (informativa, no suma al total)',
  comision_tarjeta_pct     DECIMAL(5,2)  NOT NULL DEFAULT 0.00 COMMENT 'Porcentaje de comision bancaria',
  subtotal                 DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Base imponible sin IGV',
  igv                      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  total                    DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Total = subtotal + IGV',
  -- Estado y pago
  estado                   ENUM('pendiente','pagado','anulado') NOT NULL DEFAULT 'pendiente',
  metodo_pago              ENUM('efectivo','tarjeta','transferencia','yape','plin') NULL,
  notas                    TEXT          NULL,
  observaciones            TEXT          NULL,
  anulado_por              VARCHAR(100)  NULL,
  -- Datos para factura con RUC
  cliente_ruc              VARCHAR(20)   NULL,
  cliente_razon_social     VARCHAR(200)  NULL,
  cliente_direccion_fiscal VARCHAR(255)  NULL,
  -- SUNAT / Facturación electrónica
  sunat_estado             VARCHAR(20)   NULL DEFAULT NULL,
  sunat_hash               VARCHAR(100)  NULL,
  sunat_cdr                TEXT          NULL,
  xml_firmado              LONGTEXT      NULL,
  sunat_enviado_at         TIMESTAMP     NULL,
  sunat_mensaje            TEXT          NULL,
  enlace_pdf               VARCHAR(500)  NULL,
  enlace_xml               VARCHAR(500)  NULL,
  created_at               TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               TIMESTAMP     NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (propietario_id) REFERENCES propietarios(id) ON DELETE RESTRICT,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id)     ON DELETE SET NULL,
  FOREIGN KEY (cita_id)        REFERENCES citas(id)        ON DELETE SET NULL,
  FOREIGN KEY (emitido_por_id) REFERENCES usuarios(id)     ON DELETE RESTRICT,
  INDEX idx_fecha        (fecha),
  INDEX idx_estado       (estado),
  INDEX idx_sunat_estado (sunat_estado),
  INDEX idx_sede         (sede_id),
  proforma_id              INT UNSIGNED  NULL DEFAULT NULL COMMENT 'Proforma de la que se genero este comprobante',
  INDEX idx_fact_proforma (proforma_id),
  origen                   ENUM('atencion','punto_venta') NOT NULL DEFAULT 'atencion' COMMENT 'Donde se genero el comprobante',
  INDEX idx_fact_origen (origen)
) ENGINE=InnoDB;

-- ── Items de factura ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS factura_items (
  id                      INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  factura_id              INT UNSIGNED  NOT NULL,
  descripcion             VARCHAR(255)  NOT NULL,
  cantidad                DECIMAL(8,2)  NOT NULL DEFAULT 1.00,
  precio_unit             DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  descuento_pct           DECIMAL(5,2)  NOT NULL DEFAULT 0.00
                          COMMENT 'Descuento por item en porcentaje',
  descuento_monto         DECIMAL(10,2) NOT NULL DEFAULT 0.00
                          COMMENT 'Monto descontado en este item',
  subtotal                DECIMAL(10,2) NOT NULL DEFAULT 0.00
                          COMMENT 'Precio final despues del descuento por item',
  inventario_id           INT UNSIGNED  NULL DEFAULT NULL,
  servicio_id             INT UNSIGNED  NULL DEFAULT NULL COMMENT 'Servicio del catálogo vendido (v29)',
  precio_compra_snapshot  DECIMAL(10,2) NOT NULL DEFAULT 0.00
                          COMMENT 'Costo al momento de la venta: precio de compra (producto) o costo (servicio)',
  FOREIGN KEY (factura_id)    REFERENCES facturas(id)   ON DELETE CASCADE,
  FOREIGN KEY (inventario_id) REFERENCES inventario(id) ON DELETE SET NULL,
  INDEX idx_fitem_servicio (servicio_id)
) ENGINE=InnoDB;

-- De qué lote salió cada venta (v31), para devolverlo al anular
CREATE TABLE IF NOT EXISTS factura_item_lotes (
  id              INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  factura_item_id INT UNSIGNED  NOT NULL,
  lote_id         INT UNSIGNED  NOT NULL,
  cantidad        DECIMAL(10,2) NOT NULL,
  INDEX idx_fil_item (factura_item_id),
  INDEX idx_fil_lote (lote_id)
) ENGINE=InnoDB;

-- ── Pagos de factura ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS factura_pagos (
  id          INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  factura_id  INT UNSIGNED  NOT NULL,
  metodo_pago ENUM('efectivo','tarjeta','transferencia','yape','plin') NOT NULL,
  monto       DECIMAL(10,2) NOT NULL,
  referencia  VARCHAR(100)  NULL,
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (factura_id) REFERENCES facturas(id) ON DELETE CASCADE,
  INDEX idx_factura (factura_id)
) ENGINE=InnoDB;

-- ── Proformas (cotizaciones — no son comprobante SUNAT) ──────
CREATE TABLE IF NOT EXISTS proformas (
  id                    INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  numero                VARCHAR(20)   NOT NULL UNIQUE                 COMMENT 'Ej: P001-00001',
  propietario_id        INT UNSIGNED  NOT NULL,
  mascota_id            INT UNSIGNED  NULL,
  historia_clinica_id   INT UNSIGNED  NULL                            COMMENT 'Atencion desde la que se genero (opcional)',
  creado_por_id         INT UNSIGNED  NOT NULL,
  sede_id               INT UNSIGNED  NULL DEFAULT NULL,
  fecha                 DATE          NOT NULL,
  validez_dias          SMALLINT UNSIGNED NOT NULL DEFAULT 30,
  validez_hasta         DATE          NOT NULL,
  estado                ENUM('borrador','enviada','aceptada','rechazada','vencida','facturada')
                        NOT NULL DEFAULT 'borrador',
  igv_incluido          TINYINT(1)    NOT NULL DEFAULT 1,
  subtotal_bruto        DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  descuento_items       DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  descuento_global      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  descuento_global_pct  DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
  subtotal              DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  igv                   DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  total                 DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  notas                 TEXT          NULL,
  condiciones           TEXT          NULL,
  motivo_rechazo        VARCHAR(255)  NULL,
  factura_id            INT UNSIGNED  NULL,
  enviada_at            DATETIME      NULL,
  aceptada_at           DATETIME      NULL,
  rechazada_at          DATETIME      NULL,
  facturada_at          DATETIME      NULL,
  created_at            TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP     NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (propietario_id)      REFERENCES propietarios(id)     ON DELETE RESTRICT,
  FOREIGN KEY (mascota_id)          REFERENCES mascotas(id)         ON DELETE SET NULL,
  FOREIGN KEY (historia_clinica_id) REFERENCES historia_clinica(id) ON DELETE SET NULL,
  FOREIGN KEY (creado_por_id)       REFERENCES usuarios(id)         ON DELETE RESTRICT,
  FOREIGN KEY (factura_id)          REFERENCES facturas(id)         ON DELETE SET NULL,
  INDEX idx_prof_fecha       (fecha),
  INDEX idx_prof_estado      (estado),
  INDEX idx_prof_validez     (validez_hasta),
  INDEX idx_prof_propietario (propietario_id),
  INDEX idx_prof_sede        (sede_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS proforma_items (
  id               INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  proforma_id      INT UNSIGNED  NOT NULL,
  orden            SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  tipo             ENUM('servicio','producto','libre') NOT NULL DEFAULT 'libre',
  servicio_id      INT UNSIGNED  NULL,
  inventario_id    INT UNSIGNED  NULL,
  descripcion      VARCHAR(255)  NOT NULL,
  cantidad         DECIMAL(8,2)  NOT NULL DEFAULT 1.00,
  precio_unit      DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT 'Precio congelado al cotizar',
  descuento_pct    DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
  descuento_monto  DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  subtotal         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  FOREIGN KEY (proforma_id)   REFERENCES proformas(id)          ON DELETE CASCADE,
  FOREIGN KEY (servicio_id)   REFERENCES servicios_catalogo(id) ON DELETE SET NULL,
  FOREIGN KEY (inventario_id) REFERENCES inventario(id)         ON DELETE SET NULL,
  INDEX idx_pitem_proforma (proforma_id)
) ENGINE=InnoDB;

-- ── Caja ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS caja_cierres (
  id                    INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  fecha                 DATE          NOT NULL,
  turno                 ENUM('mañana','tarde','dia_completo') NOT NULL DEFAULT 'dia_completo',
  realizado_por_id      INT UNSIGNED  NOT NULL,
  sede_id               INT UNSIGNED  NULL DEFAULT NULL,
  monto_inicial         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_efectivo      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_tarjeta       DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_transferencia DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_yape          DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_plin          DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  sistema_total         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  total_gastos          DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  gastos_efectivo       DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  gastos_tarjeta        DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  gastos_transferencia  DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  gastos_yape           DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  gastos_plin           DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  conteo_fisico         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  diferencia            DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  estado                ENUM('borrador','cerrado') NOT NULL DEFAULT 'borrador',
  observaciones         TEXT          NULL,
  created_at            TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (realizado_por_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  INDEX idx_fecha  (fecha),
  INDEX idx_estado (estado),
  INDEX idx_sede   (sede_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS caja_gastos (
  id          INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  cierre_id   INT UNSIGNED  NOT NULL,
  descripcion VARCHAR(200)  NOT NULL,
  monto       DECIMAL(10,2) NOT NULL,
  categoria   ENUM('compra','servicio','pago_proveedor','otro') NOT NULL DEFAULT 'otro',
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (cierre_id) REFERENCES caja_cierres(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── Gastos diarios (v21) ──────────────────────────────────────
-- caja_gastos queda solo como histórico; los gastos nuevos van en `gastos`.
CREATE TABLE IF NOT EXISTS gastos_categorias (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre     VARCHAR(60)  NOT NULL,
  icono      VARCHAR(16)  NULL,
  color      VARCHAR(7)   NULL,
  orden      SMALLINT     NOT NULL DEFAULT 0,
  activo     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_nombre (nombre)
) ENGINE=InnoDB;

INSERT IGNORE INTO gastos_categorias (nombre, icono, color, orden) VALUES
  ('Compras e insumos',         '💊', '#0f766e', 1),
  ('Pago a proveedores',        '📦', '#1d4ed8', 2),
  ('Servicios básicos',         '💡', '#b45309', 3),
  ('Alquiler',                  '🏠', '#7c3aed', 4),
  ('Sueldos y honorarios',      '👥', '#be185d', 5),
  ('Movilidad y delivery',      '🛵', '#0369a1', 6),
  ('Limpieza y mantenimiento',  '🧹', '#15803d', 7),
  ('Alimentación y refrigerio', '☕', '#a16207', 8),
  ('Publicidad y marketing',    '📣', '#c2410c', 9),
  ('Impuestos y trámites',      '🏛️', '#475569', 10),
  ('Otros',                     '📌', '#64748b', 99);

CREATE TABLE IF NOT EXISTS gastos (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  fecha             DATE          NOT NULL,
  sede_id           INT UNSIGNED  NULL DEFAULT NULL,
  categoria_id      INT UNSIGNED  NOT NULL,
  descripcion       VARCHAR(255)  NOT NULL,
  monto             DECIMAL(10,2) NOT NULL,
  metodo_pago       ENUM('efectivo','tarjeta','transferencia','yape','plin') NOT NULL DEFAULT 'efectivo',
  proveedor         VARCHAR(120)  NULL,
  comprobante       VARCHAR(60)   NULL COMMENT 'N° de boleta/factura/recibo del proveedor',
  compra_id         INT UNSIGNED  NULL DEFAULT NULL COMMENT 'Pago de esta compra (v28)',
  registrado_por_id INT UNSIGNED  NOT NULL,
  cierre_id         INT UNSIGNED  NULL DEFAULT NULL COMMENT 'Cierre de caja que lo incluyó',
  anulado           TINYINT(1)    NOT NULL DEFAULT 0,
  anulado_por_id    INT UNSIGNED  NULL,
  anulado_motivo    VARCHAR(200)  NULL,
  anulado_at        DATETIME      NULL,
  created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (categoria_id)      REFERENCES gastos_categorias(id) ON DELETE RESTRICT,
  FOREIGN KEY (registrado_por_id) REFERENCES usuarios(id)          ON DELETE RESTRICT,
  FOREIGN KEY (cierre_id)         REFERENCES caja_cierres(id)      ON DELETE SET NULL,
  INDEX idx_fecha     (fecha),
  INDEX idx_sede      (sede_id),
  INDEX idx_categoria (categoria_id),
  INDEX idx_cierre    (cierre_id),
  INDEX idx_compra    (compra_id)
) ENGINE=InnoDB;

-- ── Compras de inventario (v23) ──────────────────────────────
CREATE TABLE IF NOT EXISTS compras (
  id                 INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  sede_id            INT UNSIGNED  NULL DEFAULT NULL,
  tipo_comprobante   ENUM('factura','boleta','nota_venta','guia','otro') NOT NULL DEFAULT 'factura',
  serie              VARCHAR(10)   NULL,
  numero             VARCHAR(20)   NOT NULL,
  fecha_emision      DATE          NOT NULL,
  proveedor_ruc      VARCHAR(11)   NULL,
  proveedor_nombre   VARCHAR(200)  NOT NULL,
  modo_igv           ENUM('sin_igv','con_igv','no_afecto') NOT NULL DEFAULT 'sin_igv'
                     COMMENT 'Cómo vienen los precios del comprobante',
  igv_porcentaje     DECIMAL(5,2)  NOT NULL DEFAULT 18.00,
  subtotal           DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'Valor de compra sin IGV',
  igv                DECIMAL(12,2) NOT NULL DEFAULT 0,
  total              DECIMAL(12,2) NOT NULL DEFAULT 0,
  observaciones      VARCHAR(255)  NULL,
  -- Pago (v28): cada pago es un gasto con gastos.compra_id
  condicion_pago     ENUM('contado','credito') NOT NULL DEFAULT 'contado',
  fecha_limite_pago  DATE          NULL,
  pagado_externo     DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'Pagado fuera del sistema (compras anteriores a v28)',
  monto_pagado       DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'pagado_externo + pagos vigentes (gastos.compra_id)',
  estado_pago        ENUM('pendiente','parcial','pagado') NOT NULL DEFAULT 'pendiente',
  registrado_por_id  INT UNSIGNED  NOT NULL,
  created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_compras_fecha (fecha_emision),
  INDEX idx_compras_sede  (sede_id),
  INDEX idx_compras_doc   (proveedor_ruc, serie, numero),
  INDEX idx_compras_pago  (estado_pago, fecha_limite_pago),
  FOREIGN KEY (registrado_por_id) REFERENCES usuarios(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS compras_detalle (
  id                 INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  compra_id          INT UNSIGNED  NOT NULL,
  inventario_id      INT UNSIGNED  NOT NULL,
  descripcion        VARCHAR(200)  NOT NULL COMMENT 'Nombre del producto al momento de la compra',
  cantidad           DECIMAL(10,2) NOT NULL,
  precio_unitario    DECIMAL(12,4) NOT NULL COMMENT 'Precio unitario tal como figura en el comprobante',
  costo_unitario     DECIMAL(12,4) NOT NULL COMMENT 'Costo unitario que entra al inventario (con IGV)',
  subtotal           DECIMAL(12,2) NOT NULL COMMENT 'cantidad × precio_unitario',
  lote               VARCHAR(50)   NULL,
  fecha_vencimiento  DATE          NULL,
  stock_anterior     DECIMAL(10,2) NOT NULL DEFAULT 0,
  costo_anterior     DECIMAL(10,2) NOT NULL DEFAULT 0,
  costo_promedio     DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT 'Nuevo precio_compra del producto',
  INDEX idx_cd_inventario (inventario_id),
  FOREIGN KEY (compra_id) REFERENCES compras(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── Carnets digitales ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS carnets_digitales (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  mascota_id INT UNSIGNED NOT NULL UNIQUE,
  token      VARCHAR(64)  NOT NULL UNIQUE,
  activo     TINYINT(1)   NOT NULL DEFAULT 1,
  vistas     INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_token   (token),
  INDEX idx_mascota (mascota_id),
  FOREIGN KEY (mascota_id) REFERENCES mascotas(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── Consentimientos ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS consentimientos_plantillas (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre     VARCHAR(150) NOT NULL,
  tipo       ENUM('cirugia','anestesia','procedimiento','estetica','vacunacion','otro')
             NOT NULL DEFAULT 'procedimiento',
  contenido  LONGTEXT     NOT NULL,
  activo     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS consentimientos_generados (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  plantilla_id    INT UNSIGNED NOT NULL,
  mascota_id      INT UNSIGNED NOT NULL,
  propietario_id  INT UNSIGNED NOT NULL,
  veterinario_id  INT UNSIGNED NOT NULL,
  contenido_final LONGTEXT     NOT NULL,
  firmado         TINYINT(1)   NOT NULL DEFAULT 0,
  firmado_at      TIMESTAMP    NULL,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (plantilla_id)   REFERENCES consentimientos_plantillas(id) ON DELETE RESTRICT,
  FOREIGN KEY (mascota_id)     REFERENCES mascotas(id)                   ON DELETE RESTRICT,
  FOREIGN KEY (propietario_id) REFERENCES propietarios(id)               ON DELETE RESTRICT,
  FOREIGN KEY (veterinario_id) REFERENCES usuarios(id)                   ON DELETE RESTRICT,
  INDEX idx_mascota (mascota_id)
) ENGINE=InnoDB;

-- ── WhatsApp ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wa_config (
  id                                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  activo                                TINYINT(1)   NOT NULL DEFAULT 0,
  codigo_pais                           VARCHAR(5)   NOT NULL DEFAULT '+51',
  recordatorio_citas_activo             TINYINT(1)   NOT NULL DEFAULT 1,
  recordatorio_citas_horas              INT UNSIGNED NOT NULL DEFAULT 24,
  recordatorio_citas_horas2             INT UNSIGNED NULL DEFAULT 2,
  recordatorio_vacunas_activo           TINYINT(1)   NOT NULL DEFAULT 1,
  recordatorio_vacunas_dias             INT UNSIGNED NOT NULL DEFAULT 7,
  recordatorio_vacunas_dias2            INT UNSIGNED NULL DEFAULT 1,
  recordatorio_desparasitaciones_activo TINYINT(1)   NOT NULL DEFAULT 1,
  campana_limite_dia                    INT UNSIGNED NOT NULL DEFAULT 30
                                        COMMENT 'Mensajes máximos por día para campañas',
  campana_delay_ms                      INT UNSIGNED NOT NULL DEFAULT 4000
                                        COMMENT 'Delay en ms entre mensajes de campaña',
  campana_hora_inicio                   TIME         NOT NULL DEFAULT '08:00:00'
                                        COMMENT 'Hora de inicio de envío de campañas',
  campana_hora_fin                      TIME         NOT NULL DEFAULT '20:00:00'
                                        COMMENT 'Hora de fin de envío de campañas',
  updated_at                            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wa_plantillas (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre     VARCHAR(100) NOT NULL,
  tipo       ENUM('recordatorio_cita','recordatorio_cita_vacuna','recordatorio_cita_desparasitacion',
                  'recordatorio_cita_estetica','recordatorio_vacuna','manual','campana','otro')
             NOT NULL DEFAULT 'manual',
  contenido  TEXT         NOT NULL,
  activo     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wa_mensajes_log (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  tipo           ENUM('recordatorio_cita','recordatorio_vacuna','manual','campana') NOT NULL,
  campana_id     BIGINT UNSIGNED NULL,
  propietario_id INT UNSIGNED    NULL,
  telefono       VARCHAR(20)     NOT NULL,
  mensaje        TEXT            NOT NULL,
  estado         ENUM('enviado','fallido','pendiente','entregado','leido') NOT NULL DEFAULT 'pendiente',
  error          TEXT            NULL,
  enviado_at     TIMESTAMP       NULL,
  created_at     TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  proveedor      ENUM('qr','meta') NOT NULL DEFAULT 'qr'
                 COMMENT 'Canal por el que salio el mensaje (v18)',
  wamid          VARCHAR(128)    NULL DEFAULT NULL
                 COMMENT 'Id del mensaje en Meta para actualizar entregado y leido (v18)',
  INDEX idx_tipo    (tipo),
  INDEX idx_campana (campana_id),
  INDEX idx_estado  (estado),
  INDEX idx_fecha   (created_at),
  INDEX idx_log_wamid (wamid)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wa_campanas (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre            VARCHAR(150)   NOT NULL,
  mensaje           TEXT           NOT NULL,
  imagen_url        VARCHAR(500)   NULL
                    COMMENT 'URL de imagen en Azure Blob Storage',
  imagen_blob_name  VARCHAR(200)   NULL
                    COMMENT 'Nombre del blob en Azure para gestión',
  segmento          ENUM('todos','por_especie','vacunas_vencidas','citas_semana','sin_citas_60d','personalizado')
                    NOT NULL DEFAULT 'todos',
  segmento_valor    TEXT   NULL,
  estado            ENUM('borrador','programada','enviando','pausada','completada','cancelada')
                    NOT NULL DEFAULT 'borrador',
  total             INT UNSIGNED   NOT NULL DEFAULT 0,
  enviados          INT UNSIGNED   NOT NULL DEFAULT 0,
  fallidos          INT UNSIGNED   NOT NULL DEFAULT 0,
  enviados_hoy      INT UNSIGNED   NOT NULL DEFAULT 0
                    COMMENT 'Enviados en el día actual (se resetea cada día)',
  fecha_ultimo_envio DATE          NULL
                    COMMENT 'Fecha del último envío — para control diario',
  ultimo_id         INT UNSIGNED   NOT NULL DEFAULT 0,
  programada_at     TIMESTAMP      NULL,
  iniciada_at       TIMESTAMP      NULL,
  pausada_at        TIMESTAMP      NULL,
  completada_at     TIMESTAMP      NULL,
  created_at        TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  proveedor         ENUM('qr','meta') NOT NULL DEFAULT 'qr'
                    COMMENT 'Canal de la campania (v18)',
  meta_plantilla_id INT UNSIGNED   NULL DEFAULT NULL
                    COMMENT 'Plantilla aprobada por Meta que usa la campania (v18)',
  meta_variables    TEXT           NULL
                    COMMENT 'Lista JSON: que va en cada variable de la plantilla (v18)',
  INDEX idx_estado (estado),
  INDEX idx_fecha  (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS wa_campana_contactos (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campana_id     BIGINT UNSIGNED NOT NULL,
  propietario_id INT UNSIGNED    NOT NULL,
  telefono       VARCHAR(20)     NOT NULL,
  nombre         VARCHAR(150)    NULL,
  estado         ENUM('pendiente','enviado','fallido') NOT NULL DEFAULT 'pendiente',
  error          TEXT            NULL,
  enviado_at     TIMESTAMP       NULL,
  INDEX idx_campana (campana_id),
  INDEX idx_estado  (estado),
  FOREIGN KEY (campana_id) REFERENCES wa_campanas(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ── WhatsApp Historias (Stories) ─────────────────────────────
-- v13: permite publicar y programar estados de WhatsApp con imagen o texto
CREATE TABLE IF NOT EXISTS wa_historias (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  titulo        VARCHAR(150)   NOT NULL
                COMMENT 'Título interno para identificar la historia',
  texto         TEXT           NULL
                COMMENT 'Texto / caption de la historia',
  imagen_url    VARCHAR(500)   NULL
                COMMENT 'URL de la imagen en Azure Blob Storage',
  imagen_blob   VARCHAR(200)   NULL
                COMMENT 'Nombre del blob en Azure para gestión y eliminación',
  tipo          ENUM('imagen','texto') NOT NULL DEFAULT 'imagen'
                COMMENT 'Tipo de historia: con imagen o solo texto con fondo',
  estado        ENUM('borrador','programada','publicada','fallida','cancelada')
                NOT NULL DEFAULT 'borrador',
  programada_at TIMESTAMP      NULL
                COMMENT 'Fecha/hora programada de publicación (NULL = publicar ahora)',
  publicada_at  TIMESTAMP      NULL
                COMMENT 'Fecha/hora real en que se publicó en WhatsApp',
  error_msg     TEXT           NULL
                COMMENT 'Mensaje de error si la publicación falló',
  creada_por_id INT UNSIGNED   NOT NULL,
  created_at    TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (creada_por_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
  INDEX idx_estado     (estado),
  INDEX idx_programada (programada_at),
  INDEX idx_creada_por (creada_por_id)
) ENGINE=InnoDB;

-- ── WhatsApp Meta — plantillas aprobadas (v18) ───────────────
-- Fuera de la ventana de 24 h Meta solo permite enviar plantillas aprobadas.
-- variables guarda en texto JSON a que dato corresponde cada {{n}}, ej. ["nombre","mascota","fecha"]
CREATE TABLE IF NOT EXISTS wa_meta_plantillas (
  id               INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  nombre_meta      VARCHAR(100)  NOT NULL COMMENT 'Nombre en Meta, minusculas y guion bajo',
  idioma           VARCHAR(10)   NOT NULL DEFAULT 'es',
  categoria        ENUM('UTILITY','MARKETING','AUTHENTICATION') NOT NULL DEFAULT 'UTILITY',
  uso              ENUM('recordatorio_cita','recordatorio_cita_vacuna','recordatorio_cita_desparasitacion',
                        'recordatorio_cita_estetica','recordatorio_vacuna','recordatorio_desparasitacion',
                        'manual','campana','otro') NOT NULL DEFAULT 'manual',
  encabezado_tipo  ENUM('ninguno','texto','imagen') NOT NULL DEFAULT 'ninguno',
  encabezado_texto VARCHAR(60)   NULL,
  cuerpo           TEXT          NOT NULL COMMENT 'Texto con variables {{1}} {{2}}',
  variables        TEXT          NULL     COMMENT 'Lista JSON del dato de cada variable',
  pie              VARCHAR(60)   NULL,
  botones          TEXT          NULL     COMMENT 'Lista JSON de botones',
  meta_template_id VARCHAR(40)   NULL,
  estado           ENUM('borrador','pendiente','aprobada','rechazada','pausada','deshabilitada')
                   NOT NULL DEFAULT 'borrador',
  motivo_rechazo   TEXT          NULL,
  es_estandar      TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = creada automaticamente por el sistema',
  activo           TINYINT(1)    NOT NULL DEFAULT 1,
  created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_meta_plantilla (nombre_meta, idioma),
  INDEX idx_mp_uso    (uso),
  INDEX idx_mp_estado (estado)
) ENGINE=InnoDB;

-- ── WhatsApp Meta — conversaciones de la bandeja (v18) ───────
-- Una fila por numero de cliente. ventana_expira marca hasta cuando
-- se puede responder con texto libre (24 h desde su ultimo mensaje).
CREATE TABLE IF NOT EXISTS wa_meta_conversaciones (
  id                INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
  telefono          VARCHAR(20)   NOT NULL COMMENT 'Numero en formato internacional sin +',
  propietario_id    INT UNSIGNED  NULL,
  nombre_contacto   VARCHAR(150)  NULL     COMMENT 'Nombre de perfil en WhatsApp',
  ultimo_mensaje_at DATETIME      NULL,
  ultimo_preview    VARCHAR(255)  NULL,
  ventana_expira    DATETIME      NULL,
  no_leidos         INT UNSIGNED  NOT NULL DEFAULT 0,
  estado            ENUM('abierta','archivada') NOT NULL DEFAULT 'abierta',
  created_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_conv_telefono (telefono),
  INDEX idx_conv_propietario (propietario_id),
  INDEX idx_conv_ultimo      (ultimo_mensaje_at),
  FOREIGN KEY (propietario_id) REFERENCES propietarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ── WhatsApp Meta — mensajes (v18) ───────────────────────────
-- origen: sistema = enviado desde VetNetcodip, celular = enviado desde la app
-- WhatsApp Business del celular (coexistencia), cliente = mensaje recibido.
CREATE TABLE IF NOT EXISTS wa_meta_mensajes (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversacion_id  INT UNSIGNED    NOT NULL,
  wamid            VARCHAR(128)    NULL COMMENT 'Id del mensaje en Meta',
  direccion        ENUM('entrante','saliente') NOT NULL,
  origen           ENUM('sistema','celular','cliente','historial') NOT NULL DEFAULT 'sistema',
  tipo             ENUM('texto','plantilla','imagen','documento','audio','video','sticker',
                        'ubicacion','contacto','reaccion','interactivo','otro') NOT NULL DEFAULT 'texto',
  contenido        TEXT            NULL,
  plantilla_id     INT UNSIGNED    NULL,
  media_id         VARCHAR(128)    NULL COMMENT 'Id del archivo en Meta',
  media_mime       VARCHAR(100)    NULL,
  media_blob       VARCHAR(500)    NULL COMMENT 'Copia del archivo en Azure',
  estado           ENUM('pendiente','enviado','entregado','leido','fallido','recibido')
                   NOT NULL DEFAULT 'pendiente',
  error_codigo     VARCHAR(20)     NULL,
  error_detalle    TEXT            NULL,
  categoria_cobro  VARCHAR(30)     NULL COMMENT 'Categoria que informa Meta para el cobro',
  contexto         ENUM('manual','recordatorio','campana','respuesta','otro') NOT NULL DEFAULT 'manual',
  campana_id       BIGINT UNSIGNED NULL,
  enviado_por_id   INT UNSIGNED    NULL COMMENT 'Usuario que lo envio desde el sistema',
  estado_at        DATETIME        NULL COMMENT 'Ultimo cambio de estado',
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_msg_wamid (wamid),
  INDEX idx_msg_conversacion (conversacion_id, created_at),
  INDEX idx_msg_estado       (estado),
  INDEX idx_msg_fecha        (created_at),
  INDEX idx_msg_campana      (campana_id),
  FOREIGN KEY (conversacion_id) REFERENCES wa_meta_conversaciones(id) ON DELETE CASCADE,
  FOREIGN KEY (plantilla_id)    REFERENCES wa_meta_plantillas(id)     ON DELETE SET NULL,
  FOREIGN KEY (enviado_por_id)  REFERENCES usuarios(id)               ON DELETE SET NULL
) ENGINE=InnoDB;

-- ── Turnos del personal ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS turnos (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  usuario_id  INT UNSIGNED NOT NULL,
  sede_id     INT UNSIGNED NULL DEFAULT NULL,
  fecha       DATE         NOT NULL,
  hora_inicio TIME         NOT NULL,
  hora_fin    TIME         NOT NULL,
  notas       VARCHAR(255) NULL,
  created_by  INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES usuarios(id) ON DELETE RESTRICT,
  UNIQUE KEY uk_usuario_fecha (usuario_id, fecha),
  INDEX idx_fecha (fecha),
  INDEX idx_sede  (sede_id)
) ENGINE=InnoDB;

-- ── Asistencias del personal ─────────────────────────────────
CREATE TABLE IF NOT EXISTS asistencias (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  turno_id     INT UNSIGNED NOT NULL,
  usuario_id   INT UNSIGNED NOT NULL,
  fecha        DATE         NOT NULL,
  hora_marcada TIME         NOT NULL,
  estado       ENUM('puntual','tarde','adelantado') NOT NULL DEFAULT 'puntual',
  minutos_diff SMALLINT     NOT NULL DEFAULT 0,
  ip           VARCHAR(45)  NULL,
  created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (turno_id)   REFERENCES turnos(id)   ON DELETE CASCADE,
  FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
  UNIQUE KEY uk_asistencia_usuario_fecha (usuario_id, fecha),
  INDEX idx_fecha (fecha)
) ENGINE=InnoDB;

-- ── Datos iniciales ──────────────────────────────────────────
INSERT INTO empresa_config (nombre) VALUES ('VetClinic');

INSERT INTO servicios_catalogo (nombre, categoria, precio) VALUES
  ('Consulta general',        'consulta',    60.00),
  ('Consulta de urgencia',    'consulta',   100.00),
  ('Vacuna séxtuple canina',  'vacunacion',  45.00),
  ('Vacuna antirrábica',      'vacunacion',  35.00),
  ('Vacuna triple felina',    'vacunacion',  40.00),
  ('Baño básico',             'estetica',    35.00),
  ('Baño completo + corte',   'estetica',    60.00),
  ('Desparasitación interna', 'otro',        30.00),
  ('Examen de sangre',        'laboratorio', 80.00),
  ('Hemograma completo',      'laboratorio',  0.00),
  ('Perfil bioquímico',       'laboratorio',  0.00),
  ('Perfil renal',            'laboratorio',  0.00),
  ('Perfil hepático',         'laboratorio',  0.00),
  ('Urianálisis',             'laboratorio',  0.00),
  ('Coproparasitológico',     'laboratorio',  0.00),
  ('Raspado de piel',         'laboratorio',  0.00),
  ('Citología',               'laboratorio',  0.00),
  ('Test rápido Distemper',   'laboratorio',  0.00),
  ('Test rápido Parvovirus',  'laboratorio',  0.00),
  ('Test rápido Ehrlichia',   'laboratorio',  0.00),
  ('Test rápido VIF/ViLeF',   'laboratorio',  0.00),
  ('Radiografía',             'imagenologia', 0.00),
  ('Ecografía abdominal',     'imagenologia', 0.00),
  ('Electrocardiograma',      'imagenologia', 0.00);

INSERT INTO wa_config (activo) VALUES (0);

INSERT INTO wa_plantillas (nombre, tipo, contenido) VALUES
  ('Recordatorio de cita médica', 'recordatorio_cita',
   '🐾 Hola [nombre], te recordamos que tienes una cita médica para *[mascota]* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Te esperamos! Para más info llámanos al [telefono].'),
  ('Recordatorio de cita — Vacunación', 'recordatorio_cita_vacuna',
   '💉 Hola [nombre], te recordamos que *[mascota]* tiene su cita de *vacunación* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Es importante no faltar! Llámanos al [telefono].'),
  ('Recordatorio de cita — Desparasitación', 'recordatorio_cita_desparasitacion',
   '🐛 Hola [nombre], te recordamos que *[mascota]* tiene su cita de *desparasitación* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Te esperamos! Llámanos al [telefono].'),
  ('Recordatorio de cita — Estética', 'recordatorio_cita_estetica',
   '✂️ Hola [nombre], te recordamos que *[mascota]* tiene su cita de *estética* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Te esperamos guapos! Llámanos al [telefono].'),
  ('Recordatorio de vacuna', 'recordatorio_vacuna',
   '💉 Hola [nombre], *[mascota]* tiene pendiente su vacuna *[vacuna]* próximamente. Te recomendamos agendar su cita cuanto antes. Contáctanos en *[clinica]*.'),
  ('Bienvenida', 'manual',
   '🐾 Hola [nombre], bienvenido/a a *[clinica]*. Estamos felices de cuidar a *[mascota]*. Ante cualquier consulta estamos a tu disposición.'),
  ('Campaña general', 'campana',
   '🐾 Hola [nombre], desde *[clinica]* queremos recordarte que estamos disponibles para cuidar a *[mascota]*. ¡Agenda tu cita hoy!');

-- Migración para tenants existentes: ampliar ENUM y agregar plantillas nuevas si no existen
-- Ejecutar manualmente en cada base de datos tenant existente:
-- ALTER TABLE wa_plantillas MODIFY tipo ENUM('recordatorio_cita','recordatorio_cita_vacuna','recordatorio_cita_desparasitacion','recordatorio_cita_estetica','recordatorio_vacuna','manual','campana','otro') NOT NULL DEFAULT 'manual';
-- INSERT IGNORE INTO wa_plantillas (nombre, tipo, contenido) VALUES
--   ('Recordatorio de cita — Vacunación','recordatorio_cita_vacuna','💉 Hola [nombre], te recordamos que *[mascota]* tiene su cita de *vacunación* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Es importante no faltar! Llámanos al [telefono].'),
--   ('Recordatorio de cita — Desparasitación','recordatorio_cita_desparasitacion','🐛 Hola [nombre], te recordamos que *[mascota]* tiene su cita de *desparasitación* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Te esperamos! Llámanos al [telefono].'),
--   ('Recordatorio de cita — Estética','recordatorio_cita_estetica','✂️ Hola [nombre], te recordamos que *[mascota]* tiene su cita de *estética* el *[fecha]* a las *[hora]* en *[clinica]*. ¡Te esperamos guapos! Llámanos al [telefono].');

-- ── Cliente generico para el Punto de Venta ─────────────────
INSERT INTO propietarios (tipo_documento, nombre, apellido, es_generico)
SELECT 'OTRO', 'Público', 'General', 1 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM propietarios WHERE es_generico = 1);

SELECT 'tenant_schema v20 ✅' AS resultado;