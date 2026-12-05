'use strict';

/**
 * Permisos reales de un usuario = permisos de su ROL ∩ permisos del PLAN de la clínica.
 *
 *   req.acceso = {
 *     rol:   { id, codigo, nombre, es_admin, atiende_citas },
 *     plan:  { codigo, nombre },
 *     modo:  'off' | 'auditar' | 'estricto',
 *     permisos:      Set  ← lo que el usuario puede hacer (rol ∩ plan)
 *     rol_permisos:  Set  ← lo que da su rol, sin recortar por el plan
 *     plan_permisos: Set  ← techo del plan (con las excepciones de la clínica)
 *     origen: 'tabla' | 'semilla'  ← 'semilla' = clínica aún sin migración v24
 *   }
 *
 * Todo se guarda en caché en memoria 60 s. Al editar un rol o un plan se llama a
 * invalidarTenant() / invalidarPlan() para que el cambio se vea al instante.
 */

const cat             = require('../config/permisos.catalogo');
const { masterQuery } = require('../config/masterDB');

const TTL       = 60 * 1000;
const MODOS     = ['off', 'auditar', 'estricto'];
const cachePlan = new Map();   // tenantId → { expira, data }
const cacheRol  = new Map();   // `${tenantId}:${userId}` → { expira, data }

const tablaNoExiste = err => ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code);

/** id real de la clínica: req.tenant mezcla tenants y tenant_config (tc.id pisa a t.id). */
function tenantIdDe(req) {
  return req.tenant?.tenant_id ?? req.tenant?.id ?? null;
}

function modoDe(req) {
  const m = req.tenant?.permisos_modo || process.env.PERMISOS_MODO || 'auditar';
  return MODOS.includes(m) ? m : 'auditar';
}

function leerJSON(v) {
  if (v == null) return null;
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v); return Array.isArray(x) ? x : null; } catch { return null; }
}

// ── Plan ──────────────────────────────────────────────────────────
/** Plan de la clínica SIN sus excepciones: { codigo, nombre, lista, origen: 'bd'|'semilla' } */
async function planBase(tenantId, tenantRow) {
  let codigo = null, nombre = null, lista = null;
  try {
    const [row] = await masterQuery(
      `SELECT sp.codigo, sp.nombre, sp.permisos
         FROM saas_suscripciones ss JOIN saas_planes sp ON sp.id = ss.plan_id
        WHERE ss.tenant_id = ? LIMIT 1`, [tenantId]);
    if (row) { codigo = row.codigo; nombre = row.nombre; lista = leerJSON(row.permisos); }
  } catch (err) {
    if (!tablaNoExiste(err)) throw err;      // master sin migración v24: se usa la semilla
  }

  // Sin suscripción: respaldo en tenants.plan (el que usaba el menú)
  if (!codigo) codigo = cat.PLAN_LEGADO[tenantRow?.plan] || tenantRow?.plan || 'clinica_pro';
  const origen = lista ? 'bd' : 'semilla';
  if (!lista)  lista  = cat.PLANES_SEMILLA[codigo] || cat.PLANES_SEMILLA.clinica_pro;
  return { codigo, nombre: nombre || codigo, lista, origen };
}

/** Excepciones de la clínica: [{ permiso, tipo, motivo }] ([] si la tabla aún no existe) */
async function extrasDeTenant(tenantId) {
  try {
    return await masterQuery(
      'SELECT permiso, tipo, motivo FROM tenant_permisos_extra WHERE tenant_id = ? ORDER BY permiso', [tenantId]);
  } catch (err) {
    if (tablaNoExiste(err)) return [];
    throw err;
  }
}

/** Aplica las excepciones sobre la lista del plan → Set de permisos */
function aplicarExtras(lista, extras) {
  const permisos = cat.expandir(lista);
  for (const e of extras) {
    for (const p of cat.expandir([e.permiso])) e.tipo === 'quitar' ? permisos.delete(p) : permisos.add(p);
  }
  return permisos;
}

async function planDeTenant(tenantId, tenantRow) {
  const hit = cachePlan.get(tenantId);
  if (hit && hit.expira > Date.now()) return hit.data;

  const base = await planBase(tenantId, tenantRow);
  const { codigo, nombre } = base;
  const permisos = aplicarExtras(base.lista, await extrasDeTenant(tenantId));

  const data = { codigo, nombre, permisos };
  cachePlan.set(tenantId, { expira: Date.now() + TTL, data });
  return data;
}

// ── Rol ───────────────────────────────────────────────────────────
function rolSemilla(codigo) {
  const r = cat.ROLES_SISTEMA[codigo] || cat.ROLES_SISTEMA.recepcionista;
  return {
    rol: { id: null, codigo, nombre: r.nombre, es_admin: !!r.es_admin, atiende_citas: !!r.atiende_citas },
    permisos: cat.expandir(r.permisos),
    origen: 'semilla',
  };
}

async function rolDeUsuario(req, tenantId) {
  const key = `${tenantId}:${req.user.id}`;
  const hit = cacheRol.get(key);
  if (hit && hit.expira > Date.now()) return hit.data;

  let data;
  try {
    const [r] = await req.db.query(
      `SELECT r.id, r.codigo, r.nombre, r.es_admin, r.atiende_citas
         FROM usuarios u
         JOIN roles r ON r.id = COALESCE(u.rol_id, (SELECT id FROM roles WHERE codigo = u.rol))
        WHERE u.id = ? AND r.activo = 1`, [req.user.id]);
    if (!r) {
      data = rolSemilla(req.user.rol);   // rol desactivado o inexistente: lo de su rol base
    } else {
      const filas = r.es_admin ? [] : await req.db.query(
        'SELECT permiso FROM rol_permisos WHERE rol_id = ?', [r.id]);
      data = {
        rol: { id: r.id, codigo: r.codigo, nombre: r.nombre, es_admin: !!r.es_admin, atiende_citas: !!r.atiende_citas },
        permisos: r.es_admin ? new Set(cat.TODOS) : cat.expandir(filas.map(f => f.permiso)),
        origen: 'tabla',
      };
    }
  } catch (err) {
    if (!tablaNoExiste(err)) throw err;
    data = rolSemilla(req.user.rol);     // clínica sin migración v24
  }

  cacheRol.set(key, { expira: Date.now() + TTL, data });
  return data;
}

// ── Acceso completo ───────────────────────────────────────────────
async function accesoDe(req) {
  const tenantId = tenantIdDe(req);
  const [plan, rol] = await Promise.all([
    planDeTenant(tenantId, req.tenant),
    rolDeUsuario(req, tenantId),
  ]);
  const permisos = new Set([...rol.permisos].filter(p => plan.permisos.has(p)));
  return {
    rol: rol.rol,
    plan: { codigo: plan.codigo, nombre: plan.nombre },
    modo: modoDe(req),
    permisos,
    rol_permisos: rol.permisos,
    plan_permisos: plan.permisos,
    origen: rol.origen,
  };
}

/** Permisos del rol sin recorte del plan. Si req.acceso no se pudo calcular, la semilla de su rol fijo. */
function permisosDeRol(req) {
  if (req.acceso?.rol_permisos) return req.acceso.rol_permisos;
  return rolSemilla(req.user?.rol).permisos;
}

/**
 * ¿El usuario puede? Mismo criterio que requirePermiso, sin responder ni anotar:
 * el ROL se exige siempre; el PLAN solo en modo estricto.
 * Para reglas dentro de una ruta (alcance de datos: ver_todas, informe clínico…).
 */
function puede(req, permiso) {
  if (!permisosDeRol(req).has(permiso)) return false;
  const a = req.acceso;
  return !a || a.modo !== 'estricto' || a.plan_permisos.has(permiso);
}

const tieneModulo = (set, modulo) => [...set].some(p => p.startsWith(`${modulo}.`));

/**
 * ¿Tiene el rol Groomer DEL SISTEMA? Los roles propios nunca lo son: valen solo por sus permisos.
 * Sin roles configurables (clínica sin v24 o rol desactivado), por usuarios.rol.
 */
function esGroomerSistema(req) {
  const r = req.acceso?.rol;
  return r && r.id ? r.codigo === 'groomer' : req.user?.rol === 'groomer';
}

function invalidarTenant(tenantId) {
  cachePlan.delete(tenantId);
  for (const k of cacheRol.keys()) if (k.startsWith(`${tenantId}:`)) cacheRol.delete(k);
}
function invalidarPlan() { cachePlan.clear(); }

module.exports = {
  accesoDe, puede, permisosDeRol, tieneModulo, esGroomerSistema, tenantIdDe, invalidarTenant, invalidarPlan,
  planBase, extrasDeTenant, aplicarExtras,
};
