'use strict';

/**
 * VetNetcodip SaaS — Punto de Venta (ventas de mostrador)
 * Base: /api/v1/punto-venta
 *
 * El cobro NO tiene endpoint propio: el frontend llama a POST /api/v1/facturas
 * con origen = 'punto_venta'. Así cada venta es una boleta/factura normal que
 * descuenta stock y entra sola al Cierre de Caja y a Reportes.
 *
 * Este router solo da lo que la pantalla necesita para ser rápida:
 *   GET /config      → cliente "Público General", datos de empresa para el ticket
 *   GET /buscar?q=   → productos + servicios (nombre o código de barras exacto)
 *   GET /favoritos   → botones rápidos
 *   GET /ventas-hoy  → últimas ventas del día (para reimprimir ticket)
 */

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');

const { filtroSede } = require('../services/sede.service');
const lotes = require('../services/lotes.service');
const { ocultarTerminados } = require('../services/terminados.service');

/**
 * Vencimiento de lo que se vende (v31: el lote FEFO; sin v31: el del producto si no venció)
 * y cuánto stock está vencido. Columnas extra para SELECT * FROM inventario.
 */
async function colsVenc(req) {
  if (await lotes.conLotes(req)) return { cols: lotes.COLS_VENTA('inventario'), orden: 'venc_venta' };
  return {
    cols: `, IF(fecha_vencimiento >= CURDATE(), DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d'), NULL) AS venc_venta,
            IF(fecha_vencimiento >= CURDATE() OR fecha_vencimiento IS NULL, lote, NULL) AS lote_venta,
            IF(fecha_vencimiento < CURDATE(), cantidad, 0) AS cant_vencida`,
    orden: 'venc_venta',
  };
}

const router = Router();
router.use(authenticate);
router.use(requirePermiso('punto_venta.usar'));

const LIMITE_SIN_DNI = 700;   // SUNAT: boleta ≥ S/ 700 requiere identificar al cliente

function hoyLima(tz) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz || 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function migracionFaltante(err) {
  return err && err.code === 'ER_BAD_FIELD_ERROR';
}

function errorMigracion(res) {
  return res.status(409).json({
    success: false,
    code   : 'MIGRACION_PENDIENTE',
    message: 'El Punto de Venta aún no está activado para esta clínica. Falta ejecutar la migración punto_venta_migracion.sql.',
  });
}

// Obtiene (o crea si falta) el cliente "Público General"
async function clienteGenerico(db) {
  const [c] = await db.query(
    'SELECT id, nombre, apellido FROM propietarios WHERE es_generico = 1 ORDER BY id LIMIT 1'
  );
  if (c) return c;
  const r = await db.query(
    "INSERT INTO propietarios (tipo_documento, nombre, apellido, es_generico) VALUES ('OTRO','Público','General',1)"
  );
  return { id: r.insertId, nombre: 'Público', apellido: 'General' };
}

function mapProducto(i) {
  return {
    tipo         : 'producto',
    id           : i.id,
    nombre       : i.nombre,
    categoria    : i.categoria,
    precio       : parseFloat(i.precio_unitario) || 0,
    stock        : parseFloat(i.cantidad) || 0,
    unidad       : i.unidad || 'unidad',
    codigo_barras: i.codigo_barras || null,
    favorito     : !!i.favorito,
    vence        : i.venc_venta || null,                      // lo que se venderá primero (FEFO)
    lote         : i.lote_venta || null,
    vencido      : parseFloat(i.cant_vencida) || 0,           // unidades vencidas en stock
    lotes        : i.n_lotes != null ? parseInt(i.n_lotes) : null,
  };
}

function mapServicio(s) {
  return {
    tipo     : 'servicio',
    id       : s.id,
    nombre   : s.nombre,
    categoria: s.categoria,
    precio   : parseFloat(s.precio) || 0,
    stock    : null,
  };
}

// ══════════════════════════════════════════════════════════════════
// GET /api/v1/punto-venta/config
// ══════════════════════════════════════════════════════════════════
router.get('/config', async (req, res, next) => {
  try {
    let cliente;
    try { cliente = await clienteGenerico(req.db); }
    catch (e) { if (migracionFaltante(e)) return errorMigracion(res); throw e; }

    const [emp] = await req.db.query('SELECT * FROM empresa_config LIMIT 1');
    return res.json({
      success: true,
      data: {
        cliente_generico: { id: cliente.id, nombre: `${cliente.nombre} ${cliente.apellido}` },
        limite_sin_dni  : LIMITE_SIN_DNI,
        hoy             : hoyLima(req.tenant?.zona_horaria),
        empresa: {
          nombre        : emp?.nombre || req.tenant?.nombre_clinica || 'Clínica veterinaria',
          razon_social  : emp?.razon_social || null,
          ruc           : emp?.ruc || null,
          direccion     : emp?.direccion || null,
          distrito      : emp?.distrito || null,
          telefono      : emp?.telefono || null,
          logo_url      : emp?.logo_url || null,
          igv_porcentaje: parseFloat(emp?.igv_porcentaje) || 18,
          simbolo_moneda: emp?.simbolo_moneda || 'S/.',
          pie_documento : emp?.pie_documento || null,
          sunat_activo  : !!emp?.sunat_activo,
        },
      },
    });
  } catch (err) { next(err); }
});

// ══════════════════════════════════════════════════════════════════
// GET /api/v1/punto-venta/buscar?q=
//   - Si q coincide EXACTO con un código de barras → { exacto: producto }
//   - Si no → productos y servicios por nombre
// ══════════════════════════════════════════════════════════════════
router.get('/buscar', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (!q) return res.json({ success: true, data: { exacto: null, resultados: [] } });

    const { sql: sedeSql, params: sedePar } = filtroSede(req, 'sede_id');
    const cv = await colsVenc(req);
    // v33: "Terminados" (stock 0) ocultos si la clínica lo activó
    const ocultar = await ocultarTerminados(req);
    const sinTerm = ocultar ? ' AND cantidad > 0' : '';

    // 1) Código de barras exacto
    let exacto = null, terminado = null;
    try {
      const [p] = await req.db.query(
        `SELECT *${cv.cols} FROM inventario WHERE codigo_barras = ? ${sedeSql}
         ORDER BY cantidad > 0 DESC, ${cv.orden} IS NULL, ${cv.orden} ASC, cantidad DESC LIMIT 1`,
        [q, ...sedePar]
      );
      // Escaneado pero terminado: no se ofrece, solo se avisa (para que no parezca "código desconocido")
      if (p && ocultar && !(parseFloat(p.cantidad) > 0)) terminado = p.nombre;
      else if (p) exacto = mapProducto(p);
    } catch (e) { if (migracionFaltante(e)) return errorMigracion(res); throw e; }

    if (exacto) return res.json({ success: true, data: { exacto, resultados: [exacto] } });
    if (terminado) return res.json({ success: true, data: { exacto: null, resultados: [], terminado } });

    // 2) Por nombre
    const like = `%${q}%`;
    const productos = await req.db.query(
      // Con stock primero y, entre ellos, lo que vence antes (pedido del cliente: FEFO visible)
      `SELECT *${cv.cols} FROM inventario
       WHERE (nombre LIKE ? OR codigo_barras LIKE ?) ${sedeSql}${sinTerm}
       ORDER BY cantidad > 0 DESC, ${cv.orden} IS NULL, ${cv.orden} ASC, (nombre LIKE ?) DESC, nombre
       LIMIT 15`,
      [like, `${q}%`, ...sedePar, `${q}%`]
    );
    const servicios = await req.db.query(
      `SELECT id, nombre, categoria, precio FROM servicios_catalogo
       WHERE activo = 1 AND nombre LIKE ?
       ORDER BY (nombre LIKE ?) DESC, nombre
       LIMIT 10`,
      [like, `${q}%`]
    );

    return res.json({
      success: true,
      data: { exacto: null, resultados: [...productos.map(mapProducto), ...servicios.map(mapServicio)] },
    });
  } catch (err) { next(err); }
});

// ══════════════════════════════════════════════════════════════════
// GET /api/v1/punto-venta/favoritos
// ══════════════════════════════════════════════════════════════════
router.get('/favoritos', async (req, res, next) => {
  try {
    const { sql: sedeSql, params: sedePar } = filtroSede(req, 'sede_id');
    const cv = await colsVenc(req);
    const sinTerm = await ocultarTerminados(req) ? ' AND cantidad > 0' : '';
    let rows;
    try {
      rows = await req.db.query(
        `SELECT *${cv.cols} FROM inventario WHERE favorito = 1 ${sedeSql}${sinTerm} ORDER BY nombre LIMIT 24`,
        sedePar
      );
    } catch (e) { if (migracionFaltante(e)) return errorMigracion(res); throw e; }
    return res.json({ success: true, data: rows.map(mapProducto) });
  } catch (err) { next(err); }
});

// ══════════════════════════════════════════════════════════════════
// GET /api/v1/punto-venta/ventas-hoy — últimas 20 ventas de mostrador
// ══════════════════════════════════════════════════════════════════
router.get('/ventas-hoy', async (req, res, next) => {
  try {
    const fs = filtroSede(req, 'f.sede_id');
    let rows;
    try {
      rows = await req.db.query(
        `SELECT f.id, f.numero, f.tipo, f.total, f.estado, f.metodo_pago,
                UNIX_TIMESTAMP(f.created_at) AS ts,   -- epoch: la hora se formatea en Lima en el navegador
                CONCAT(p.nombre,' ',p.apellido) AS cliente, u.nombre AS vendedor
         FROM facturas f
         JOIN propietarios p ON p.id = f.propietario_id
         LEFT JOIN usuarios u ON u.id = f.emitido_por_id
         WHERE f.origen = 'punto_venta' AND f.fecha = ? ${fs.sql}
         ORDER BY f.id DESC LIMIT 20`,
        [hoyLima(req.tenant?.zona_horaria), ...fs.params]
      );
    } catch (e) { if (migracionFaltante(e)) return errorMigracion(res); throw e; }

    const total = rows.filter(r => r.estado !== 'anulado').reduce((a, r) => a + parseFloat(r.total), 0);
    return res.json({ success: true, data: rows, meta: { total_vendido: parseFloat(total.toFixed(2)) } });
  } catch (err) { next(err); }
});

module.exports = router;