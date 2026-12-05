'use strict';

const jwt    = require('jsonwebtoken');
const logger = require('../config/logger');
const { contextoSede } = require('../services/sede.service');
const { controlarAcceso } = require('./permisos.middleware');
const { puede, permisosDeRol, tieneModulo, esGroomerSistema } = require('../services/permisos.service');
const { RUTA_MODULO } = require('../config/permisos.catalogo');

const ACCESS_SECRET  = process.env.JWT_SECRET         || 'vetclinic-secret-key';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'vetclinic-refresh-key';

/**
 * Rol groomer: solo puede usar estos módulos de la API; todo lo demás responde 403.
 * r = consultar (GET) · w = crear/editar (POST, PUT, PATCH) · d = eliminar (DELETE)
 * No tiene acceso a historia clínica, exámenes, facturación, caja, inventario, reportes ni WhatsApp.
 */
const ACCESO_GROOMER = {
  auth: 'r', permisos: 'r', usuarios: 'r', tenant: 'r', branding: 'r', empresa: 'r', sedes: 'r', servicios: 'r',
  integracion: 'r', carnet: 'r', vacunas: 'r', desparasitaciones: 'r',
  notificaciones: 'rw', citas: 'rw', propietarios: 'rw', mascotas: 'rw', estetica: 'rw', asistencia: 'rw',
};

function groomerPuede(req) {
  const modulo = (req.baseUrl || '').split('/').pop();
  // Módulos que el administrador le dio al rol Groomer en "Roles y permisos"
  const delCatalogo = RUTA_MODULO[modulo];
  if (delCatalogo && tieneModulo(permisosDeRol(req), delCatalogo)) return true;
  const acceso = ACCESO_GROOMER[modulo] || '';
  if (req.method === 'GET' || req.method === 'HEAD') return acceso.includes('r');
  if (req.method === 'DELETE') return acceso.includes('d');
  return acceso.includes('w');
}

/**
 * Middleware de autenticación JWT.
 * Usa req.db (inyectado por tenant middleware) para verificar el usuario.
 */
async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Token requerido.' });
    }

    const token   = authHeader.slice(7);
    const decoded = jwt.verify(token, ACCESS_SECRET);

    // Verificar que el usuario existe en la DB del tenant
    const [user] = await req.db.query(
      'SELECT id, nombre, email, rol, sede_id FROM usuarios WHERE id = ? AND activo = 1',
      [decoded.id]
    );

    if (!user) {
      return res.status(401).json({ success: false, message: 'Usuario no válido.' });
    }

    req.user = user;

    // Permisos por plan y rol (carga req.acceso). En modo 'auditar' solo anota.
    const bloqueo = await controlarAcceso(req);
    if (bloqueo) return res.status(403).json(bloqueo);

    // Rol Groomer del sistema: solo estética y lo que el admin le agregue (los roles propios no pasan por aquí)
    if (esGroomerSistema(req) && !groomerPuede(req)) {
      return res.status(403).json({ success: false, message: 'Tu rol (Groomer) no tiene acceso a esta sección.' });
    }

    req.sede = await contextoSede(req.db, user, req.headers['x-sede-id'], puede(req, 'sedes.ver_todas'));
    if (req.sede.headerInvalido) {
      return res.status(403).json({ success: false, code: 'SEDE_NO_PERMITIDA', message: 'No tienes acceso a la sede seleccionada.' });
    }
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Token expirado.', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ success: false, message: 'Token inválido.' });
  }
}

/**
 * Middleware de autorización por rol.
 * Uso: authorize('admin', 'veterinario')
 * veterinario_recepcionista entra a todo lo que permite 'veterinario' o 'recepcionista'.
 */
function authorize(...roles) {
  const permitidos = new Set(roles);
  if (permitidos.has('veterinario') || permitidos.has('recepcionista')) {
    permitidos.add('veterinario_recepcionista');
  }
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'No autenticado.' });
    }
    if (!permitidos.has(req.user.rol)) {
      return res.status(403).json({
        success: false,
        message: `Acceso denegado. Se requiere rol: ${roles.join(' o ')}.`,
      });
    }
    next();
  };
}

/**
 * Verificar token para Socket.io
 */
async function verifySocketToken(token) {
  if (!token) throw new Error('Token requerido');
  const decoded = jwt.verify(token, ACCESS_SECRET);
  return decoded;
}

// tenantKey: clínica del usuario; separa los eventos en tiempo real por clínica
function signTokens(user, tenantKey = null) {
  const payload = { id: user.id, rol: user.rol, nombre: user.nombre, sede_id: user.sede_id || null, tk: tenantKey };
  return {
    accessToken : jwt.sign(payload, ACCESS_SECRET,  { expiresIn: '8h' }),
    refreshToken: jwt.sign(payload, REFRESH_SECRET, { expiresIn: '7d' }),
  };
}

module.exports = { authenticate, authorize, verifySocketToken, signTokens };