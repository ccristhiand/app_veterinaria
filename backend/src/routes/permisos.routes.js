'use strict';

/**
 * Panel SaaS — permisos por PLAN y excepciones por CLÍNICA (vet_master).
 *
 * El panel pone el TECHO de cada clínica: lo que incluye su plan, más o menos
 * las excepciones de esa clínica. Dentro de ese techo cada clínica arma sus
 * propios roles en "Roles y permisos" (roles.routes.js, base de la clínica).
 *
 *   GET  /admin/api/permisos/catalogo            módulos y acciones
 *   GET  /admin/api/permisos/planes              planes con sus permisos
 *   PUT  /admin/api/permisos/planes/:codigo      { permisos: [...] }
 *   POST /admin/api/permisos/planes/:codigo/restablecer   vuelve a la semilla
 *   GET  /admin/api/permisos/clinica/:tenantId   plan, excepciones, modo y resultado
 *   PUT  /admin/api/permisos/clinica/:tenantId   { extras: [{permiso,tipo,motivo}], modo }
 *   GET  /admin/api/permisos/auditoria           accesos que se habrían bloqueado
 */

const { Router }      = require('express');
const { masterQuery } = require('../config/masterDB');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { invalidateTenantCache } = require('../middlewares/tenant.middleware');
const cat = require('../config/permisos.catalogo');
const {
  planBase, extrasDeTenant, aplicarExtras, invalidarTenant, invalidarPlan,
} = require('../services/permisos.service');

const router = Router();

const MODOS = ['off', 'auditar', 'estricto'];
const sinMigracion = err => ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code);
const err409 = res => res.status(409).json({
  success: false, code: 'SIN_MIGRACION',
  message: 'Falta ejecutar la migración v24 de vet_master (sql/migraciones-master/v24-permisos-planes.sql).',
});

function leerLista(v) {
  if (v == null) return null;
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v); return Array.isArray(x) ? x : null; } catch { return null; }
}

/** "modulo.*" o "modulo.accion" del catálogo */
function permisoValido(p) {
  p = String(p || '').trim();
  if (p.endsWith('.*')) return !!cat.MODULOS[p.slice(0, -2)];
  return cat.TODOS.includes(p);
}

// ── Catálogo ──────────────────────────────────────────────────────
router.get('/catalogo', (req, res) => {
  res.json({ success: true, data: { modulos: cat.MODULOS, total: cat.TODOS.length } });
});

// ── Planes ────────────────────────────────────────────────────────
router.get('/planes', async (req, res, next) => {
  try {
    const planes = await masterQuery(
      `SELECT sp.id, sp.codigo, sp.nombre, sp.activo, sp.permisos,
              (SELECT COUNT(*) FROM saas_suscripciones ss WHERE ss.plan_id = sp.id) AS clinicas
         FROM saas_planes sp ORDER BY sp.orden, sp.id`);
    const data = planes.map(p => {
      const guardada = leerLista(p.permisos);
      const lista = guardada || cat.PLANES_SEMILLA[p.codigo] || [];
      return {
        id: p.id, codigo: p.codigo, nombre: p.nombre, activo: !!p.activo, clinicas: Number(p.clinicas) || 0,
        origen: guardada ? 'bd' : 'semilla',
        permisos: [...cat.expandir(lista)].sort(),
      };
    });
    res.json({ success: true, data });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

router.put('/planes/:codigo', auditMiddleware('permisos:plan_actualizado', 'permisos'), async (req, res, next) => {
  try {
    const { permisos } = req.body || {};
    if (!Array.isArray(permisos)) return res.status(422).json({ success: false, message: 'permisos[] requerido.' });
    const invalidos = permisos.filter(p => !permisoValido(p));
    if (invalidos.length) return res.status(422).json({ success: false, message: `Permisos desconocidos: ${invalidos.slice(0, 5).join(', ')}` });

    const [plan] = await masterQuery('SELECT id FROM saas_planes WHERE codigo = ?', [req.params.codigo]);
    if (!plan) return res.status(404).json({ success: false, message: 'Plan no encontrado.' });
    const lista = cat.compactar(cat.expandir(permisos));
    await masterQuery('UPDATE saas_planes SET permisos = ? WHERE id = ?', [JSON.stringify(lista), plan.id]);
    invalidarPlan();
    res.json({ success: true, message: 'Permisos del plan guardados.', data: { permisos: lista } });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

router.post('/planes/:codigo/restablecer', auditMiddleware('permisos:plan_restablecido', 'permisos'), async (req, res, next) => {
  try {
    const semilla = cat.PLANES_SEMILLA[req.params.codigo];
    if (!semilla) return res.status(404).json({ success: false, message: 'Este plan no tiene valores por defecto.' });
    await masterQuery('UPDATE saas_planes SET permisos = ? WHERE codigo = ?', [JSON.stringify(semilla), req.params.codigo]);
    invalidarPlan();
    res.json({ success: true, message: 'Plan restablecido a sus permisos por defecto.' });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

// ── Clínica: excepciones y modo ──────────────────────────────────
async function leerTenant(id) {
  const [t] = await masterQuery(
    `SELECT t.id, t.slug, t.subdominio, t.plan, tc.nombre_clinica, tc.permisos_modo
       FROM tenants t LEFT JOIN tenant_config tc ON tc.tenant_id = t.id
      WHERE t.id = ?`, [id]);
  return t;
}

router.get('/clinica/:tenantId', async (req, res, next) => {
  try {
    const t = await leerTenant(req.params.tenantId);
    if (!t) return res.status(404).json({ success: false, message: 'Clínica no encontrada.' });
    const base   = await planBase(t.id, t);
    const extras = await extrasDeTenant(t.id);
    res.json({ success: true, data: {
      clinica: { id: t.id, slug: t.slug, nombre: t.nombre_clinica || t.slug },
      plan: { codigo: base.codigo, nombre: base.nombre, origen: base.origen, permisos: [...cat.expandir(base.lista)].sort() },
      extras,
      efectivos: [...aplicarExtras(base.lista, extras)].sort(),
      modo: t.permisos_modo || null,
      modo_global: MODOS.includes(process.env.PERMISOS_MODO) ? process.env.PERMISOS_MODO : 'auditar',
    } });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

router.put('/clinica/:tenantId', auditMiddleware('permisos:clinica_actualizado', 'permisos'), async (req, res, next) => {
  try {
    const t = await leerTenant(req.params.tenantId);
    if (!t) return res.status(404).json({ success: false, message: 'Clínica no encontrada.' });
    const { extras, modo } = req.body || {};

    if (modo !== undefined && modo !== null && !MODOS.includes(modo))
      return res.status(422).json({ success: false, message: 'Modo inválido (off, auditar o estricto).' });

    if (extras !== undefined) {
      if (!Array.isArray(extras)) return res.status(422).json({ success: false, message: 'extras debe ser una lista.' });
      const vistos = new Set();
      for (const e of extras) {
        if (!permisoValido(e?.permiso) || !['agregar', 'quitar'].includes(e?.tipo))
          return res.status(422).json({ success: false, message: `Excepción inválida: ${e?.permiso || '—'}` });
        if (vistos.has(e.permiso))
          return res.status(422).json({ success: false, message: `Permiso repetido: ${e.permiso}` });
        vistos.add(e.permiso);
      }
      await masterQuery('DELETE FROM tenant_permisos_extra WHERE tenant_id = ?', [t.id]);
      for (const e of extras) {
        await masterQuery(
          'INSERT INTO tenant_permisos_extra (tenant_id, permiso, tipo, motivo) VALUES (?,?,?,?)',
          [t.id, e.permiso.trim(), e.tipo, e.motivo ? String(e.motivo).slice(0, 200) : null]);
      }
    }

    if (modo !== undefined) {
      await masterQuery('UPDATE tenant_config SET permisos_modo = ? WHERE tenant_id = ?', [modo || null, t.id]);
      invalidateTenantCache(t.subdominio);   // el modo viaja en req.tenant
    }

    invalidarTenant(t.id);
    res.json({ success: true, message: 'Permisos de la clínica guardados.' });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

// ── Auditoría ─────────────────────────────────────────────────────
// GET /admin/api/permisos/auditoria?tenant_id=&motivo=plan|rol&dias=7
// Accesos que el control de permisos (v24) habría bloqueado o bloqueó.
// Revisar antes de pasar una clínica a modo 'estricto'.
router.get('/auditoria', async (req, res, next) => {
  try {
    const dias = Math.min(Math.max(parseInt(req.query.dias, 10) || 7, 1), 90);
    let sql = `SELECT pa.tenant_id, t.slug, pa.rol, pa.motivo, pa.permiso, pa.metodo, pa.ruta,
                      pa.bloqueado, pa.veces, pa.primera_vez, pa.ultima_vez, pa.ultimo_usuario_id
                 FROM permisos_auditoria pa JOIN tenants t ON t.id = pa.tenant_id
                WHERE pa.ultima_vez >= NOW() - INTERVAL ? DAY`;
    const params = [dias];
    if (req.query.tenant_id) { sql += ' AND pa.tenant_id = ?'; params.push(req.query.tenant_id); }
    if (['plan', 'rol'].includes(req.query.motivo)) { sql += ' AND pa.motivo = ?'; params.push(req.query.motivo); }
    sql += ' ORDER BY pa.veces DESC, pa.ultima_vez DESC LIMIT 500';
    return res.json({ success: true, data: await masterQuery(sql, params) });
  } catch (err) {
    if (sinMigracion(err)) return err409(res);
    next(err);
  }
});

module.exports = { router };
