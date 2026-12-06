'use strict';

/**
 * Pagos de compras de inventario (migración v28).
 *
 * Cada pago al proveedor es un GASTO con gastos.compra_id: así cae en su fecha real,
 * con su método de pago, en el cierre de caja y en el reporte de gastos.
 *
 *   compras.monto_pagado = pagado_externo + SUM(gastos vigentes de la compra)
 *   compras.estado_pago  = pagado (saldo 0) · parcial · pendiente
 *
 * pagado_externo: lo pagado fuera del sistema (las compras anteriores a v28 quedan pagadas así).
 * Anular un gasto de pago vuelve a subir el saldo de su compra (recalcularPagoCompra).
 *
 * Las funciones reciben `q(sql, params) → rows` (req.db.query o qConn(conn) en una transacción).
 */

const { METODOS_PAGO, hoyTenant, cajaCerradaDelDia, gastosAfectanCaja } = require('./gastos.service');

const FECHA_RE  = /^\d{4}-\d{2}-\d{2}$/;
const TOLERANCIA = 0.005;                       // medio céntimo: redondeos
const CATEGORIA_PAGOS = 'Pago a proveedores';   // tipo de gasto de los pagos (sembrado en v21/v28)
const TIPO_DOC = { factura: 'Factura', boleta: 'Boleta', nota_venta: 'Nota de venta', guia: 'Guía', otro: 'Comprobante' };

const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const err422 = msg => Object.assign(new Error(msg), { status: 422 });
const limpiar = (v, max) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

/** Saldo pendiente de una compra (nunca negativo) */
function saldoDe(compra) {
  return Math.max(0, r2((parseFloat(compra.total) || 0) - (parseFloat(compra.monto_pagado) || 0)));
}

/**
 * Valida un pago { monto, fecha, metodo_pago, operacion }. `saldo` = lo que falta pagar.
 * Devuelve el pago normalizado o lanza 422.
 */
function validarPago(req, body, saldo) {
  const b      = body || {};
  const monto  = r2(parseFloat(b.monto));
  const fecha  = String(b.fecha || '').slice(0, 10);
  const metodo = String(b.metodo_pago || 'efectivo');

  if (!(monto > 0))                    throw err422('El monto del pago debe ser mayor a cero.');
  if (monto > saldo + TOLERANCIA)      throw err422(`El pago (S/ ${monto.toFixed(2)}) supera el saldo pendiente (S/ ${saldo.toFixed(2)}).`);
  if (!FECHA_RE.test(fecha))           throw err422('Ingresa la fecha del pago.');
  if (fecha > hoyTenant(req))          throw err422('La fecha del pago no puede ser futura.');
  if (!METODOS_PAGO.includes(metodo))  throw err422('Método de pago inválido.');

  return { monto: Math.min(monto, saldo), fecha, metodo_pago: metodo, operacion: limpiar(b.operacion, 40) };
}

/** id del tipo de gasto "Pago a proveedores" (lo crea si la clínica lo borró) */
async function categoriaPagos(q) {
  let [c] = await q('SELECT id FROM gastos_categorias WHERE nombre = ? LIMIT 1', [CATEGORIA_PAGOS]);
  if (c) return c.id;
  await q("INSERT IGNORE INTO gastos_categorias (nombre, icono, color, orden) VALUES (?, '📦', '#1d4ed8', 2)", [CATEGORIA_PAGOS]);
  [c] = await q('SELECT id FROM gastos_categorias WHERE nombre = ? LIMIT 1', [CATEGORIA_PAGOS]);
  return c.id;
}

/** Recalcula monto_pagado y estado_pago de la compra a partir de sus pagos vigentes */
async function recalcularPagoCompra(q, compraId) {
  await q(
    `UPDATE compras c
        SET c.monto_pagado = LEAST(c.total, c.pagado_externo + (
              SELECT COALESCE(SUM(g.monto), 0) FROM gastos g WHERE g.compra_id = c.id AND g.anulado = 0)),
            c.estado_pago = CASE
              WHEN c.monto_pagado >= c.total - ${TOLERANCIA} THEN 'pagado'
              WHEN c.monto_pagado > 0 THEN 'parcial'
              ELSE 'pendiente' END
      WHERE c.id = ?`, [compraId]);
}

/**
 * Registra un pago (ya validado) de la compra como gasto y recalcula la compra.
 * compra: { id, sede_id, tipo_comprobante, serie, numero, proveedor_nombre }
 */
async function registrarPago(q, req, compra, pago) {
  if (await gastosAfectanCaja(q) && await cajaCerradaDelDia(q, { fecha: pago.fecha, sedeId: compra.sede_id }))
    throw err422(`La caja del ${pago.fecha.split('-').reverse().join('/')} ya está cerrada. Registra el pago con otra fecha.`);

  const doc  = (compra.serie ? compra.serie + '-' : '') + compra.numero;
  const desc = `Pago ${TIPO_DOC[compra.tipo_comprobante] || 'Comprobante'} ${doc} — ${compra.proveedor_nombre}` +
               (pago.operacion ? ` · Op. ${pago.operacion}` : '');
  const categoriaId = await categoriaPagos(q);

  const r = await q(
    `INSERT INTO gastos (fecha, sede_id, categoria_id, descripcion, monto, metodo_pago,
                         proveedor, comprobante, compra_id, registrado_por_id)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [pago.fecha, compra.sede_id || null, categoriaId, desc.slice(0, 255), pago.monto, pago.metodo_pago,
     String(compra.proveedor_nombre || '').slice(0, 120) || null, doc.slice(0, 60), compra.id, req.user.id]
  );
  await recalcularPagoCompra(q, compra.id);
  return r.insertId;
}

module.exports = { saldoDe, validarPago, registrarPago, recalcularPagoCompra, categoriaPagos, TOLERANCIA };
