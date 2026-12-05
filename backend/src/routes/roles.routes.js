'use strict';

/**
 * Roles de la clínica (v24) — solo el administrador.
 *
 *   GET    /api/v1/roles        → roles con sus permisos y usuarios, catálogo y techo del plan
 *   POST   /api/v1/roles        → crear rol propio
 *   PUT    /api/v1/roles/:id    → editar (el rol Administrador no se edita)
 *   DELETE /api/v1/roles/:id    → eliminar rol propio sin usuarios
 *
 * Permisos de un rol: solo se guardan códigos del catálogo. Los permisos que el plan
 * no incluye no se pueden activar, pero si el rol ya los tenía (la clínica bajó de
 * plan) se conservan: vuelven a valer cuando la clínica sube de plan.
 *
 * rol_base: se deduce de los permisos (ya no se elige). Solo es el respaldo de usuarios.rol;
 * lo que el rol puede hacer lo decide únicamente su matriz de permisos.
 */

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const cat = require('../config/permisos.catalogo');
const { invalidarTenant, tenantIdDe } = require('../services/permisos.service');

const router = Router();
router.use(authenticate);
const GESTIONAR = requirePermiso('roles.gestionar');

/**
 * usuarios.rol de los usuarios de un rol propio. Ya NO limita nada (manda la matriz de permisos);
 * solo es el respaldo si algún día faltan los roles configurables. Nunca 'groomer'.
 */
function rolBaseDe(permisos) {
  const s = new Set(permisos);
  const clinico = s.has('historia.crear') || s.has('historia.editar');
  const ventas  = ['facturacion.crear', 'punto_venta.usar', 'caja.ver'].some(p => s.has(p));
  return clinico ? (ventas ? 'veterinario_recepcionista' : 'veterinario') : 'recepcionista';
}
const err422 = (res, message) => res.status(422).json({ success: false, message });
const SOLO_ADMIN = { success: false, code: 'SIN_PERMISO', message: 'Solo un administrador puede crear o modificar roles con acceso completo.' };
const esAdminReq = req => !!req.acceso?.rol?.es_admin;

/** Usuarios (activos o todos) con este rol, también los que aún no tienen rol_id */
async function usuariosDelRol(db, rolId, soloActivos) {
  const [{ n }] = await db.query(
    `SELECT COUNT(*) AS n FROM usuarios u
      WHERE COALESCE(u.rol_id, (SELECT r2.id FROM roles r2 WHERE r2.codigo = u.rol)) = ?${soloActivos ? ' AND u.activo = 1' : ''}`,
    [rolId]);
  return Number(n) || 0;
}
const txt = (v, max) => String(v ?? '').trim().slice(0, max);

async function permisosDeRol(db, rolId) {
  const filas = await db.query('SELECT permiso FROM rol_permisos WHERE rol_id = ?', [rolId]);
  return filas.map(f => f.permiso);
}

/** Lo que se guarda: lo pedido dentro del plan + lo que ya tenía fuera del plan. */
function permisosAGuardar(pedidos, anteriores, planSet) {
  const nuevos = [...cat.expandir(pedidos)].filter(p => planSet.has(p));
  const fueraDelPlan = [...cat.expandir(anteriores)].filter(p => !planSet.has(p));
  return [...new Set([...nuevos, ...fueraDelPlan])].sort();
}

/**
 * Lo máximo que puede otorgar quien edita: el plan; si no es administrador,
 * además solo lo que su propio rol tiene (no puede darse ni dar más de lo que tiene).
 */
function techo(req) {
  const plan = req.acceso.plan_permisos;
  if (req.acceso.rol?.es_admin) return plan;
  return new Set([...plan].filter(p => req.acceso.rol_permisos?.has(p)));
}

async function guardarPermisos(conn, rolId, permisos) {
  await conn.execute('DELETE FROM rol_permisos WHERE rol_id = ?', [rolId]);
  for (const p of permisos) {
    await conn.execute('INSERT INTO rol_permisos (rol_id, permiso) VALUES (?, ?)', [rolId, p]);
  }
}

// ── GET /api/v1/roles ─────────────────────────────────────────────
// La lista también la necesita quien crea o edita usuarios (selector de rol)
router.get('/', requirePermiso('roles.gestionar', 'usuarios.crear', 'usuarios.editar'), async (req, res, next) => {
  try {
    const roles = await req.db.query(
      `SELECT r.id, r.codigo, r.nombre, r.descripcion, r.es_sistema, r.es_admin, r.atiende_citas,
              r.rol_base, r.activo,
              (SELECT COUNT(*) FROM usuarios u
                WHERE COALESCE(u.rol_id, (SELECT id FROM roles r2 WHERE r2.codigo = u.rol)) = r.id) AS usuarios,
              (SELECT COUNT(*) FROM usuarios u
                WHERE u.activo = 1
                  AND COALESCE(u.rol_id, (SELECT id FROM roles r2 WHERE r2.codigo = u.rol)) = r.id) AS usuarios_activos
         FROM roles r
        ORDER BY r.es_sistema DESC, r.es_admin DESC, r.nombre`);
    const perms = await req.db.query('SELECT rol_id, permiso FROM rol_permisos');
    for (const r of roles) {
      r.permisos = r.es_admin ? [...cat.TODOS] : perms.filter(p => p.rol_id === r.id).map(p => p.permiso).sort();
    }
    return res.json({
      success: true,
      data: {
        roles,
        catalogo: cat.MODULOS,
        plan: { ...req.acceso.plan, permisos: [...req.acceso.plan_permisos].sort() },
      },
    });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') {
      return res.status(409).json({ success: false, code: 'SIN_MIGRACION',
        message: 'Esta clínica aún no tiene roles configurables (falta la migración v24).' });
    }
    next(err);
  }
});

// ── POST /api/v1/roles ────────────────────────────────────────────
router.post('/', GESTIONAR, auditMiddleware('roles:creado', 'roles'), async (req, res, next) => {
  try {
    const nombre = txt(req.body.nombre, 60);
    const descripcion = txt(req.body.descripcion, 255) || null;
    const completo = !!req.body.acceso_completo;   // igual al Administrador
    if (!nombre) return err422(res, 'El nombre del rol es obligatorio.');
    if (completo && !esAdminReq(req)) return res.status(403).json(SOLO_ADMIN);

    const [existe] = await req.db.query('SELECT id FROM roles WHERE nombre = ?', [nombre]);
    if (existe) return err422(res, 'Ya existe un rol con ese nombre.');

    const permisos = completo ? [] : permisosAGuardar(req.body.permisos, [], techo(req));
    const rolBase = completo ? 'admin' : rolBaseDe(permisos);
    let id;
    await req.db.withTransaction(async conn => {
      const [r] = await conn.execute(
        `INSERT INTO roles (nombre, descripcion, es_sistema, es_admin, atiende_citas, rol_base)
         VALUES (?, ?, 0, ?, ?, ?)`,
        [nombre, descripcion, completo ? 1 : 0, req.body.atiende_citas ? 1 : 0, rolBase]);
      id = r.insertId;
      await guardarPermisos(conn, id, permisos);
    });
    invalidarTenant(tenantIdDe(req));
    return res.status(201).json({ success: true, message: 'Rol creado.', data: { id } });
  } catch (err) { next(err); }
});

// ── PUT /api/v1/roles/:id ─────────────────────────────────────────
router.put('/:id', GESTIONAR, auditMiddleware('roles:actualizado', 'roles'), async (req, res, next) => {
  try {
    const [rol] = await req.db.query('SELECT * FROM roles WHERE id = ?', [req.params.id]);
    if (!rol) return res.status(404).json({ success: false, message: 'Rol no encontrado.' });
    if (rol.es_admin && rol.es_sistema) return err422(res, 'El rol Administrador no se puede modificar: siempre tiene todo lo que incluye el plan.');
    if (rol.es_admin && !esAdminReq(req)) return res.status(403).json(SOLO_ADMIN);

    // Los roles del sistema (menos el Administrador) también se pueden renombrar
    const nombre = txt(req.body.nombre, 60) || rol.nombre;
    const descripcion = req.body.descripcion !== undefined ? (txt(req.body.descripcion, 255) || null) : rol.descripcion;
    const atiende = req.body.atiende_citas !== undefined ? (req.body.atiende_citas ? 1 : 0) : rol.atiende_citas;
    const activo  = req.body.activo !== undefined ? (req.body.activo ? 1 : 0) : rol.activo;

    if (nombre !== rol.nombre) {
      const [existe] = await req.db.query('SELECT id FROM roles WHERE nombre = ? AND id <> ?', [nombre, rol.id]);
      if (existe) return err422(res, 'Ya existe un rol con ese nombre.');
    }
    if (!activo && rol.activo) {
      const n = await usuariosDelRol(req.db, rol.id, true);
      if (n) return err422(res, `No se puede desactivar: ${n} usuario(s) activo(s) tienen este rol.`);
    }

    const anteriores = await permisosDeRol(req.db, rol.id);
    const permisos = rol.es_admin ? [] : Array.isArray(req.body.permisos)   // acceso completo: no guarda permisos
      ? permisosAGuardar(req.body.permisos, anteriores, techo(req))
      : anteriores;
    // Rol propio: el respaldo se recalcula con lo que tiene (antes lo elegía "Basado en")
    const rolBase = (!rol.es_sistema && !rol.es_admin) ? rolBaseDe(permisos) : rol.rol_base;

    await req.db.withTransaction(async conn => {
      await conn.execute(
        'UPDATE roles SET nombre = ?, descripcion = ?, atiende_citas = ?, activo = ?, rol_base = ? WHERE id = ?',
        [nombre, descripcion, atiende, activo, rolBase, rol.id]);
      await guardarPermisos(conn, rol.id, permisos);
      if (!rol.es_sistema && rolBase !== rol.rol_base) {
        await conn.execute('UPDATE usuarios SET rol = ? WHERE rol_id = ?', [rolBase, rol.id]);
      }
    });
    invalidarTenant(tenantIdDe(req));
    return res.json({ success: true, message: 'Rol actualizado.' });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/roles/:id ──────────────────────────────────────
router.delete('/:id', GESTIONAR, auditMiddleware('roles:eliminado', 'roles'), async (req, res, next) => {
  try {
    const [rol] = await req.db.query('SELECT id, es_sistema, es_admin FROM roles WHERE id = ?', [req.params.id]);
    if (!rol) return res.status(404).json({ success: false, message: 'Rol no encontrado.' });
    if (rol.es_sistema) return err422(res, 'Los roles del sistema no se pueden eliminar (puedes desactivarlos si nadie los usa).');
    if (rol.es_admin && !esAdminReq(req)) return res.status(403).json(SOLO_ADMIN);
    const n = await usuariosDelRol(req.db, rol.id, false);
    if (n) return err422(res, `No se puede eliminar: ${n} usuario(s) tienen este rol. Cámbiales el rol primero.`);
    await req.db.query('DELETE FROM roles WHERE id = ?', [rol.id]);
    invalidarTenant(tenantIdDe(req));
    return res.json({ success: true, message: 'Rol eliminado.' });
  } catch (err) { next(err); }
});

module.exports = router;
