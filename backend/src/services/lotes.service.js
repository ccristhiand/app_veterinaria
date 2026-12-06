'use strict';

/**
 * Lotes de inventario y salida FEFO (migración v31).
 *
 * · inventario.cantidad sigue siendo el stock total del producto (en su sede).
 * · inventario_lotes desglosa ese stock por lote / vencimiento. Lo que no está en
 *   ningún lote es stock "sin lote" (ingresos sin dato, ajustes hacia arriba…).
 * · Venta (FEFO): sale primero del lote NO vencido que vence antes; los vencidos solo si
 *   no queda otro; lo "sin lote", al final. Lo que salió de cada lote queda en
 *   factura_item_lotes para devolverlo al mismo lote si se anula el comprobante.
 * · Bajadas de stock sin venta (ajuste): se descuenta igual, empezando por lo que vence antes.
 * · inventario.fecha_vencimiento / lote = el lote con stock que vence antes (vencido o no),
 *   así alertas, filtros y el Excel siguen funcionando igual.
 *
 * Funciona con una conexión de transacción (conn.execute → [filas]) o con req.db (query → filas).
 */
const { tablaExiste } = require('./esquema.service');

const ex = async (c, sql, p = []) => (c.execute ? (await c.execute(sql, p))[0] : c.query(sql, p));
const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
const normLote = v => String(v ?? '').trim().slice(0, 50) || null;
/** 'YYYY-MM-DD' de una fecha que existe (2027-02-30 no); si no, null. */
const normFecha = v => {
  const t = String(v || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(t + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
};

/** ¿La clínica ya tiene la v31? */
const conLotes = req => tablaExiste(req, 'inventario_lotes');

/** Suma cantidad a un lote (mismo número + misma fecha) o lo crea. Sin lote ni fecha → queda "sin lote". */
async function agregarLote(c, invId, { lote, fecha_vencimiento, cantidad, compra_id = null }) {
  const cant = r2(cantidad);
  const l = normLote(lote), f = normFecha(fecha_vencimiento);
  if (!(cant > 0) || (!l && !f)) return null;
  const [previo] = await ex(c,
    `SELECT id FROM inventario_lotes
      WHERE inventario_id = ? AND lote <=> ? AND fecha_vencimiento <=> ?
      ORDER BY id LIMIT 1 FOR UPDATE`, [invId, l, f]);
  if (previo) {
    await ex(c, 'UPDATE inventario_lotes SET cantidad = cantidad + ? WHERE id = ?', [cant, previo.id]);
    return previo.id;
  }
  const ins = await ex(c,
    `INSERT INTO inventario_lotes (inventario_id, lote, fecha_vencimiento, cantidad, compra_id)
     VALUES (?,?,?,?,?)`, [invId, l, f, cant, compra_id]);
  return ins.insertId;
}

/**
 * Descuenta `cantidad` de los lotes. modo 'venta': no vencidos primero (FEFO), luego vencidos.
 * modo 'ajuste': por fecha, vencidos incluidos (lo que se da de baja suele ser lo más viejo).
 * Devuelve [{ lote_id, cantidad }] de lo que salió de lotes (el resto salió de "sin lote").
 */
async function descontar(c, invId, cantidad, modo = 'venta') {
  let falta = r2(cantidad);
  if (!(falta > 0)) return [];
  const orden = modo === 'venta'
    ? `(fecha_vencimiento IS NOT NULL AND fecha_vencimiento < CURDATE()) ASC,
       fecha_vencimiento IS NULL ASC, fecha_vencimiento ASC, id ASC`
    : 'fecha_vencimiento IS NULL ASC, fecha_vencimiento ASC, id ASC';
  const lotes = await ex(c,
    `SELECT id, cantidad FROM inventario_lotes
      WHERE inventario_id = ? AND cantidad > 0 ORDER BY ${orden} FOR UPDATE`, [invId]);
  const salidas = [];
  for (const l of lotes) {
    if (!(falta > 0)) break;
    const toma = Math.min(falta, r2(l.cantidad));
    await ex(c, 'UPDATE inventario_lotes SET cantidad = cantidad - ? WHERE id = ?', [toma, l.id]);
    salidas.push({ lote_id: l.id, cantidad: r2(toma) });
    falta = r2(falta - toma);
  }
  return salidas;
}

/**
 * Venta: descuenta FEFO y anota de qué lotes salió.
 * Si el stock "sin lote" alcanza, igual se toma primero de los lotes (FEFO real).
 */
async function salidaVenta(c, invId, cantidad, facturaItemId) {
  const salidas = await descontar(c, invId, cantidad, 'venta');
  for (const s of salidas)
    await ex(c, 'INSERT INTO factura_item_lotes (factura_item_id, lote_id, cantidad) VALUES (?,?,?)',
      [facturaItemId, s.lote_id, s.cantidad]);
  await cuadrar(c, invId);
  return salidas;
}

/** Anulación / nota de crédito: devuelve al mismo lote lo que salió de él (una sola vez). */
async function devolverVenta(c, facturaItemId, invId) {
  const salidas = await ex(c,
    'SELECT id, lote_id, cantidad FROM factura_item_lotes WHERE factura_item_id = ?', [facturaItemId]);
  for (const s of salidas) {
    await ex(c, 'UPDATE inventario_lotes SET cantidad = cantidad + ? WHERE id = ? AND inventario_id = ?',
      [r2(s.cantidad), s.lote_id, invId]);
  }
  if (salidas.length) await ex(c, 'DELETE FROM factura_item_lotes WHERE factura_item_id = ?', [facturaItemId]);
  await cuadrar(c, invId);
}

/**
 * Tras cambiar inventario.cantidad por otra vía: si los lotes suman más que el stock,
 * se recorta lo que sobra (empezando por lo que vence antes). Luego refresca el producto.
 */
async function cuadrar(c, invId) {
  const [inv] = await ex(c, 'SELECT cantidad FROM inventario WHERE id = ? FOR UPDATE', [invId]);
  if (!inv) return;
  const [s] = await ex(c,
    'SELECT COALESCE(SUM(cantidad),0) AS total FROM inventario_lotes WHERE inventario_id = ? AND cantidad > 0', [invId]);
  const sobra = r2(r2(s.total) - r2(inv.cantidad));
  if (sobra > 0) await descontar(c, invId, sobra, 'ajuste');
  await refrescar(c, invId);
}

/** inventario.fecha_vencimiento / lote = el lote con stock que vence antes. */
async function refrescar(c, invId) {
  const [l] = await ex(c,
    `SELECT lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fv FROM inventario_lotes
      WHERE inventario_id = ? AND cantidad > 0
      ORDER BY fecha_vencimiento IS NULL ASC, fecha_vencimiento ASC, id ASC LIMIT 1`, [invId]);
  if (l) {
    await ex(c, 'UPDATE inventario SET fecha_vencimiento = ?, lote = ? WHERE id = ?', [l.fv, l.lote, invId]);
    return;
  }
  // Tuvo lotes y ya no les queda stock: el producto deja de mostrar un vencimiento
  const [hubo] = await ex(c, 'SELECT 1 AS si FROM inventario_lotes WHERE inventario_id = ? LIMIT 1', [invId]);
  if (hubo) await ex(c, 'UPDATE inventario SET fecha_vencimiento = NULL, lote = NULL WHERE id = ?', [invId]);
}

/**
 * Productos recién creados/importados: su lote y vencimiento cubren todo su stock.
 * ids: lista de inventario.id (solo los que aún no tienen lotes).
 */
async function sembrar(c, ids) {
  if (!ids?.length) return;
  for (let i = 0; i < ids.length; i += 500) {
    const parte = ids.slice(i, i + 500);
    await ex(c,
      `INSERT INTO inventario_lotes (inventario_id, lote, fecha_vencimiento, cantidad)
       SELECT i.id, i.lote, i.fecha_vencimiento, i.cantidad FROM inventario i
        WHERE i.id IN (${parte.map(() => '?').join(',')})
          AND i.cantidad > 0 AND (i.lote IS NOT NULL OR i.fecha_vencimiento IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM inventario_lotes l WHERE l.inventario_id = i.id)`, parte);
  }
}

/**
 * Edición del producto (formulario con un solo "lote / vencimiento"):
 *  · sin lotes con stock → ese lote/fecha pasa a cubrir todo el stock
 *  · un solo lote → se corrige ese lote
 *  · varios lotes → no se toca (se gestionan en "Lotes"); devuelve false
 */
async function editarLoteUnico(c, invId, { lote, fecha_vencimiento }) {
  const l = normLote(lote), f = normFecha(fecha_vencimiento);
  const filas = await ex(c,
    'SELECT id, lote, DATE_FORMAT(fecha_vencimiento, \'%Y-%m-%d\') AS fv FROM inventario_lotes WHERE inventario_id = ? AND cantidad > 0 FOR UPDATE', [invId]);
  if (filas.length > 1) return false;
  if (filas.length === 1) {
    if (filas[0].lote === l && filas[0].fv === f) return true;
    if (!l && !f) {   // se borró el dato: ese stock pasa a "sin lote"
      await ex(c, 'UPDATE inventario_lotes SET cantidad = 0 WHERE id = ?', [filas[0].id]);
    } else {
      await ex(c, 'UPDATE inventario_lotes SET lote = ?, fecha_vencimiento = ? WHERE id = ?', [l, f, filas[0].id]);
    }
    return true;
  }
  const [inv] = await ex(c, 'SELECT cantidad FROM inventario WHERE id = ?', [invId]);
  if (inv && r2(inv.cantidad) > 0 && (l || f))
    await ex(c, 'INSERT INTO inventario_lotes (inventario_id, lote, fecha_vencimiento, cantidad) VALUES (?,?,?,?)',
      [invId, l, f, r2(inv.cantidad)]);
  return true;
}

/** Lotes con stock de un producto (para la pantalla), más el stock sin lote. */
async function listar(c, invId) {
  const [inv] = await ex(c, 'SELECT cantidad FROM inventario WHERE id = ?', [invId]);
  const lotes = await ex(c,
    `SELECT id, lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento,
            DATEDIFF(fecha_vencimiento, CURDATE()) AS dias_vencimiento, cantidad, compra_id,
            DATE_FORMAT(created_at, '%Y-%m-%d') AS ingreso
       FROM inventario_lotes
      WHERE inventario_id = ? AND cantidad > 0
      ORDER BY fecha_vencimiento IS NULL ASC, fecha_vencimiento ASC, id ASC`, [invId]);
  const enLotes = r2(lotes.reduce((a, l) => a + r2(l.cantidad), 0));
  return { total: r2(inv?.cantidad), en_lotes: enLotes, sin_lote: Math.max(0, r2(r2(inv?.cantidad) - enLotes)), lotes };
}

/**
 * Columnas para búsquedas de venta: el lote que se venderá (no vencido más próximo)
 * y cuánto hay vencido. Alias del producto: `alias`.
 */
const COLS_VENTA = alias => `,
  (SELECT DATE_FORMAT(MIN(l.fecha_vencimiento), '%Y-%m-%d') FROM inventario_lotes l
    WHERE l.inventario_id = ${alias}.id AND l.cantidad > 0 AND l.fecha_vencimiento >= CURDATE()) AS venc_venta,
  (SELECT l.lote FROM inventario_lotes l
    WHERE l.inventario_id = ${alias}.id AND l.cantidad > 0
      AND (l.fecha_vencimiento IS NULL OR l.fecha_vencimiento >= CURDATE())
    ORDER BY l.fecha_vencimiento IS NULL ASC, l.fecha_vencimiento ASC, l.id ASC LIMIT 1) AS lote_venta,
  (SELECT COALESCE(SUM(l.cantidad),0) FROM inventario_lotes l
    WHERE l.inventario_id = ${alias}.id AND l.cantidad > 0 AND l.fecha_vencimiento < CURDATE()) AS cant_vencida,
  (SELECT COUNT(*) FROM inventario_lotes l WHERE l.inventario_id = ${alias}.id AND l.cantidad > 0) AS n_lotes`;

module.exports = {
  conLotes, agregarLote, descontar, salidaVenta, devolverVenta, cuadrar, refrescar,
  sembrar, editarLoteUnico, listar, COLS_VENTA, normLote, normFecha,
};
