'use strict';

/**
 * Compras de inventario (comprobantes de proveedor)
 * Base: /api/v1/inventario/compras   (montado ANTES de /inventario para no chocar con /:id)
 *
 * Al registrar una compra, por cada ítem:
 *   · suma la cantidad al stock del producto,
 *   · recalcula su costo (precio_compra) con promedio ponderado:
 *       nuevo = (stock_anterior × costo_anterior + cantidad × costo_compra) / (stock_anterior + cantidad)
 *   · actualiza el proveedor y, si se indica, la fecha de vencimiento.
 *
 * El costo que entra al inventario es CON IGV: así es comparable con los precios de venta
 * (que incluyen IGV) en el margen del inventario y en el reporte de rentabilidad.
 * Requiere la migración v23 (tablas compras / compras_detalle).
 *
 * Pagos (migración v28): cada pago al proveedor es un GASTO con gastos.compra_id
 * (ver services/compras-pagos.service.js). Contado: se paga al registrar. Crédito: queda
 * pendiente con fecha límite y se paga en partes con POST /:id/pagos.
 */

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { emitirSala } = require('../sockets/emitir');
const { filtroSede, exigirAcceso } = require('../services/sede.service');
const { rucValido } = require('../utils/ruc');
const { puede } = require('../services/permisos.service');
const { qConn, hoyTenant } = require('../services/gastos.service');
const { saldoDe, validarPago, registrarPago } = require('../services/compras-pagos.service');
const { columnaExiste } = require('../services/esquema.service');
const lotes = require('../services/lotes.service');

const router = Router();
router.use(authenticate);

const TIPOS      = ['factura', 'boleta', 'nota_venta', 'guia', 'otro'];
const MODOS_IGV  = ['sin_igv', 'con_igv', 'no_afecto'];
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n) => Math.round((n + Number.EPSILON) * 10000) / 10000;

const sinMigracion = (res) => res.status(503).json({
  success: false, code: 'SIN_MIGRACION',
  message: 'El módulo de compras aún no está habilitado en esta clínica (falta la migración v23).',
});
const sinMigracionPagos = (res) => res.status(503).json({
  success: false, code: 'SIN_MIGRACION',
  message: 'Los pagos de compras aún no están habilitados en esta clínica (falta la migración v28).',
});
const err422 = (msg) => Object.assign(new Error(msg), { status: 422 });
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

/** ¿La clínica ya tiene la migración v28 (pagos de compras)? */
const tienePagos = req => columnaExiste(req, 'compras', 'estado_pago');

// ── GET /api/v1/inventario/compras ────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const { desde, hasta, search, pago, page = 1, limit = 20 } = req.query;
    const conPagos = await tienePagos(req);
    const limitN  = Math.min(parseInt(limit) || 20, 100);
    const offsetN = (Math.max(parseInt(page) || 1, 1) - 1) * limitN;

    const fs = filtroSede(req, 'c.sede_id');
    let where = `WHERE 1=1 ${fs.sql}`;
    const params = [...fs.params];
    if (/^\d{4}-\d{2}-\d{2}$/.test(desde || '')) { where += ' AND c.fecha_emision >= ?'; params.push(desde); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(hasta || '')) { where += ' AND c.fecha_emision <= ?'; params.push(hasta); }
    if (search?.trim()) {
      const like = `%${search.trim()}%`;
      where += ' AND (c.proveedor_nombre LIKE ? OR c.proveedor_ruc LIKE ? OR CONCAT_WS(\'-\', c.serie, c.numero) LIKE ?)';
      params.push(like, like, like);
    }
    // pago=pendientes (con saldo) · vencidas (con saldo y fecha límite pasada) · pagadas
    if (conPagos && pago === 'pendientes') where += " AND c.estado_pago <> 'pagado'";
    if (conPagos && pago === 'vencidas') {
      where += " AND c.estado_pago <> 'pagado' AND c.fecha_limite_pago < ?"; params.push(hoyTenant(req));
    }
    if (conPagos && pago === 'pagadas') where += " AND c.estado_pago = 'pagado'";

    // Totales del período filtrado (para el resumen de la ventana)
    const [res_] = await req.db.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(c.total), 0) AS monto, COALESCE(SUM(c.igv), 0) AS igv,
              COUNT(DISTINCT COALESCE(c.proveedor_ruc, c.proveedor_nombre)) AS proveedores
       FROM compras c ${where}`, params);
    const total = Number(res_.total) || 0;

    // Deuda con proveedores dentro del filtro: por pagar y vencido
    let deuda = null;
    if (conPagos) {
      const [dd] = await req.db.query(
        `SELECT COALESCE(SUM(c.total - c.monto_pagado), 0) AS por_pagar,
                COALESCE(SUM(CASE WHEN c.fecha_limite_pago < ? THEN c.total - c.monto_pagado ELSE 0 END), 0) AS vencido,
                COUNT(*) AS compras_por_pagar
         FROM compras c ${where} AND c.estado_pago <> 'pagado'`, [hoyTenant(req), ...params]);
      deuda = { por_pagar: Number(dd.por_pagar) || 0, vencido: Number(dd.vencido) || 0,
                compras: Number(dd.compras_por_pagar) || 0 };
    }
    const rows = await req.db.query(
      `SELECT c.*, DATE_FORMAT(c.fecha_emision, '%Y-%m-%d') AS fecha_emision,
              ${conPagos ? "DATE_FORMAT(c.fecha_limite_pago, '%Y-%m-%d') AS fecha_limite_pago," : ''}
              s.nombre AS sede_nombre, u.nombre AS registrado_por,
              (SELECT COUNT(*) FROM compras_detalle d WHERE d.compra_id = c.id) AS total_items
       FROM compras c
       LEFT JOIN sedes s    ON s.id = c.sede_id
       LEFT JOIN usuarios u ON u.id = c.registrado_por_id
       ${where}
       ORDER BY c.fecha_emision DESC, c.id DESC
       LIMIT ${limitN} OFFSET ${offsetN}`,
      params
    );
    return res.json({
      success: true, data: rows,
      meta: { total, page: parseInt(page) || 1, limit: limitN, pages: Math.max(1, Math.ceil(total / limitN)) },
      resumen: { compras: total, monto: Number(res_.monto) || 0, igv: Number(res_.igv) || 0,
                 proveedores: Number(res_.proveedores) || 0, deuda },
      pagos: conPagos, hoy: hoyTenant(req),
    });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return sinMigracion(res);
    next(err);
  }
});

// ── GET /api/v1/inventario/compras/:id ────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const conPagos = await tienePagos(req);
    const [compra] = await req.db.query(
      `SELECT c.*, DATE_FORMAT(c.fecha_emision, '%Y-%m-%d') AS fecha_emision,
              ${conPagos ? "DATE_FORMAT(c.fecha_limite_pago, '%Y-%m-%d') AS fecha_limite_pago," : ''}
              s.nombre AS sede_nombre, u.nombre AS registrado_por
       FROM compras c
       LEFT JOIN sedes s    ON s.id = c.sede_id
       LEFT JOIN usuarios u ON u.id = c.registrado_por_id
       WHERE c.id = ?`, [req.params.id]
    );
    if (!compra) return res.status(404).json({ success: false, message: 'Compra no encontrada.' });
    exigirAcceso(req, compra.sede_id);

    const items = await req.db.query(
      `SELECT d.*, DATE_FORMAT(d.fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento, i.unidad
       FROM compras_detalle d LEFT JOIN inventario i ON i.id = d.inventario_id
       WHERE d.compra_id = ? ORDER BY d.id`, [req.params.id]
    );
    // Pagos: los gastos de esta compra (los anulados también, para ver el historial)
    let pagos = [];
    if (conPagos) {
      pagos = await req.db.query(
        `SELECT g.id, DATE_FORMAT(g.fecha, '%Y-%m-%d') AS fecha, g.monto, g.metodo_pago, g.descripcion,
                g.anulado, g.anulado_motivo, g.created_at, u.nombre AS registrado_por, cc.estado AS cierre_estado
         FROM gastos g
         JOIN usuarios u           ON u.id  = g.registrado_por_id
         LEFT JOIN caja_cierres cc ON cc.id = g.cierre_id
         WHERE g.compra_id = ? ORDER BY g.fecha, g.id`, [compra.id]);
    }
    return res.json({ success: true, data: { ...compra, items, pagos, saldo: conPagos ? saldoDe(compra) : null },
                      pagos: conPagos, hoy: hoyTenant(req) });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return sinMigracion(res);
    next(err);
  }
});

// ── POST /api/v1/inventario/compras ───────────────────────────────
router.post('/', requirePermiso('compras.crear'),
  auditMiddleware('inventario:compra_registrada', 'inventario'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const txt = (v, max) => (v === undefined || v === null) ? null : (String(v).trim().slice(0, max) || null);

    const tipo        = TIPOS.includes(b.tipo_comprobante) ? b.tipo_comprobante : 'factura';
    const modoIgv     = MODOS_IGV.includes(b.modo_igv) ? b.modo_igv : 'sin_igv';
    const serie       = txt(b.serie, 10)?.toUpperCase() || null;
    const numero      = txt(b.numero, 20);
    const fecha       = String(b.fecha_emision || '');
    const provRuc     = txt(b.proveedor_ruc, 11);
    const provNombre  = txt(b.proveedor_nombre, 200);
    const obs         = txt(b.observaciones, 255);
    const itemsIn     = Array.isArray(b.items) ? b.items : [];
    const condicion   = b.condicion_pago === 'credito' ? 'credito' : 'contado';
    const fechaLimite = condicion === 'credito' && FECHA_RE.test(b.fecha_limite_pago || '') ? b.fecha_limite_pago : null;
    const pagoIn      = b.pago && typeof b.pago === 'object' && parseFloat(b.pago.monto) > 0 ? b.pago : null;

    const error = (m) => res.status(422).json({ success: false, message: m });
    if (!numero)                            return error('Ingresa el número del comprobante.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return error('Ingresa la fecha de emisión.');
    if (!provNombre)                        return error('Ingresa el nombre del proveedor.');
    if (provRuc && !/^\d{11}$/.test(provRuc)) return error('El RUC del proveedor debe tener 11 dígitos.');
    if (provRuc && !rucValido(provRuc))     return error(`El RUC ${provRuc} no es válido (revisa los dígitos).`);
    if (tipo === 'factura' && !provRuc)     return error('Para una factura ingresa el RUC del proveedor.');
    if (!itemsIn.length)                    return error('Agrega al menos un producto.');
    if (itemsIn.length > 200)               return error('Máximo 200 ítems por compra.');
    if (fechaLimite && fechaLimite < fecha) return error('La fecha límite de pago no puede ser anterior a la emisión.');

    const conPagos = await tienePagos(req);
    if (pagoIn && !conPagos) return sinMigracionPagos(res);
    if (pagoIn && !puede(req, 'compras.pagar')) return res.status(403).json({
      success: false, code: 'SIN_PERMISO', permiso: 'compras.pagar',
      message: 'Tu rol no puede registrar pagos a proveedores. Guarda la compra sin pago (quedará pendiente).',
    });

    const items = [];
    for (let i = 0; i < itemsIn.length; i++) {
      const it   = itemsIn[i] || {};
      const id   = parseInt(it.inventario_id, 10);
      const cant = parseFloat(it.cantidad);
      const pu   = parseFloat(it.precio_unitario);
      const venc = /^\d{4}-\d{2}-\d{2}$/.test(it.fecha_vencimiento || '') ? it.fecha_vencimiento : null;
      const lote = txt(it.lote, 50);
      if (!id)                                   return error(`Ítem ${i + 1}: selecciona un producto del inventario.`);
      if (!Number.isFinite(cant) || cant <= 0)   return error(`Ítem ${i + 1}: la cantidad debe ser mayor a 0.`);
      if (!Number.isFinite(pu) || pu < 0)        return error(`Ítem ${i + 1}: precio unitario inválido.`);
      items.push({ id, cant: r2(cant), pu: r4(pu), venc, lote });
    }

    // Comprobante repetido (mismo proveedor + tipo + serie + número)
    const [dup] = await req.db.query(
      `SELECT id FROM compras
       WHERE tipo_comprobante = ? AND COALESCE(serie,'') = ? AND numero = ?
         AND ${provRuc ? 'proveedor_ruc = ?' : 'proveedor_nombre = ?'}`,
      [tipo, serie || '', numero, provRuc || provNombre]
    );
    if (dup) return res.status(409).json({
      success: false, code: 'COMPRA_DUPLICADA', data: { id: dup.id },
      message: `Ese comprobante (${serie ? serie + '-' : ''}${numero}) de este proveedor ya fue registrado.`,
    });

    const [cfg] = await req.db.query('SELECT igv_porcentaje FROM empresa_config LIMIT 1');
    const igvPct = cfg?.igv_porcentaje != null ? parseFloat(cfg.igv_porcentaje) : 18;
    const factorIgv = 1 + igvPct / 100;

    const conLotes = await lotes.conLotes(req);   // v31: cada compra con lote/vencimiento crea (o suma a) su lote
    const resultado = await req.db.withTransaction(async (conn) => {
      const q = async (sql, p) => (await conn.execute(sql, p))[0];

      // Bloquea los productos para que el stock y el promedio no se pisen con otra operación
      const ids  = [...new Set(items.map(i => i.id))];
      const prods = await q(
        `SELECT id, nombre, cantidad, precio_compra, sede_id, unidad, lote,
                DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento
         FROM inventario WHERE id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids
      );
      const porId = Object.fromEntries(prods.map(p => [p.id, p]));

      let sedeId = null;
      for (const it of items) {
        const p = porId[it.id];
        if (!p) throw Object.assign(new Error('Uno de los productos ya no existe en el inventario.'), { status: 422 });
        exigirAcceso(req, p.sede_id);
        if (p.sede_id) {
          if (sedeId && sedeId !== p.sede_id)
            throw Object.assign(new Error('Todos los productos de una compra deben ser de la misma sede.'), { status: 422 });
          sedeId = p.sede_id;
        }
      }
      if (!sedeId) sedeId = req.sede?.activa || null;

      // Totales del comprobante
      const bruto = r2(items.reduce((a, it) => a + it.cant * it.pu, 0));
      let subtotal, igv, total;
      if (modoIgv === 'sin_igv')      { subtotal = bruto; igv = r2(bruto * igvPct / 100); total = r2(subtotal + igv); }
      else if (modoIgv === 'con_igv') { total = bruto; subtotal = r2(bruto / factorIgv); igv = r2(total - subtotal); }
      else                            { subtotal = bruto; igv = 0; total = bruto; }

      // El pago inicial se valida contra el total ya calculado
      const pago = pagoIn ? (() => {
        try { return validarPago(req, pagoIn, total); }
        catch (e) { throw err422('Pago: ' + e.message); }
      })() : null;

      const [r] = conPagos
        ? await conn.execute(
          `INSERT INTO compras (sede_id, tipo_comprobante, serie, numero, fecha_emision, proveedor_ruc,
             proveedor_nombre, modo_igv, igv_porcentaje, subtotal, igv, total, observaciones,
             condicion_pago, fecha_limite_pago, registrado_por_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [sedeId, tipo, serie, numero, fecha, provRuc, provNombre, modoIgv, igvPct,
           subtotal, igv, total, obs, condicion, fechaLimite, req.user.id])
        : await conn.execute(
          `INSERT INTO compras (sede_id, tipo_comprobante, serie, numero, fecha_emision, proveedor_ruc,
             proveedor_nombre, modo_igv, igv_porcentaje, subtotal, igv, total, observaciones, registrado_por_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [sedeId, tipo, serie, numero, fecha, provRuc, provNombre, modoIgv, igvPct,
           subtotal, igv, total, obs, req.user.id]);
      const compraId = r.insertId;

      const actualizados = [];
      for (const it of items) {
        const p = porId[it.id];
        const stockAnt = parseFloat(p.cantidad) || 0;
        const costoAnt = parseFloat(p.precio_compra) || 0;
        const costoUnit = modoIgv === 'sin_igv' ? it.pu * factorIgv : it.pu;   // costo con IGV

        // Promedio ponderado. Si no había stock (o no tenía costo) el costo es el de esta compra.
        const base = Math.max(stockAnt, 0);
        const costoProm = (base > 0 && costoAnt > 0)
          ? (base * costoAnt + it.cant * costoUnit) / (base + it.cant)
          : costoUnit;

        // Vencimiento y lote van juntos: si el stock previo vence antes, se conserva esa fecha
        // y su lote (la alerta de vencimiento sigue siendo válida).
        const ant = p.fecha_vencimiento || null;
        const conservaAnterior = !!(it.venc && stockAnt > 0 && ant && ant < it.venc);
        let venc = it.venc ? (conservaAnterior ? ant : it.venc) : ant;
        let lote = (it.lote && !conservaAnterior) ? it.lote : (p.lote || null);

        const nuevoStock = r2(stockAnt + it.cant);
        await conn.execute(
          `UPDATE inventario SET cantidad = ?, precio_compra = ?, proveedor = ?, fecha_vencimiento = ?, lote = ?,
             updated_at = NOW()
           WHERE id = ?`,
          [nuevoStock, r2(costoProm), provNombre.slice(0, 150), venc || null, lote, it.id]
        );
        await conn.execute(
          `INSERT INTO compras_detalle (compra_id, inventario_id, descripcion, cantidad, precio_unitario,
             costo_unitario, subtotal, lote, fecha_vencimiento, stock_anterior, costo_anterior, costo_promedio)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [compraId, it.id, p.nombre, it.cant, it.pu, r4(costoUnit), r2(it.cant * it.pu), it.lote, it.venc,
           r2(stockAnt), r2(costoAnt), r2(costoProm)]
        );
        if (conLotes) {
          // El producto pasa a mostrar el lote que vence antes (ya no hace falta "conservar" a mano)
          await lotes.agregarLote(conn, it.id, { lote: it.lote, fecha_vencimiento: it.venc, cantidad: it.cant, compra_id: compraId });
          await lotes.refrescar(conn, it.id);
          const [[act]] = await conn.execute(
            "SELECT lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fv FROM inventario WHERE id = ?", [it.id]);
          if (act) { venc = act.fv; lote = act.lote; }
        }

        // Si el mismo producto aparece en dos líneas, la segunda parte del resultado de la primera
        p.cantidad = nuevoStock; p.precio_compra = r2(costoProm); p.fecha_vencimiento = venc; p.lote = lote;
        actualizados.push({ id: p.id, nombre: p.nombre, cantidad: nuevoStock, unidad: p.unidad,
                            costo_anterior: r2(costoAnt), costo_promedio: r2(costoProm) });
      }
      // Pago inicial (contado, o adelanto de un crédito): se registra como gasto
      let estadoPago = conPagos ? 'pendiente' : null;
      if (pago) {
        await registrarPago(qConn(conn), req, { id: compraId, sede_id: sedeId, tipo_comprobante: tipo, serie, numero,
                                                 proveedor_nombre: provNombre }, pago);
        estadoPago = pago.monto >= total - 0.005 ? 'pagado' : 'parcial';
      } else if (conPagos && total <= 0) {
        estadoPago = 'pagado';
        await conn.execute("UPDATE compras SET estado_pago = 'pagado' WHERE id = ?", [compraId]);
      }
      return { id: compraId, subtotal, igv, total, productos: actualizados,
               estado_pago: estadoPago, pagado: pago ? pago.monto : 0 };
    });

    // Un aviso por producto (si vino en varias líneas, con el estado final)
    const finales = new Map(resultado.productos.map(p => [p.id, p]));
    for (const p of finales.values()) {
      const payload = { id: p.id, nombre: p.nombre, cantidad: p.cantidad, unidad: p.unidad };
      emitirSala(req, 'sala:admin', 'inventario:actualizado', payload);
      emitirSala(req, 'sala:veterinarios', 'inventario:actualizado', payload);
      emitirSala(req, 'sala:recepcionistas', 'inventario:actualizado', payload);
    }

    return res.status(201).json({
      success: true,
      message: `✅ Compra registrada: ${items.length} ítem${items.length > 1 ? 's' : ''} ingresados al inventario.` +
               (resultado.estado_pago === 'pagado' && resultado.pagado ? ' Pago registrado en Gastos.'
                : resultado.estado_pago === 'parcial' ? ` Adelanto de S/ ${resultado.pagado.toFixed(2)} registrado en Gastos.`
                : resultado.estado_pago === 'pendiente' ? ' Queda pendiente de pago.' : ''),
      data: resultado,
    });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return sinMigracion(res);
    if (err.status === 422) return res.status(422).json({ success: false, message: err.message });
    next(err);
  }
});

// ── POST /api/v1/inventario/compras/:id/pagos ─────────────────────
// Registra un pago (total o parcial) de la compra: crea un gasto "Pago a proveedores".
// Body: { monto, fecha, metodo_pago, operacion? }
router.post('/:id/pagos', requirePermiso('compras.pagar'),
  auditMiddleware('compras:pago_registrado', 'compras'), async (req, res, next) => {
  try {
    if (!(await tienePagos(req))) return sinMigracionPagos(res);
    const id = parseInt(req.params.id, 10);

    const r = await req.db.withTransaction(async (conn) => {
      const q = qConn(conn);
      const [compra] = await q(
        `SELECT id, sede_id, tipo_comprobante, serie, numero, proveedor_nombre, total, monto_pagado, estado_pago
         FROM compras WHERE id = ? FOR UPDATE`, [id]);
      if (!compra) throw Object.assign(new Error('Compra no encontrada.'), { status: 404 });
      exigirAcceso(req, compra.sede_id);
      const saldo = saldoDe(compra);
      if (saldo <= 0) throw err422('Esta compra ya está pagada.');

      const pago = validarPago(req, req.body, saldo);
      const gastoId = await registrarPago(q, req, compra, pago);
      const [act] = await q('SELECT total, monto_pagado, estado_pago FROM compras WHERE id = ?', [id]);
      return { gasto_id: gastoId, monto: pago.monto, estado_pago: act.estado_pago,
               monto_pagado: Number(act.monto_pagado), saldo: saldoDe(act) };
    });

    return res.status(201).json({
      success: true,
      message: r.saldo > 0
        ? `✅ Pago de S/ ${r.monto.toFixed(2)} registrado. Saldo pendiente: S/ ${r.saldo.toFixed(2)}.`
        : `✅ Pago de S/ ${r.monto.toFixed(2)} registrado. La compra quedó pagada.`,
      data: r,
    });
  } catch (err) {
    if (err.status === 404) return res.status(404).json({ success: false, message: err.message });
    if (err.status === 422) return res.status(422).json({ success: false, message: err.message });
    next(err);
  }
});

module.exports = router;
