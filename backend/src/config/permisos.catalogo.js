'use strict';

/**
 * Catálogo único de permisos del sistema.
 *
 * Un permiso es "modulo.accion" (ej. "facturacion.anular").
 * · El PLAN de la clínica pone el techo (saas_planes.permisos, en vet_master).
 * · El ROL del usuario elige dentro de ese techo (rol_permisos, en la base de la clínica).
 * · Permiso real del usuario = permisos del rol ∩ permisos del plan.
 *
 * Este archivo es la única fuente: el backend valida con él y el frontend lo pide
 * para dibujar la matriz de permisos. Las semillas SQL (roles del sistema y planes)
 * se generan con: node scripts/sql-permisos.js
 */

// ── Módulos y acciones ────────────────────────────────────────────
// grupo: para agrupar en la pantalla · acciones: { codigo: etiqueta }
const MODULOS = {
  dashboard      : { nombre: 'Dashboard',            grupo: 'General',    acciones: { ver: 'Ver' } },
  citas          : { nombre: 'Citas y calendario',   grupo: 'Clínica',    acciones: { ver: 'Ver', crear: 'Crear', editar: 'Editar', cancelar: 'Cambiar estado / cancelar', eliminar: 'Eliminar', ver_todas: 'Ver citas de todos los profesionales' } },
  propietarios   : { nombre: 'Propietarios',         grupo: 'Clientes',   acciones: { ver: 'Ver', crear: 'Crear', editar: 'Editar', eliminar: 'Eliminar', exportar: 'Exportar' } },
  mascotas       : { nombre: 'Mascotas',             grupo: 'Clientes',   acciones: { ver: 'Ver', crear: 'Crear', editar: 'Editar', eliminar: 'Eliminar' } },
  historia       : { nombre: 'Historia clínica',     grupo: 'Clínica',    acciones: { ver: 'Ver', crear: 'Crear atenciones', editar: 'Editar', eliminar: 'Eliminar', editar_ajenas: 'Editar atenciones de otros profesionales' } },
  examenes       : { nombre: 'Exámenes',             grupo: 'Clínica',    acciones: { ver: 'Ver', crear: 'Registrar', eliminar: 'Eliminar' } },
  preventivo     : { nombre: 'Vacunas y desparasitaciones', grupo: 'Clínica', acciones: { ver: 'Ver', crear: 'Registrar', editar: 'Editar', eliminar: 'Eliminar' } },
  estetica       : { nombre: 'Estética',             grupo: 'Clínica',    acciones: { ver: 'Ver', crear: 'Registrar', editar: 'Editar', eliminar: 'Eliminar' } },
  consentimientos: { nombre: 'Consentimientos',      grupo: 'Clínica',    acciones: { ver: 'Ver', crear: 'Generar', firmar: 'Firmar', plantillas: 'Gestionar plantillas' } },
  carnet         : { nombre: 'Carnet digital',       grupo: 'Clínica',    acciones: { ver: 'Ver', gestionar: 'Activar / regenerar' } },
  inventario     : { nombre: 'Inventario',           grupo: 'Inventario', acciones: { ver: 'Ver', crear: 'Crear productos', editar: 'Editar productos', ingresar: 'Ingresar mercadería (sumar stock)', ajustar_stock: 'Ajustar / corregir stock', importar: 'Importar desde Excel', exportar: 'Descargar Excel', trasladar: 'Enviar traslados a otra sede', recibir_traslado: 'Recibir traslados de otra sede', eliminar: 'Eliminar' } },
  compras        : { nombre: 'Compras',              grupo: 'Inventario', acciones: { ver: 'Ver', crear: 'Registrar compras', pagar: 'Registrar pagos a proveedores' } },
  servicios      : { nombre: 'Servicios',            grupo: 'Comercial',  acciones: { ver: 'Ver', crear: 'Crear', editar: 'Editar / activar', eliminar: 'Eliminar' } },
  facturacion    : { nombre: 'Facturación',          grupo: 'Comercial',  acciones: { ver: 'Ver', crear: 'Emitir comprobantes', anular: 'Anular', emitir_fe: 'Enviar a SUNAT', anular_fe: 'Anular en SUNAT', configurar_fe: 'Configurar facturación electrónica' } },
  proformas      : { nombre: 'Proformas',            grupo: 'Comercial',  acciones: { ver: 'Ver', crear: 'Crear / editar', ver_todas: 'Ver y editar proformas de otros' } },
  punto_venta    : { nombre: 'Punto de venta',       grupo: 'Comercial',  acciones: { usar: 'Usar' } },
  caja           : { nombre: 'Cierre de caja',       grupo: 'Comercial',  acciones: { ver: 'Ver', crear_borrador: 'Preparar cierre', cerrar: 'Cerrar caja' } },
  gastos         : { nombre: 'Gastos',               grupo: 'Comercial',  acciones: { ver: 'Ver', crear: 'Registrar', editar: 'Editar', anular: 'Anular', categorias: 'Gestionar categorías' } },
  reportes       : { nombre: 'Reportes',             grupo: 'Gestión',    acciones: { ver: 'Ver', exportar: 'Exportar' } },
  asistencia     : { nombre: 'Asistencia',           grupo: 'Gestión',    acciones: { marcar: 'Marcar su asistencia', turnos: 'Gestionar turnos', reporte: 'Ver reporte' } },
  usuarios       : { nombre: 'Usuarios',             grupo: 'Gestión',    acciones: { ver: 'Ver', crear: 'Crear', editar: 'Editar', toggle: 'Activar / desactivar' } },
  roles          : { nombre: 'Roles y permisos',     grupo: 'Gestión',    acciones: { gestionar: 'Gestionar' } },
  sedes          : { nombre: 'Sedes',                grupo: 'Gestión',    acciones: { gestionar: 'Gestionar sedes', ver_todas: 'Trabajar en todas las sedes' } },
  configuracion  : { nombre: 'Configuración',        grupo: 'Gestión',    acciones: { ver: 'Ver', editar: 'Editar' } },
  whatsapp       : { nombre: 'WhatsApp',             grupo: 'Comunicación', acciones: { ver: 'Ver', enviar: 'Enviar mensajes', configurar: 'Conectar / configurar', campanas: 'Campañas e historias' } },
  whatsapp_meta  : { nombre: 'WhatsApp Meta',        grupo: 'Comunicación', acciones: { usar: 'Usar' } },
};

/** Todos los códigos "modulo.accion" del catálogo. */
const TODOS = Object.entries(MODULOS)
  .flatMap(([m, def]) => Object.keys(def.acciones).map(a => `${m}.${a}`));
const TODOS_SET = new Set(TODOS);

/** Expande "modulo.*" y descarta códigos que no están en el catálogo. */
function expandir(lista) {
  const out = new Set();
  for (const raw of lista || []) {
    const p = String(raw || '').trim();
    if (p.endsWith('.*')) {
      const m = p.slice(0, -2);
      if (MODULOS[m]) Object.keys(MODULOS[m].acciones).forEach(a => out.add(`${m}.${a}`));
    } else if (TODOS_SET.has(p)) {
      out.add(p);
    }
  }
  return out;
}

const moduloDe = permiso => String(permiso).split('.')[0];

// ── Planes (semilla de saas_planes.permisos) ─────────────────────
// Reproduce MODULOS_POR_PLAN de frontend/js/layout.js, más los módulos de apoyo
// que hoy no tienen opción propia en el menú (exámenes, vacunas, estética, carnet)
// y la gestión básica (usuarios, roles, sedes, configuración) en todos los planes.
const BASE_PLAN = [
  'dashboard.*', 'citas.*', 'propietarios.*', 'mascotas.*', 'historia.*', 'examenes.*',
  'preventivo.*', 'estetica.*', 'carnet.*', 'servicios.*', 'asistencia.*',
  'usuarios.*', 'roles.*', 'sedes.*', 'configuracion.*', 'whatsapp.*', 'whatsapp_meta.*',
];
const PLANES_SEMILLA = {
  basico     : [...BASE_PLAN],
  profesional: [...BASE_PLAN, 'inventario.*', 'compras.*', 'reportes.*'],
  clinica_pro: Object.keys(MODULOS).map(m => `${m}.*`),
};
// Códigos viejos de tenants.plan → códigos de saas_planes
const PLAN_LEGADO = { basic: 'basico', pro: 'profesional', enterprise: 'clinica_pro' };

// ── Roles del sistema (semilla de roles / rol_permisos) ──────────
// Reproducen lo que cada rol puede hacer HOY: lo que muestra el menú
// (layout.js) recortado por las restricciones del backend (authorize / ACCESO_GROOMER).
const VET = [
  'dashboard.ver',
  'citas.ver', 'citas.crear', 'citas.editar', 'citas.cancelar', 'citas.eliminar', 'citas.ver_todas',
  'propietarios.ver', 'propietarios.crear', 'propietarios.editar',
  'mascotas.ver', 'mascotas.crear', 'mascotas.editar',
  'historia.ver', 'historia.crear', 'historia.editar', 'historia.eliminar', 'historia.editar_ajenas',
  'examenes.*', 'preventivo.*', 'estetica.*',
  'consentimientos.ver', 'consentimientos.crear',
  'carnet.ver',
  'inventario.ver', 'inventario.crear', 'inventario.editar', 'inventario.ingresar', 'inventario.ajustar_stock', 'inventario.importar', 'inventario.exportar', 'inventario.trasladar', 'inventario.recibir_traslado',
  'compras.ver', 'compras.crear',
  'asistencia.marcar',
];
const RECEP = [
  'dashboard.ver',
  'citas.*',
  'propietarios.ver', 'propietarios.crear', 'propietarios.editar',
  'mascotas.ver', 'mascotas.crear', 'mascotas.editar',
  'historia.ver', 'examenes.ver', 'preventivo.ver',
  'estetica.ver', 'estetica.crear', 'estetica.editar',
  'carnet.ver',
  'inventario.ver', 'inventario.crear', 'inventario.editar', 'inventario.ingresar', 'inventario.ajustar_stock', 'inventario.importar', 'inventario.exportar', 'inventario.trasladar', 'inventario.recibir_traslado',
  'compras.*',
  'servicios.ver',
  'facturacion.ver', 'facturacion.crear', 'facturacion.emitir_fe',
  'proformas.ver', 'proformas.crear',
  'punto_venta.usar',
  'caja.ver', 'caja.crear_borrador',
  'gastos.ver', 'gastos.crear', 'gastos.editar', 'gastos.anular',
  'whatsapp.enviar',      // enviar comprobantes/proformas por WhatsApp (sin ver el módulo)
  'asistencia.marcar',
];
const ROLES_SISTEMA = {
  admin: {
    nombre: 'Administrador', es_admin: 1, atiende_citas: 0,
    descripcion: 'Acceso total a todo lo que incluye el plan.',
    permisos: TODOS,
  },
  veterinario: {
    nombre: 'Veterinario', es_admin: 0, atiende_citas: 1,
    descripcion: 'Atención médica: citas propias, historia clínica, exámenes y vacunas.',
    permisos: VET,
  },
  recepcionista: {
    nombre: 'Recepcionista', es_admin: 0, atiende_citas: 0,
    descripcion: 'Agenda, clientes, ventas, caja y gastos.',
    permisos: RECEP,
  },
  veterinario_recepcionista: {
    nombre: 'Veterinario + Recepción', es_admin: 0, atiende_citas: 1,
    descripcion: 'Atención médica más ventas, caja y gastos.',
    permisos: [...VET, ...RECEP.filter(p => p !== 'citas.*'), 'citas.ver', 'citas.crear', 'citas.editar', 'citas.cancelar', 'citas.eliminar', 'citas.ver_todas'],
  },
  groomer: {
    nombre: 'Groomer', es_admin: 0, atiende_citas: 1,
    descripcion: 'Estética: sus citas de baño y corte, clientes y mascotas.',
    permisos: [
      'citas.ver', 'citas.crear', 'citas.editar', 'citas.cancelar', 'citas.ver_todas',
      'propietarios.ver', 'propietarios.crear', 'propietarios.editar',
      'mascotas.ver', 'mascotas.crear', 'mascotas.editar',
      'estetica.ver', 'estetica.crear', 'estetica.editar',
      'preventivo.ver', 'carnet.ver', 'asistencia.marcar',
    ],
  },
};

// ── Rutas de la API → módulo ──────────────────────────────────────
// Usado por el control a nivel de módulo (plan y rol). null = ruta base,
// siempre permitida a cualquier usuario autenticado.
const RUTA_MODULO = {
  roles: 'roles',
  auth: null, tenant: null, branding: null, notificaciones: null, integracion: null, empresa: null,
  permisos: null,
  citas: 'citas', propietarios: 'propietarios', mascotas: 'mascotas', historia: 'historia',
  examenes: 'examenes', vacunas: 'preventivo', desparasitaciones: 'preventivo', estetica: 'estetica',
  consentimientos: 'consentimientos', carnet: 'carnet',
  inventario: 'inventario', compras: 'compras', traslados: 'inventario', servicios: 'servicios',
  facturas: 'facturacion', fe: 'facturacion', proformas: 'proformas', 'punto-venta': 'punto_venta',
  caja: 'caja', gastos: 'gastos', reportes: 'reportes', asistencia: 'asistencia',
  usuarios: 'usuarios', sedes: 'sedes', wa: 'whatsapp', 'wa-campanas': 'whatsapp', 'wa-meta': 'whatsapp_meta',
};
// (Servicios: el catálogo se lee con GET libre; el permiso servicios.ver es para la pantalla.)
// Consultas (GET) que todas las pantallas necesitan aunque el usuario no tenga el módulo:
// selector de sedes, lista de profesionales, catálogo de servicios, configuración de empresa.
const GET_LIBRE = new Set(['sedes', 'usuarios', 'servicios', 'asistencia', 'roles']);   // roles: la lista también la usa el formulario de usuarios

/** Lista corta para guardar: "modulo.*" si tiene todas las acciones del módulo. */
function compactar(permisos) {
  const set = permisos instanceof Set ? permisos : expandir(permisos);
  const out = [];
  for (const [m, def] of Object.entries(MODULOS)) {
    const acciones = Object.keys(def.acciones);
    const tiene = acciones.filter(a => set.has(`${m}.${a}`));
    if (tiene.length && tiene.length === acciones.length) out.push(`${m}.*`);
    else tiene.forEach(a => out.push(`${m}.${a}`));
  }
  return out;
}

module.exports = {
  MODULOS, TODOS, expandir, compactar, moduloDe,
  PLANES_SEMILLA, PLAN_LEGADO, ROLES_SISTEMA, RUTA_MODULO, GET_LIBRE,
};
