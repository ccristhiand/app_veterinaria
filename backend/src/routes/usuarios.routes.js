'use strict';

const { Router }  = require('express');
const bcrypt      = require('bcryptjs');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditLog, auditMiddleware, auditAuth } = require('../middlewares/audit.middleware');

const { masterQuery } = require('../config/masterDB');
const { invalidarTenant, tenantIdDe } = require('../services/permisos.service');

const { columnaExiste } = require('../services/esquema.service');

const ROLES_FIJOS = ['admin','veterinario','recepcionista','veterinario_recepcionista','groomer'];

/** ¿La clínica ya tiene la tabla roles (migración v24)? */
async function hayRoles(db) {
  try { await db.query('SELECT 1 FROM roles LIMIT 1'); return true; }
  catch (err) { if (err.code === 'ER_NO_SUCH_TABLE') return false; throw err; }
}

/**
 * Rol que se guarda en el usuario. Acepta rol_id (roles configurables) o rol (código fijo).
 * Devuelve { rol, rol_id, es_admin, conRoles }: usuarios.rol guarda el código del rol del
 * sistema o el rol_base del rol propio (lo usan las reglas fijas del groomer y la semilla de respaldo).
 */
async function resolverRol(db, { rol, rol_id }) {
  const invalido = Object.assign(new Error('Rol inválido o inactivo.'), { status: 422 });
  const conRoles = await hayRoles(db);
  if (!conRoles) {
    if (!ROLES_FIJOS.includes(rol)) throw invalido;
    return { rol, rol_id: null, es_admin: rol === 'admin', conRoles };
  }
  let r = null;
  if (rol_id)   [r] = await db.query('SELECT id, codigo, rol_base, es_admin, activo FROM roles WHERE id = ?', [rol_id]);
  else if (rol) [r] = await db.query('SELECT id, codigo, rol_base, es_admin, activo FROM roles WHERE codigo = ?', [rol]);
  if (!r || !r.activo || !(r.codigo || r.rol_base)) throw invalido;
  return { rol: r.codigo || r.rol_base, rol_id: r.id, es_admin: !!r.es_admin, conRoles };
}

// ¿Quien hace la petición es administrador? Solo un administrador asigna, edita o desactiva administradores.
const esAdmin = req => req.acceso?.rol ? !!req.acceso.rol.es_admin : req.user?.rol === 'admin';
const SOLO_ADMIN = { success: false, code: 'SIN_PERMISO', message: 'Solo un administrador puede asignar o modificar administradores.' };

// Rol del usuario (tabla roles) para los SELECT; si u.rol_id está vacío, el rol del sistema de u.rol
const JOIN_ROL = 'LEFT JOIN roles r ON r.id = COALESCE(u.rol_id, (SELECT r0.id FROM roles r0 WHERE r0.codigo = u.rol))';

// N.° de colegiatura (v34): sale en la firma del informe médico
async function guardarColegiatura(req, usuarioId, valor) {
  if (valor === undefined || !(await columnaExiste(req, 'usuarios', 'colegiatura'))) return;
  await req.db.query('UPDATE usuarios SET colegiatura = ? WHERE id = ?',
    [String(valor || '').trim().slice(0, 30) || null, usuarioId]);
}

const router = Router();
router.use(authenticate);

// Valida las sedes de un usuario. sede_id = principal; sede_ids = todas las que puede usar.
// El admin entra a todas las sedes activas: las suyas son opcionales.
async function normalizarSedes(db, rol, sede_id, sede_ids) {
  const principal = parseInt(sede_id, 10) || null;
  const ids = [...new Set([...(Array.isArray(sede_ids) ? sede_ids : []), principal].map(n => parseInt(n, 10)).filter(Boolean))];

  if (!ids.length) {
    if (rol === 'admin') return { principal: null, ids: [] };
    throw Object.assign(new Error('Selecciona al menos una sede.'), { status: 422 });
  }
  const activas = await db.query(
    `SELECT id FROM sedes WHERE activo = 1 AND id IN (${ids.map(() => '?').join(',')})`, ids
  );
  if (activas.length !== ids.length)
    throw Object.assign(new Error('Alguna de las sedes seleccionadas no existe o está inactiva.'), { status: 422 });
  return { principal: principal || ids[0], ids };
}

async function guardarSedesUsuario(db, usuarioId, ids) {
  await db.withTransaction(async (conn) => {
    await conn.execute('DELETE FROM usuario_sedes WHERE usuario_id = ?', [usuarioId]);
    for (const id of ids) {
      await conn.execute('INSERT INTO usuario_sedes (usuario_id, sede_id) VALUES (?,?)', [usuarioId, id]);
    }
  });
}


// ── GET /api/v1/usuarios/me — perfil del usuario autenticado ──────
router.get('/me', async (req, res, next) => {
  try {
    // CAMBIO: incluir sede_id + nombre de sede en el perfil
    const [user] = await req.db.query(
      `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.must_change_password,
              u.last_password_change, u.created_at, u.sede_id,
              s.nombre AS sede_nombre, s.ciudad AS sede_ciudad
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
       WHERE u.id = ?`,
      [req.user.id]
    );
    return res.json({ success: true, data: user });
  } catch (err) { next(err); }
});

// ── GET /api/v1/usuarios — listar usuarios de la clínica ──────────
router.get('/', async (req, res, next) => {
  try {
    const { rol, activo } = req.query;

    // El admin gestiona todos los usuarios. Las listas por rol (veterinarios de una cita…)
    // se limitan a la sede activa; los demás roles solo ven usuarios de sus sedes.
    const porRol = rol !== undefined || !!req.query.profesionales;
    const sedesFiltro = req.sede.admin   // permiso sedes.ver_todas
      ? (porRol && req.sede.activa ? [req.sede.activa] : null)
      : (req.sede.activa ? [req.sede.activa] : req.sede.permitidas);

    const conRoles = await hayRoles(req.db);
    let sql = `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.created_at,
                      ${conRoles ? 'r.id AS rol_id, r.nombre AS rol_nombre, r.atiende_citas,' : ''}
                      u.sede_id, s.nombre AS sede_nombre,
                      (SELECT GROUP_CONCAT(s2.nombre ORDER BY s2.nombre SEPARATOR ', ')
                       FROM usuario_sedes us2 JOIN sedes s2 ON s2.id = us2.sede_id
                       WHERE us2.usuario_id = u.id) AS sedes_nombres
               FROM usuarios u
               LEFT JOIN sedes s ON s.id = u.sede_id
               ${conRoles ? JOIN_ROL : ''}
               WHERE 1=1`;
    const params = [];

    if (sedesFiltro) {
      if (!sedesFiltro.length) sql += ' AND 1 = 0';
      else {
        sql += ` AND EXISTS (SELECT 1 FROM usuario_sedes us WHERE us.usuario_id = u.id
                             AND us.sede_id IN (${sedesFiltro.map(() => '?').join(',')}))`;
        params.push(...sedesFiltro);
      }
    }
    if (req.query.profesionales) {
      // Quienes atienden citas (roles con atiende_citas). Sin migración v24: los roles de siempre.
      if (conRoles) sql += ' AND r.atiende_citas = 1';
      else sql += " AND u.rol IN ('veterinario','veterinario_recepcionista','groomer')";
    }
    if (req.query.rol_id && conRoles) { sql += ' AND r.id = ?'; params.push(req.query.rol_id); }
    if (rol !== undefined) {
      // Soporta ?rol=veterinario&rol2=veterinario_recepcionista&rol3=groomer (múltiples roles)
      const roles = [rol, req.query.rol2, req.query.rol3].filter(Boolean);
      sql += ` AND u.rol IN (${roles.map(() => '?').join(',')})`; params.push(...roles);
    }
    if (activo !== undefined) { sql += ' AND u.activo = ?';    params.push(activo === 'false' ? 0 : 1); }
    sql += ' ORDER BY u.nombre';
    const rows = await req.db.query(sql, params);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── GET /api/v1/usuarios/limite — info de límite de usuarios ──────
router.get('/limite', async (req, res, next) => {
  try {
    const [conteo] = await req.db.query(
      'SELECT COUNT(*) AS total FROM usuarios WHERE activo = 1'
    );
    const [config] = await masterQuery(
      'SELECT max_usuarios FROM tenant_config WHERE tenant_id = ?',
      [req.tenant.id]
    );
    const total      = conteo?.total || 0;
    const max        = config?.max_usuarios || 5;
    const disponible = Math.max(0, max - total);
    return res.json({
      success: true,
      data: {
        total_activos: total,
        max_usuarios : max,
        disponible,
        puede_crear  : disponible > 0,
      },
    });
  } catch (err) { next(err); }
});

// ── GET /api/v1/usuarios/:id ──────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    // CAMBIO: incluir sede en el detalle
    const conRoles = await hayRoles(req.db);
    const conColegiatura = await columnaExiste(req, 'usuarios', 'colegiatura');
    const [user] = await req.db.query(
      `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.created_at,${conColegiatura ? ' u.colegiatura,' : ''}
              ${conRoles ? 'r.id AS rol_id, r.nombre AS rol_nombre,' : ''}
              u.sede_id, s.nombre AS sede_nombre
       FROM usuarios u
       LEFT JOIN sedes s ON s.id = u.sede_id
       ${conRoles ? JOIN_ROL : ''}
       WHERE u.id = ?`,
      [req.params.id]
    );
    if (!user) return res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
    const filas = await req.db.query('SELECT sede_id FROM usuario_sedes WHERE usuario_id = ?', [req.params.id]);
    user.sede_ids = filas.map(f => f.sede_id);
    return res.json({ success: true, data: user });
  } catch (err) { next(err); }
});

// ── POST /api/v1/usuarios — crear (solo admin) ────────────────────
router.post('/', requirePermiso('usuarios.crear'), auditMiddleware('usuarios:creado', 'usuarios'), async (req, res, next) => {
  try {
    // CAMBIO: recibir sede_id
    const { nombre, email, password, rol = 'recepcionista', rol_id = null, sede_id = null, sede_ids } = req.body;

    if (!nombre?.trim()) return res.status(422).json({ success:false, message:'Nombre obligatorio.' });
    if (!email?.trim())  return res.status(422).json({ success:false, message:'Email obligatorio.' });
    if (!password)       return res.status(422).json({ success:false, message:'Password obligatorio.' });
    if (password.length < 8) return res.status(422).json({ success:false, message:'El password debe tener al menos 8 caracteres.' });

    const rr    = await resolverRol(req.db, { rol, rol_id });
    if (rr.es_admin && !esAdmin(req)) return res.status(403).json(SOLO_ADMIN);
    const sedes = await normalizarSedes(req.db, rr.rol, sede_id, sede_ids);

    // ── Verificar límite de usuarios ──────────────────────────────
    const [conteo] = await req.db.query(
      'SELECT COUNT(*) AS total FROM usuarios WHERE activo = 1'
    );
    const [config] = await masterQuery(
      'SELECT max_usuarios FROM tenant_config WHERE tenant_id = ?',
      [req.tenant.id]
    );
    const totalActivos = conteo?.total || 0;
    const maxUsuarios  = config?.max_usuarios || 5;

    if (totalActivos >= maxUsuarios) {
      return res.status(403).json({
        success: false,
        message: `Has alcanzado el límite de ${maxUsuarios} usuarios de tu plan. Contacta al administrador del sistema para ampliar tu plan.`,
        code   : 'USER_LIMIT_REACHED',
        data   : { total_activos: totalActivos, max_usuarios: maxUsuarios },
      });
    }

    // Verificar email duplicado
    const [existe] = await req.db.query('SELECT id FROM usuarios WHERE email = ?', [email.trim()]);
    if (existe) return res.status(422).json({ success:false, message:'Ya existe un usuario con ese email.' });

    const hash   = await bcrypt.hash(password, 10);
    // CAMBIO: insertar sede_id
    const result = rr.conRoles
      ? await req.db.query(
          'INSERT INTO usuarios (nombre, email, password, rol, rol_id, sede_id, activo, must_change_password) VALUES (?,?,?,?,?,?,1,1)',
          [nombre.trim(), email.trim().toLowerCase(), hash, rr.rol, rr.rol_id, sedes.principal])
      : await req.db.query(
          'INSERT INTO usuarios (nombre, email, password, rol, sede_id, activo, must_change_password) VALUES (?,?,?,?,?,1,1)',
          [nombre.trim(), email.trim().toLowerCase(), hash, rr.rol, sedes.principal]);
    await guardarSedesUsuario(req.db, result.insertId, sedes.ids);
    await guardarColegiatura(req, result.insertId, req.body.colegiatura);

    const [nuevoUsuario] = await req.db.query(
      `SELECT id, nombre, email, rol, sede_id, activo, must_change_password, created_at
       FROM usuarios WHERE id = ?`, [result.insertId]
    );

    return res.status(201).json({
      success: true,
      message: 'Usuario creado correctamente.',
      data   : nuevoUsuario,
    });
  } catch (err) { next(err); }
});

// ── PUT /api/v1/usuarios/:id — editar (solo admin) ────────────────
router.put('/:id', requirePermiso('usuarios.editar'), auditMiddleware('usuarios:actualizado', 'usuarios'), async (req, res, next) => {
  try {
    // CAMBIO: recibir sede_id
    const { nombre, email, rol, rol_id = null, password, sede_id = null, sede_ids } = req.body;

    if (!nombre?.trim()) return res.status(422).json({ success:false, message:'Nombre obligatorio.' });
    if (!email?.trim())  return res.status(422).json({ success:false, message:'Email obligatorio.' });

    const rr = await resolverRol(req.db, { rol, rol_id });
    if (!esAdmin(req)) {
      const [actual] = await req.db.query('SELECT rol FROM usuarios WHERE id = ?', [req.params.id]);
      if (rr.es_admin || actual?.rol === 'admin') return res.status(403).json(SOLO_ADMIN);
    }
    if (parseInt(req.params.id, 10) === req.user.id && esAdmin(req) && !rr.es_admin) {
      return res.status(422).json({ success:false, message:'No puedes quitarte a ti mismo el rol de Administrador.' });
    }
    const sedes = await normalizarSedes(req.db, rr.rol, sede_id, sede_ids);
    const setRolId = rr.conRoles ? ', rol_id=?' : '';
    const valRolId = rr.conRoles ? [rr.rol_id] : [];

    // Verificar email duplicado (excluyendo el propio)
    const [existe] = await req.db.query(
      'SELECT id FROM usuarios WHERE email = ? AND id != ?', [email.trim(), req.params.id]
    );
    if (existe) return res.status(422).json({ success:false, message:'Ya existe otro usuario con ese email.' });

    if (password) {
      if (password.length < 8) return res.status(422).json({ success:false, message:'El password debe tener al menos 8 caracteres.' });
      const hash = await bcrypt.hash(password, 10);
      // CAMBIO: actualizar sede_id
      await req.db.query(
        `UPDATE usuarios SET nombre=?, email=?, rol=?${setRolId}, sede_id=?, password=? WHERE id=?`,
        [nombre.trim(), email.trim().toLowerCase(), rr.rol, ...valRolId, sedes.principal, hash, req.params.id]
      );
    } else {
      // CAMBIO: actualizar sede_id
      await req.db.query(
        `UPDATE usuarios SET nombre=?, email=?, rol=?${setRolId}, sede_id=? WHERE id=?`,
        [nombre.trim(), email.trim().toLowerCase(), rr.rol, ...valRolId, sedes.principal, req.params.id]
      );
    }
    await guardarSedesUsuario(req.db, req.params.id, sedes.ids);
    await guardarColegiatura(req, req.params.id, req.body.colegiatura);
    invalidarTenant(tenantIdDe(req));   // su rol pudo cambiar: recalcular permisos

    return res.json({ success:true, message:'Usuario actualizado.' });
  } catch (err) { next(err); }
});

// ── PATCH /api/v1/usuarios/:id/toggle — activar/desactivar ────────
router.patch('/:id/toggle', requirePermiso('usuarios.toggle'), auditMiddleware('usuarios:toggle', 'usuarios'), async (req, res, next) => {
  try {
    if (parseInt(req.params.id) === req.user.id) {
      return res.status(422).json({ success:false, message:'No puedes desactivar tu propio usuario.' });
    }

    const [user] = await req.db.query('SELECT id, activo, nombre, rol FROM usuarios WHERE id=?', [req.params.id]);
    if (!user) return res.status(404).json({ success:false, message:'Usuario no encontrado.' });
    if (user.rol === 'admin' && !esAdmin(req)) return res.status(403).json(SOLO_ADMIN);

    if (!user.activo) {
      const [conteo] = await req.db.query('SELECT COUNT(*) AS total FROM usuarios WHERE activo = 1');
      const [config] = await masterQuery('SELECT max_usuarios FROM tenant_config WHERE tenant_id = ?', [req.tenant.id]);
      if ((conteo?.total || 0) >= (config?.max_usuarios || 5)) {
        return res.status(403).json({
          success: false,
          message: `No puedes activar más usuarios. Has alcanzado el límite de tu plan.`,
          code   : 'USER_LIMIT_REACHED',
        });
      }
    }

    const nuevoEstado = user.activo ? 0 : 1;
    await req.db.query('UPDATE usuarios SET activo=? WHERE id=?', [nuevoEstado, req.params.id]);

    return res.json({
      success: true,
      message: nuevoEstado ? `${user.nombre} activado.` : `${user.nombre} desactivado.`,
      data   : { activo: nuevoEstado },
    });
  } catch (err) { next(err); }
});

module.exports = router;