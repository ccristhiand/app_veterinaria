'use strict';

/**
 * Control de acceso por PLAN y por ROL.
 *
 * Modos (tenant_config.permisos_modo, o PERMISOS_MODO del .env; por defecto 'auditar'):
 *   off      → no se controla nada.
 *   auditar  → no bloquea: anota en vet_master.permisos_auditoria lo que SE HABRÍA bloqueado.
 *   estricto → responde 403 (y también lo anota).
 *
 * · controlarAcceso(req): lo llama authenticate en cada petición. Carga req.acceso y
 *   revisa el MÓDULO de la ruta (/api/v1/<ruta>): que el plan lo incluya y que el rol
 *   tenga algún permiso en él.
 * · requirePermiso('facturacion.anular', ...): control por acción dentro de una ruta
 *   (alcanza con tener uno de los permisos indicados). Reemplaza a authorize():
 *   el ROL se exige SIEMPRE (como hacía authorize, en cualquier modo); el PLAN
 *   sigue el modo (off: nada · auditar: anota · estricto: 403).
 */

const cat             = require('../config/permisos.catalogo');
const { masterQuery } = require('../config/masterDB');
const logger          = require('../config/logger');
const { accesoDe, permisosDeRol, tieneModulo, tenantIdDe } = require('../services/permisos.service');

// ── Registro de auditoría (agrupado: una escritura por evento cada 60 s) ──
const FLUSH_MS   = 60 * 1000;
const pendientes = new Map();   // clave → { n, ultimo, datos }

function rutaNormalizada(req) {
  return `${req.baseUrl || ''}${req.path || ''}`
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .slice(0, 200);
}

function registrar(req, falta, bloqueado) {
  const datos = {
    tenant_id: tenantIdDe(req),
    rol      : String(req.acceso?.rol?.codigo || req.acceso?.rol?.nombre || req.user?.rol || '?').slice(0, 60),
    motivo   : falta.motivo,
    permiso  : falta.permiso,
    metodo   : req.method,
    ruta     : rutaNormalizada(req),
    bloqueado: bloqueado ? 1 : 0,
    usuario  : req.user?.id || null,
  };
  if (!datos.tenant_id) return;
  const clave = [datos.tenant_id, datos.rol, datos.motivo, datos.permiso, datos.metodo, datos.ruta].join('|');
  const p = pendientes.get(clave) || { n: 0, ultimo: 0 };
  p.n++; p.datos = datos;
  pendientes.set(clave, p);
  if (Date.now() - p.ultimo < FLUSH_MS) return;

  const veces = p.n;
  p.n = 0; p.ultimo = Date.now();
  logger.warn(`[PERMISOS ${bloqueado ? 'BLOQUEADO' : 'AUDITORÍA'}] tenant=${datos.tenant_id} rol=${datos.rol} ` +
              `${datos.motivo}:${datos.permiso} ${datos.metodo} ${datos.ruta}`);
  masterQuery(
    `INSERT INTO permisos_auditoria
       (tenant_id, rol, motivo, permiso, metodo, ruta, bloqueado, veces, ultimo_usuario_id)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE veces = veces + VALUES(veces), ultima_vez = NOW(),
       bloqueado = VALUES(bloqueado), ultimo_usuario_id = VALUES(ultimo_usuario_id)`,
    [datos.tenant_id, datos.rol, datos.motivo, datos.permiso, datos.metodo, datos.ruta,
     datos.bloqueado, veces, datos.usuario]
  ).catch(err => logger.error(`permisos_auditoria: ${err.message}`));
}

function respuesta403(falta, acceso) {
  if (falta.motivo === 'plan') {
    return {
      success: false, code: 'PLAN_NO_INCLUYE', permiso: falta.permiso,
      message: `Tu plan (${acceso?.plan?.nombre || '—'}) no incluye esta función. Consulta con soporte para mejorar tu plan.`,
    };
  }
  return {
    success: false, code: 'SIN_PERMISO', permiso: falta.permiso,
    message: 'Tu rol no tiene permiso para esta acción. Pídeselo al administrador de la clínica.',
  };
}

/** Aplica el modo: anota y, en estricto, devuelve el cuerpo del 403. */
function veredicto(req, falta) {
  if (!falta) return null;
  const estricto = req.acceso.modo === 'estricto';
  registrar(req, falta, estricto);
  return estricto ? respuesta403(falta, req.acceso) : null;
}

// ── Control por módulo de la ruta ────────────────────────────────
function faltaDeModulo(req) {
  const seg = (req.baseUrl || '').split('/').pop();
  if (!(seg in cat.RUTA_MODULO)) return null;         // ruta no catalogada: no se controla
  const modulo = cat.RUTA_MODULO[seg];
  if (!modulo) return null;                            // ruta base
  const lectura = req.method === 'GET' || req.method === 'HEAD';
  if (lectura && cat.GET_LIBRE.has(seg)) return null;

  const a = req.acceso;
  if (!tieneModulo(a.plan_permisos, modulo)) return { motivo: 'plan', permiso: `${modulo}.*` };
  if (!tieneModulo(a.permisos, modulo))      return { motivo: 'rol',  permiso: `${modulo}.*` };
  return null;
}

/**
 * Lo llama authenticate. Devuelve el cuerpo del 403 si hay que bloquear, o null.
 * Si algo falla al calcular los permisos, NO bloquea (se anota en el log).
 */
async function controlarAcceso(req) {
  try {
    req.acceso = await accesoDe(req);
    if (req.acceso.modo === 'off') return null;
    return veredicto(req, faltaDeModulo(req));
  } catch (err) {
    logger.error(`controlarAcceso: ${err.message}`);
    return null;
  }
}

/** Uso: router.patch('/:id/anular', requirePermiso('facturacion.anular'), ...) */
function requirePermiso(...permisos) {
  const etiqueta = permisos.join('|').slice(0, 80);
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ success: false, message: 'No autenticado.' });
    const a = req.acceso;

    // 1) Rol: siempre
    const delRol = permisos.filter(p => permisosDeRol(req).has(p));
    if (!delRol.length) {
      if (a) registrar(req, { motivo: 'rol', permiso: etiqueta }, true);
      return res.status(403).json(respuesta403({ motivo: 'rol', permiso: etiqueta }, a));
    }

    // 2) Plan: según el modo
    if (!a || a.modo === 'off' || delRol.some(p => a.plan_permisos.has(p))) return next();
    const cuerpo = veredicto(req, { motivo: 'plan', permiso: etiqueta });
    return cuerpo ? res.status(403).json(cuerpo) : next();
  };
}

module.exports = { controlarAcceso, requirePermiso };
