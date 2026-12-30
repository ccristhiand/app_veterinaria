'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { emitirSala } = require('../sockets/emitir');

const { filtroSede, sedeEscritura, sedeDestino, exigirAcceso } = require('../services/sede.service');
const lotes = require('../services/lotes.service');
const { ocultarTerminados } = require('../services/terminados.service');

const router = Router();
router.use(authenticate);

/** WHERE de la lista según los filtros de la pantalla (lo usan la lista y el Excel). */
function filtrosLista(req) {
  const { categoria, bajo, search, vencimiento, existencias } = req.query;
  let where  = 'WHERE 1=1';
  const params = [];

  const fs = filtroSede(req, 'i.sede_id');
  where += ` ${fs.sql}`; params.push(...fs.params);
  if (categoria)    { where += ' AND i.categoria = ?';             params.push(categoria); }
  if (bajo === '1') { where += ' AND i.cantidad < i.stock_minimo'; }
  if (search)       { where += ' AND i.nombre LIKE ?';             params.push(`%${search}%`); }

  // Filtro por vencimiento
  if (vencimiento === 'vencidos') {
    where += ' AND i.fecha_vencimiento IS NOT NULL AND i.fecha_vencimiento < CURDATE()';
  } else if (vencimiento === 'proximo') {
    where += ' AND i.fecha_vencimiento IS NOT NULL AND i.fecha_vencimiento >= CURDATE() AND i.fecha_vencimiento <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)';
  } else if (vencimiento === 'sin') {
    where += ' AND i.fecha_vencimiento IS NULL';
  }
  // Existencias: 'con' = con stock · 'sin' = agotados · nada = todos
  const sinExistencias = where;
  const condExistencias = existencias === 'con' ? 'i.cantidad > 0'
    : existencias === 'sin' ? 'i.cantidad <= 0' : null;
  if (condExistencias) where += ` AND ${condExistencias}`;
  return { where, params, sinExistencias, condExistencias };
}

// ── GET /api/v1/inventario ────────────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const { page = 1, limit = 50 } = req.query;
    const limitN  = Math.min(parseInt(limit) || 50, 500);
    const offsetN = (Math.max(parseInt(page) || 1, 1) - 1) * limitN;
    let { where, params, sinExistencias, condExistencias } = filtrosLista(req);
    // v33: con el check de la clínica, la búsqueda para vender (?venta=1) no trae los "Terminados" (stock 0)
    const ocultar = await ocultarTerminados(req);
    if (ocultar && req.query.venta === '1') where += ' AND i.cantidad > 0';

    const [{ total }] = await req.db.query(
      `SELECT COUNT(*) AS total FROM inventario i ${where}`, params
    );

    // v31: lote que se venderá (FEFO) y stock vencido; ?orden=vencimiento → lo que vence antes primero
    const conLotes = await lotes.conLotes(req);
    const colsLotes = conLotes ? lotes.COLS_VENTA('i') : '';
    const orden = req.query.orden === 'vencimiento'
      ? (conLotes
          ? 'i.cantidad > 0 DESC, venc_venta IS NULL ASC, venc_venta ASC, i.nombre ASC'
          : 'i.cantidad > 0 DESC, (i.fecha_vencimiento IS NULL OR i.fecha_vencimiento < CURDATE()) ASC, i.fecha_vencimiento ASC, i.nombre ASC')
      : 'i.nombre ASC';
    const rows = await req.db.query(
      `SELECT i.*, s.nombre AS sede_nombre${colsLotes},
              -- Ganancia por unidad
              CASE WHEN i.precio_unitario > 0 AND i.precio_compra > 0
                   THEN ROUND(i.precio_unitario - i.precio_compra, 2)
                   ELSE NULL END AS ganancia_unit,
              -- Margen %
              CASE WHEN i.precio_unitario > 0 AND i.precio_compra > 0
                   THEN ROUND((i.precio_unitario - i.precio_compra) / i.precio_unitario * 100, 2)
                   ELSE NULL END AS margen_pct
       FROM inventario i
       LEFT JOIN sedes s ON s.id = i.sede_id
       ${where}
       ORDER BY ${orden}
       LIMIT ${limitN} OFFSET ${offsetN}`,
      params
    );

    // ?resumen=1 (pantalla Inventario): tarjetas de TODO lo filtrado, no solo de la página visible.
    // Stock bajo y agotados se cuentan aunque el filtro de existencias los esté ocultando.
    let resumen;
    if (req.query.resumen === '1') {
      const cond = condExistencias || '1=1';
      const [r] = await req.db.query(
        `SELECT COALESCE(SUM(i.cantidad < i.stock_minimo),0) AS bajo,
                COALESCE(SUM(i.cantidad <= 0),0) AS agotados,
                COALESCE(SUM(i.categoria = 'medicamento' AND ${cond}),0) AS medicamentos,
                COALESCE(SUM(i.categoria = 'vacuna' AND ${cond}),0) AS vacunas
           FROM inventario i ${sinExistencias}`, params);
      resumen = { bajo: +r.bajo, agotados: +r.agotados, medicamentos: +r.medicamentos, vacunas: +r.vacunas };
    }

    return res.json({
      success: true,
      data   : rows,
      meta   : { resumen, total, page: parseInt(page)||1, limit: limitN, pages: Math.ceil(total/limitN), ocultar_terminados: ocultar },
    });
  } catch (err) { next(err); }
});

// ── GET /api/v1/inventario/exportar ───────────────────────────────
// Todo el inventario (sin paginar) con los mismos filtros de la lista, para el Excel.
router.get('/exportar', requirePermiso('inventario.exportar'), async (req, res, next) => {
  try {
    const { where, params } = filtrosLista(req);
    const rows = await req.db.query(
      `SELECT i.id, i.codigo_barras, i.nombre, i.categoria, i.descripcion, i.cantidad, i.unidad,
              i.stock_minimo, i.precio_compra, i.precio_unitario, i.proveedor, i.lote,
              DATE_FORMAT(i.fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento,
              DATEDIFF(i.fecha_vencimiento, CURDATE()) AS dias_vencimiento,
              DATE_FORMAT(i.updated_at, '%Y-%m-%d') AS actualizado,
              s.nombre AS sede_nombre
       FROM inventario i
       LEFT JOIN sedes s ON s.id = i.sede_id
       ${where}
       ORDER BY s.nombre, i.nombre ASC`,
      params
    );
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── GET /api/v1/inventario/alertas-vencimiento ────────────────────
// Para el dashboard: cuántos vencidos y por vencer
router.get('/alertas-vencimiento', async (req, res, next) => {
  try {
    const { sql: sf, params: p } = filtroSede(req, 'sede_id');

    const [vencidos] = await req.db.query(
      `SELECT COUNT(*) AS total FROM inventario
       WHERE fecha_vencimiento IS NOT NULL
         AND fecha_vencimiento < CURDATE()
         AND cantidad > 0 ${sf}`, p
    );
    const [proximos] = await req.db.query(
      `SELECT COUNT(*) AS total FROM inventario
       WHERE fecha_vencimiento IS NOT NULL
         AND fecha_vencimiento >= CURDATE()
         AND fecha_vencimiento <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
         AND cantidad > 0 ${sf}`, p
    );

    // Top 5 más urgentes
    const urgentes = await req.db.query(
      `SELECT id, nombre, cantidad, unidad, fecha_vencimiento,
              DATEDIFF(fecha_vencimiento, CURDATE()) AS dias_restantes
       FROM inventario
       WHERE fecha_vencimiento IS NOT NULL
         AND fecha_vencimiento >= CURDATE()
         AND fecha_vencimiento <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
         AND cantidad > 0 ${sf}
       ORDER BY fecha_vencimiento ASC
       LIMIT 5`, p
    );

    return res.json({
      success: true,
      data: {
        vencidos : parseInt(vencidos.total),
        proximos : parseInt(proximos.total),
        urgentes,
      },
    });
  } catch (err) { next(err); }
});

// ── GET /api/v1/inventario/:id ────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const [row] = await req.db.query(
      `SELECT i.*, s.nombre AS sede_nombre,
              CASE WHEN i.precio_unitario > 0 AND i.precio_compra > 0
                   THEN ROUND(i.precio_unitario - i.precio_compra, 2) ELSE NULL END AS ganancia_unit,
              CASE WHEN i.precio_unitario > 0 AND i.precio_compra > 0
                   THEN ROUND((i.precio_unitario - i.precio_compra) / i.precio_unitario * 100, 2) ELSE NULL END AS margen_pct
       FROM inventario i
       LEFT JOIN sedes s ON s.id = i.sede_id
       WHERE i.id = ?`, [req.params.id]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Ítem no encontrado.' });
    exigirAcceso(req, row.sede_id);
    return res.json({ success: true, data: row });
  } catch (err) { next(err); }
});

// ── GET /api/v1/inventario/:id/lotes — desglose por lote (v31) ────
router.get('/:id/lotes', async (req, res, next) => {
  try {
    const [item] = await req.db.query('SELECT id, nombre, unidad, sede_id FROM inventario WHERE id = ?', [req.params.id]);
    if (!item) return res.status(404).json({ success: false, message: 'Ítem no encontrado.' });
    exigirAcceso(req, item.sede_id);
    if (!(await lotes.conLotes(req)))
      return res.json({ success: true, data: null, message: 'La clínica aún no tiene lotes (migración v31).' });
    const d = await lotes.listar(req.db, item.id);
    return res.json({ success: true, data: { ...d, nombre: item.nombre, unidad: item.unidad } });
  } catch (err) { next(err); }
});

// ── POST /api/v1/inventario/bulk ──────────────────────────────────
router.post('/bulk', requirePermiso('inventario.importar'), async (req, res, next) => {
  try {
    const { items = [] } = req.body;
    if (!items.length)       return res.status(422).json({ success: false, message: 'No se enviaron items.' });
    if (items.length > 10000) return res.status(422).json({ success: false, message: 'Máximo 10,000 items.' });

    const sedeId    = sedeEscritura(req);
    const catValidas = ['medicamento','vacuna','insumo','alimento','accesorio','otro'];
    const validos = []; const errores = [];

    items.forEach((item, idx) => {
      const nombre = String(item.nombre || '').trim();
      if (!nombre) { errores.push(`Fila ${idx+2}: nombre vacío`); return; }
      validos.push([
        nombre,
        catValidas.includes(item.categoria) ? item.categoria : 'otro',
        parseFloat(item.cantidad)        || 0,
        String(item.unidad || 'unidad').trim(),
        parseFloat(item.stock_minimo)    || 5,
        parseFloat(item.precio_unitario) || null,
        parseFloat(item.precio_compra)   || 0,
        String(item.proveedor || '').trim() || null,
        item.fecha_vencimiento || null,
        sedeId,
      ]);
    });

    if (!validos.length) return res.status(422).json({ success: false, message: 'Ningún item válido.', errores });

    const LOTE = 500; let insertados = 0;
    const conLotes = await lotes.conLotes(req);
    for (let i=0; i<validos.length; i+=LOTE) {
      const lote = validos.slice(i, i+LOTE);
      const ins = await req.db.query(
        `INSERT INTO inventario
           (nombre, categoria, cantidad, unidad, stock_minimo,
            precio_unitario, precio_compra, proveedor, fecha_vencimiento, sede_id)
         VALUES ${lote.map(()=>'(?,?,?,?,?,?,?,?,?,?)').join(',')}`,
        lote.flat()
      );
      // Un INSERT de varias filas recibe ids consecutivos desde insertId
      if (conLotes && ins?.insertId) await lotes.sembrar(req.db, lote.map((_, k) => ins.insertId + k));
      insertados += lote.length;
    }

    return res.status(201).json({
      success: true,
      message: `✅ ${insertados} productos importados.`,
      data: { insertados, errores: errores.length, detalles_errores: errores.slice(0,20) },
    });
  } catch (err) { next(err); }
});

// ── POST /api/v1/inventario ───────────────────────────────────────
// ── Campos del Punto de Venta (código de barras / favorito) ───────
// Van en un UPDATE aparte: si la clínica aún no tiene la migración,
// el inventario sigue funcionando y estos campos simplemente se ignoran.
async function guardarCamposPV(db, id, codigo_barras, favorito) {
  if (codigo_barras === undefined && favorito === undefined) return;
  try {
    const sets = [], vals = [];
    if (codigo_barras !== undefined) {
      sets.push('codigo_barras = ?');
      vals.push(String(codigo_barras || '').trim().slice(0, 50) || null);
    }
    if (favorito !== undefined) { sets.push('favorito = ?'); vals.push(favorito ? 1 : 0); }
    await db.query(`UPDATE inventario SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
  } catch (e) {
    if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;
  }
}

// ── Lote (migración v23) ──────────────────────────────────────────
// UPDATE aparte por la misma razón: sin la columna, el resto del ítem se guarda igual.
async function guardarLote(db, id, lote) {
  if (lote === undefined) return;
  try {
    await db.query('UPDATE inventario SET lote = ? WHERE id = ?', [String(lote || '').trim().slice(0, 50) || null, id]);
  } catch (e) {
    if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;
  }
}

router.post('/', requirePermiso('inventario.crear'), auditMiddleware('inventario:creado','inventario'), async (req, res, next) => {
  try {
    const {
      nombre, categoria = 'medicamento', cantidad = 0, unidad = 'unidad',
      stock_minimo = 5, precio_unitario = null, precio_compra = 0,
      proveedor = null, fecha_vencimiento = null, descripcion = null,
      sede_id = null,
      codigo_barras, favorito,          // ← NUEVO: Punto de Venta
      lote,                             // ← v23: lote vigente
    } = req.body;

    if (!nombre?.trim()) return res.status(422).json({ success: false, message: 'Nombre obligatorio.' });

    const sedeId = sedeDestino(req, sede_id);

    const result = await req.db.query(
      `INSERT INTO inventario
         (nombre, categoria, cantidad, unidad, stock_minimo,
          precio_unitario, precio_compra, proveedor, fecha_vencimiento, descripcion, sede_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [nombre.trim(), categoria, parseFloat(cantidad)||0, unidad,
       parseFloat(stock_minimo)||5, precio_unitario||null,
       parseFloat(precio_compra)||0, proveedor||null,
       fecha_vencimiento||null, descripcion||null, sedeId]
    );

    await guardarCamposPV(req.db, result.insertId, codigo_barras, favorito);
    await guardarLote(req.db, result.insertId, lote);
    if (await lotes.conLotes(req)) await lotes.sembrar(req.db, [result.insertId]);   // v31: su primer lote

    if (parseFloat(cantidad) < parseFloat(stock_minimo)) {
      const io = req.app.get('io');
      if (io) emitirSala(req, 'sala:admin', 'notif:stock_minimo', { nombre, cantidad, stock_minimo, unidad });
    }

    return res.status(201).json({ success: true, data: { id: result.insertId }, message: 'Ítem creado.' });
  } catch (err) { next(err); }
});

// ── PUT /api/v1/inventario/:id ────────────────────────────────────
router.put('/:id', requirePermiso('inventario.editar'), auditMiddleware('inventario:actualizado','inventario'), async (req, res, next) => {
  try {
    const {
      nombre, categoria, cantidad, unidad,
      stock_minimo, precio_unitario, precio_compra = 0,
      proveedor, fecha_vencimiento, descripcion, sede_id = null,
      codigo_barras, favorito,          // ← NUEVO: Punto de Venta
      lote,                             // ← v23: lote vigente
    } = req.body;

    if (!nombre?.trim()) return res.status(422).json({ success: false, message: 'Nombre obligatorio.' });

    const [actual] = await req.db.query('SELECT sede_id FROM inventario WHERE id=?', [req.params.id]);
    if (!actual) return res.status(404).json({ success: false, message: 'Ítem no encontrado.' });
    exigirAcceso(req, actual.sede_id);
    const sedeIdPut = sede_id ? sedeDestino(req, sede_id) : (actual.sede_id || sedeEscritura(req));

    await req.db.query(
      `UPDATE inventario SET
         nombre=?, categoria=?, cantidad=?, unidad=?, stock_minimo=?,
         precio_unitario=?, precio_compra=?, proveedor=?,
         fecha_vencimiento=?, descripcion=?, sede_id=?, updated_at=NOW()
       WHERE id=?`,
      [nombre.trim(), categoria||'medicamento',
       parseFloat(cantidad)||0, unidad||'unidad',
       parseFloat(stock_minimo)||5, precio_unitario||null,
       parseFloat(precio_compra)||0, proveedor||null,
       fecha_vencimiento||null, descripcion||null, sedeIdPut, req.params.id]
    );

    await guardarCamposPV(req.db, req.params.id, codigo_barras, favorito);
    await guardarLote(req.db, req.params.id, lote);

    // v31: el lote/vencimiento del formulario corrige el lote único; con varios lotes no se toca
    let variosLotes = false;
    if (await lotes.conLotes(req)) {
      await req.db.withTransaction(async (conn) => {
        const [[act]] = await conn.execute(
          "SELECT lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fv FROM inventario WHERE id = ?", [req.params.id]);
        variosLotes = !(await lotes.editarLoteUnico(conn, req.params.id, { lote: act?.lote, fecha_vencimiento: act?.fv }));
        await lotes.cuadrar(conn, req.params.id);
      });
    }

    const cantF = parseFloat(cantidad)||0;
    const minF  = parseFloat(stock_minimo)||5;
    if (cantF < minF) {
      const io = req.app.get('io');
      if (io) emitirSala(req, 'sala:admin', 'notif:stock_minimo', { nombre, cantidad: cantF, stock_minimo: minF, unidad });
    }

    return res.json({ success: true, message: variosLotes
      ? 'Ítem actualizado. Tiene varios lotes: el lote y vencimiento se cambian en "Lotes".'
      : 'Ítem actualizado.', data: { varios_lotes: variosLotes } });
  } catch (err) { next(err); }
});

// ── PATCH /api/v1/inventario/:id — solo stock ────────────────────
router.patch('/:id', requirePermiso('inventario.ajustar_stock'), auditMiddleware('inventario:actualizado','inventario'), async (req, res, next) => {
  try {
    const { cantidad } = req.body;
    if (cantidad === undefined || cantidad === null)
      return res.status(422).json({ success: false, message: 'cantidad requerida.' });

    const cantF = parseFloat(cantidad);
    if (isNaN(cantF) || cantF < 0)
      return res.status(422).json({ success: false, message: 'Cantidad inválida.' });

    const [item] = await req.db.query(
      'SELECT nombre, stock_minimo, unidad, sede_id FROM inventario WHERE id=?', [req.params.id]
    );
    if (!item) return res.status(404).json({ success: false, message: 'Ítem no encontrado.' });
    exigirAcceso(req, item.sede_id);

    await req.db.query('UPDATE inventario SET cantidad=?, updated_at=NOW() WHERE id=?', [cantF, req.params.id]);
    // v31: si baja, sale de los lotes que vencen antes; si sube, queda "sin lote"
    if (await lotes.conLotes(req)) await req.db.withTransaction(conn => lotes.cuadrar(conn, req.params.id));

    if (cantF < parseFloat(item.stock_minimo)) {
      const io = req.app.get('io');
      if (io) emitirSala(req, 'sala:admin', 'notif:stock_minimo', { nombre: item.nombre, cantidad: cantF, stock_minimo: item.stock_minimo, unidad: item.unidad });
      const admins = await req.db.query("SELECT id FROM usuarios WHERE rol='admin' AND activo=1");
      for (const admin of admins) {
        await req.db.query(
          `INSERT INTO notificaciones (usuario_id, tipo, titulo, mensaje) VALUES (?, 'stock_minimo', '⚠️ Stock bajo', ?)`,
          [admin.id, `${item.nombre} tiene solo ${cantF} ${item.unidad} (mínimo: ${item.stock_minimo})`]
        );
      }
    }

    return res.json({
      success: true, message: '✅ Stock actualizado.',
      data: { id: parseInt(req.params.id), cantidad: cantF, stock_minimo: item.stock_minimo, alerta: cantF < parseFloat(item.stock_minimo) },
    });
  } catch (err) { next(err); }
});

// ── POST /api/v1/inventario/:id/ingreso — solo SUMA stock ────────
// Ingreso de mercadería sin factura: no permite bajar ni corregir el saldo
// (eso es inventario.ajustar_stock). Queda en la auditoría con usuario, fecha y motivo.
router.post('/:id/ingreso', requirePermiso('inventario.ingresar', 'inventario.ajustar_stock'),
  auditMiddleware('inventario:ingreso', 'inventario'), async (req, res, next) => {
  try {
    const cantF = parseFloat(req.body?.cantidad);
    if (isNaN(cantF) || cantF <= 0)
      return res.status(422).json({ success: false, message: 'Ingresa una cantidad mayor a 0.' });
    const motivo = String(req.body?.motivo || '').trim().slice(0, 200);
    const fvTxt = String(req.body?.fecha_vencimiento || '').trim();
    if (fvTxt && !lotes.normFecha(fvTxt))
      return res.status(422).json({ success: false, message: 'Fecha de vencimiento inválida.' });

    const [item] = await req.db.query(
      'SELECT nombre, cantidad, unidad, sede_id FROM inventario WHERE id=?', [req.params.id]
    );
    if (!item) return res.status(404).json({ success: false, message: 'Ítem no encontrado.' });
    exigirAcceso(req, item.sede_id);

    const conLotes = await lotes.conLotes(req);
    await req.db.withTransaction(async (conn) => {
      await conn.execute('UPDATE inventario SET cantidad = cantidad + ?, updated_at=NOW() WHERE id=?', [cantF, req.params.id]);
      if (conLotes) {
        await lotes.agregarLote(conn, req.params.id, { lote: req.body?.lote, fecha_vencimiento: fvTxt, cantidad: cantF });
        await lotes.refrescar(conn, req.params.id);
      } else if (fvTxt || req.body?.lote) {
        // Sin v31: como antes de los lotes, el dato pasa a ser el del producto
        await conn.execute('UPDATE inventario SET fecha_vencimiento = COALESCE(?, fecha_vencimiento) WHERE id = ?', [lotes.normFecha(fvTxt), req.params.id]);
      }
    });
    const [nuevo] = await req.db.query('SELECT cantidad, stock_minimo FROM inventario WHERE id=?', [req.params.id]);

    return res.json({
      success: true,
      message: `✅ Ingreso registrado: +${cantF} ${item.unidad || ''}`.trim(),
      data: { id: parseInt(req.params.id), ingreso: cantF, motivo: motivo || null,
              cantidad: parseFloat(nuevo?.cantidad), stock_minimo: nuevo?.stock_minimo },
    });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/inventario/:id ────────────────────────────────
router.delete('/:id', requirePermiso('inventario.eliminar'), auditMiddleware('inventario:eliminado','inventario'), async (req, res, next) => {
  try {
    const [item] = await req.db.query('SELECT sede_id FROM inventario WHERE id=?', [req.params.id]);
    if (item) exigirAcceso(req, item.sede_id);
    await req.db.query('DELETE FROM inventario WHERE id=?', [req.params.id]);
    return res.json({ success: true, message: 'Ítem eliminado.' });
  } catch (err) { next(err); }
});

module.exports = router;