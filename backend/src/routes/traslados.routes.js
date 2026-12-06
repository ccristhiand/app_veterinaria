'use strict';

/**
 * Traslados de inventario entre sedes (migración v32; usa los lotes de la v31)
 * Base: /api/v1/inventario/traslados   (montado ANTES de /inventario para no chocar con /:id)
 *
 *   GET  /              → lista (enviados y recibidos de las sedes del usuario)
 *   GET  /:id           → detalle; si está por recibir, la homologación propuesta de cada ítem
 *   POST /              → enviar (desde la sede activa): descuenta stock por lotes (FEFO)
 *   POST /:id/recibir   → recibir en la sede de destino: cada ítem entra a un producto de esa sede
 *   POST /:id/anular    → anular un envío aún no recibido: el stock vuelve a origen, a sus lotes
 *
 * Homologación (a qué producto de destino entra cada ítem), en este orden:
 *   1. equivalencia guardada de traslados anteriores
 *   2. mismo código de barras en la sede de destino
 *   3. mismo nombre (pide confirmación)
 *   4. no existe → se crea el producto en destino con los datos del de origen
 * Al recibir se guarda la equivalencia (en ambos sentidos) para la próxima vez.
 */
const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { emitirSala } = require('../sockets/emitir');
const { sedeEscritura, exigirAcceso } = require('../services/sede.service');
const { tablaExiste, columnaExiste } = require('../services/esquema.service');
const { puede } = require('../services/permisos.service');
const lotes = require('../services/lotes.service');

const router = Router();
router.use(authenticate);

const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const txt = (v, n) => String(v ?? '').trim().slice(0, n) || null;

async function exigirMigracion(req, res) {
  if (await tablaExiste(req, 'traslados') && await lotes.conLotes(req)) return true;
  res.status(503).json({ success: false, code: 'SIN_MIGRACION',
    message: 'Los traslados aún no están activados en esta clínica (faltan las migraciones v31 y v32).' });
  return false;
}

/** Sedes que el usuario puede ver: { sql, params } sobre t.sede_origen_id / t.sede_destino_id */
function filtroTraslado(req) {
  const { activa, permitidas, admin } = req.sede;
  if (activa) return { sql: ' AND (t.sede_origen_id = ? OR t.sede_destino_id = ?)', params: [activa, activa] };
  if (admin) return { sql: '', params: [] };
  if (!permitidas.length) return { sql: ' AND 1 = 0', params: [] };
  const m = permitidas.map(() => '?').join(',');
  return { sql: ` AND (t.sede_origen_id IN (${m}) OR t.sede_destino_id IN (${m}))`, params: [...permitidas, ...permitidas] };
}

const SELECT_CAB = `
  SELECT t.*, DATE_FORMAT(t.enviado_at, '%Y-%m-%d %H:%i') AS enviado_txt,
         DATE_FORMAT(t.recibido_at, '%Y-%m-%d %H:%i') AS recibido_txt,
         DATE_FORMAT(t.anulado_at, '%Y-%m-%d %H:%i') AS anulado_txt,
         so.nombre AS sede_origen, sd.nombre AS sede_destino,
         ue.nombre AS enviado_por, ur.nombre AS recibido_por, ua.nombre AS anulado_por
    FROM traslados t
    LEFT JOIN sedes so ON so.id = t.sede_origen_id
    LEFT JOIN sedes sd ON sd.id = t.sede_destino_id
    LEFT JOIN usuarios ue ON ue.id = t.enviado_por_id
    LEFT JOIN usuarios ur ON ur.id = t.recibido_por_id
    LEFT JOIN usuarios ua ON ua.id = t.anulado_por_id`;

// ── GET / ─────────────────────────────────────────────────────────
//   ?estado=enviado|recibido|anulado   ?ver=enviados|recibidos (respecto de la sede activa)
router.get('/', async (req, res, next) => {
  try {
    if (!(await exigirMigracion(req, res))) return;
    const f = filtroTraslado(req);
    let sql = `${SELECT_CAB}
      WHERE 1=1 ${f.sql}`;
    const params = [...f.params];
    if (['enviado', 'recibido', 'anulado'].includes(req.query.estado)) { sql += ' AND t.estado = ?'; params.push(req.query.estado); }
    if (req.sede.activa && req.query.ver === 'enviados')  { sql += ' AND t.sede_origen_id = ?';  params.push(req.sede.activa); }
    if (req.sede.activa && req.query.ver === 'recibidos') { sql += ' AND t.sede_destino_id = ?'; params.push(req.sede.activa); }
    sql += ' ORDER BY t.estado = \'enviado\' DESC, t.enviado_at DESC, t.id DESC LIMIT 200';
    const rows = await req.db.query(sql, params);

    if (rows.length) {
      const ids = rows.map(r => r.id);
      const tot = await req.db.query(
        `SELECT traslado_id, COUNT(*) AS items, SUM(cantidad) AS unidades
           FROM traslado_items WHERE traslado_id IN (${ids.map(() => '?').join(',')}) GROUP BY traslado_id`, ids);
      const porId = new Map(tot.map(t => [t.traslado_id, t]));
      rows.forEach(r => { const t = porId.get(r.id); r.items = t ? Number(t.items) : 0; r.unidades = t ? r2(t.unidades) : 0; });
    }
    // Por recibir en la sede activa (para el aviso del botón)
    let porRecibir = 0;
    if (req.sede.activa) {
      const [c] = await req.db.query(
        "SELECT COUNT(*) AS n FROM traslados WHERE sede_destino_id = ? AND estado = 'enviado'", [req.sede.activa]);
      porRecibir = Number(c?.n) || 0;
    }
    return res.json({ success: true, data: rows, por_recibir: porRecibir, sede_activa: req.sede.activa || null });
  } catch (e) { next(e); }
});

/** Homologación propuesta para un ítem en la sede de destino. */
async function proponer(q, item, sedeDestino, conCodigo) {
  const prod = async id => {
    const [p] = await q(`SELECT id, nombre, unidad, cantidad, sede_id${conCodigo ? ', codigo_barras' : ''}
                           FROM inventario WHERE id = ? AND sede_id = ?`, [id, sedeDestino]);
    return p || null;
  };
  // 1. Equivalencia guardada
  const [eq] = await q(
    'SELECT inventario_destino_id AS id FROM inventario_equivalencias WHERE inventario_origen_id = ? AND sede_destino_id = ?',
    [item.inventario_origen_id, sedeDestino]);
  if (eq) { const p = await prod(eq.id); if (p) return { tipo: 'equivalencia', producto: p, confirmar: false }; }
  // 2. Código de barras
  if (conCodigo && item.codigo_barras) {
    const [p] = await q(
      'SELECT id, nombre, unidad, cantidad, sede_id, codigo_barras FROM inventario WHERE codigo_barras = ? AND sede_id = ? ORDER BY id LIMIT 1',
      [item.codigo_barras, sedeDestino]);
    if (p) return { tipo: 'codigo', producto: p, confirmar: false };
  }
  // 3. Nombre (puede haber varios: se proponen y se confirma)
  const porNombre = await q(
    `SELECT id, nombre, unidad, cantidad, sede_id FROM inventario
      WHERE LOWER(TRIM(nombre)) = LOWER(TRIM(?)) AND sede_id = ? ORDER BY cantidad DESC, id LIMIT 5`,
    [item.nombre, sedeDestino]);
  if (porNombre.length) return { tipo: 'nombre', producto: porNombre[0], opciones: porNombre, confirmar: true };
  // 4. Crear
  return { tipo: 'crear', producto: null, confirmar: false };
}

async function cargarDetalle(req, id) {
  const [t] = await req.db.query(`${SELECT_CAB} WHERE t.id = ?`, [id]);
  if (!t) return null;
  const items = await req.db.query(
    `SELECT ti.*, d.nombre AS destino_nombre, d.unidad AS destino_unidad
       FROM traslado_items ti LEFT JOIN inventario d ON d.id = ti.inventario_destino_id
      WHERE ti.traslado_id = ? ORDER BY ti.id`, [id]);
  if (items.length) {
    const ls = await req.db.query(
      `SELECT traslado_item_id, lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fecha_vencimiento, cantidad
         FROM traslado_item_lotes WHERE traslado_item_id IN (${items.map(() => '?').join(',')}) ORDER BY fecha_vencimiento, id`,
      items.map(i => i.id));
    items.forEach(i => {
      i.lotes = ls.filter(l => l.traslado_item_id === i.id);
      i.sin_lote = Math.max(0, r2(r2(i.cantidad) - r2(i.lotes.reduce((a, l) => a + r2(l.cantidad), 0))));
    });
  }
  t.items = items;
  return t;
}

/** Recibir se hace desde la sede de destino (y anular desde la de origen), o desde "Todas" si tiene acceso. */
const enSede = (req, sedeId) => req.sede.activa ? req.sede.activa === sedeId
  : (req.sede.admin || req.sede.permitidas.includes(sedeId));

const puedeVer = (req, t) => req.sede.admin ||
  req.sede.permitidas.includes(t.sede_origen_id) || req.sede.permitidas.includes(t.sede_destino_id);

// ── GET /:id ──────────────────────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    if (!(await exigirMigracion(req, res))) return;
    const t = await cargarDetalle(req, req.params.id);
    if (!t || !puedeVer(req, t)) return res.status(404).json({ success: false, message: 'Traslado no encontrado.' });
    t.puede_recibir = t.estado === 'enviado' && enSede(req, t.sede_destino_id) && puede(req, 'inventario.recibir_traslado');
    t.puede_anular = t.estado === 'enviado' && enSede(req, t.sede_origen_id) && puede(req, 'inventario.trasladar');
    if (t.puede_recibir) {
      const conCodigo = await columnaExiste(req, 'inventario', 'codigo_barras');
      const q = (s, p) => req.db.query(s, p);
      for (const it of t.items) it.propuesta = await proponer(q, it, t.sede_destino_id, conCodigo);
    }
    return res.json({ success: true, data: t });
  } catch (e) { next(e); }
});

// ── POST / — enviar ───────────────────────────────────────────────
router.post('/', requirePermiso('inventario.trasladar'), auditMiddleware('inventario:traslado', 'inventario'), async (req, res, next) => {
  try {
    if (!(await exigirMigracion(req, res))) return;
    const origen = sedeEscritura(req);
    const destino = parseInt(req.body?.sede_destino_id, 10) || 0;
    if (!destino || destino === origen)
      return res.status(422).json({ success: false, message: 'Elige una sede de destino distinta a la de origen.' });
    const [sd] = await req.db.query('SELECT id, nombre FROM sedes WHERE id = ? AND activo = 1', [destino]);
    if (!sd) return res.status(422).json({ success: false, message: 'La sede de destino no existe o está inactiva.' });

    // Ítems: se juntan los repetidos
    const cant = new Map();
    for (const it of Array.isArray(req.body?.items) ? req.body.items : []) {
      const id = parseInt(it?.inventario_id, 10), c = r2(it?.cantidad);
      if (!id || !(c > 0)) return res.status(422).json({ success: false, message: 'Cada ítem necesita producto y cantidad mayor a 0.' });
      cant.set(id, r2((cant.get(id) || 0) + c));
    }
    if (!cant.size) return res.status(422).json({ success: false, message: 'Agrega al menos un producto.' });
    if (cant.size > 200) return res.status(422).json({ success: false, message: 'Máximo 200 productos por traslado.' });
    const conCodigo = await columnaExiste(req, 'inventario', 'codigo_barras');

    const r = await req.db.withTransaction(async (conn) => {
      const ids = [...cant.keys()];
      const [prods] = await conn.execute(
        `SELECT id, nombre, categoria, unidad, cantidad, precio_compra, precio_unitario, sede_id${conCodigo ? ', codigo_barras' : ''}
           FROM inventario WHERE id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids);
      const porId = new Map(prods.map(p => [p.id, p]));
      for (const id of ids) {
        const p = porId.get(id);
        if (!p) throw err(422, 'Uno de los productos ya no existe.');
        if (p.sede_id !== origen) throw err(422, `"${p.nombre}" no pertenece a la sede de origen.`);
        if (cant.get(id) > r2(p.cantidad) + 0.001)
          throw err(422, `Stock insuficiente de "${p.nombre}": hay ${r2(p.cantidad)} ${p.unidad || ''}.`.trim());
      }
      const [ins] = await conn.execute(
        'INSERT INTO traslados (sede_origen_id, sede_destino_id, observaciones, enviado_por_id) VALUES (?,?,?,?)',
        [origen, destino, txt(req.body?.observaciones, 500), req.user.id]);
      const trId = ins.insertId;

      for (const id of ids) {
        const p = porId.get(id), c = cant.get(id);
        const [it] = await conn.execute(
          `INSERT INTO traslado_items (traslado_id, inventario_origen_id, nombre, categoria, codigo_barras, unidad,
             cantidad, costo_unitario, precio_venta) VALUES (?,?,?,?,?,?,?,?,?)`,
          [trId, id, p.nombre, p.categoria || 'otro', conCodigo ? (p.codigo_barras || null) : null, p.unidad || 'unidad',
           c, r2(p.precio_compra), p.precio_unitario == null ? null : r2(p.precio_unitario)]);
        await conn.execute('UPDATE inventario SET cantidad = GREATEST(0, cantidad - ?), updated_at = NOW() WHERE id = ?', [c, id]);
        // Salen primero los lotes no vencidos que vencen antes (como en la venta)
        const salidas = await lotes.descontar(conn, id, c, 'venta');
        for (const s of salidas) {
          const [[l]] = await conn.execute(
            "SELECT lote, DATE_FORMAT(fecha_vencimiento, '%Y-%m-%d') AS fv FROM inventario_lotes WHERE id = ?", [s.lote_id]);
          await conn.execute(
            'INSERT INTO traslado_item_lotes (traslado_item_id, lote, fecha_vencimiento, cantidad) VALUES (?,?,?,?)',
            [it.insertId, l?.lote ?? null, l?.fv ?? null, s.cantidad]);
        }
        await lotes.cuadrar(conn, id);
      }
      return { id: trId, items: ids.length };
    });
    avisar(req, origen, destino);
    return res.status(201).json({ success: true, data: r,
      message: `🚚 Traslado #${r.id} enviado a ${sd.nombre} (${r.items} producto${r.items === 1 ? '' : 's'}). Queda pendiente hasta que lo reciban.` });
  } catch (e) { next(e); }
});

// ── POST /:id/recibir ─────────────────────────────────────────────
//   { items: [{ id, inventario_destino_id } | { id, crear: true }], observaciones }
router.post('/:id/recibir', requirePermiso('inventario.recibir_traslado'), auditMiddleware('inventario:traslado_recibido', 'inventario'),
  async (req, res, next) => {
  try {
    if (!(await exigirMigracion(req, res))) return;
    const conCodigo = await columnaExiste(req, 'inventario', 'codigo_barras');
    const elegidos = new Map((Array.isArray(req.body?.items) ? req.body.items : []).map(i => [parseInt(i?.id, 10), i]));

    const r = await req.db.withTransaction(async (conn) => {
      const q = async (s, p) => (await conn.execute(s, p))[0];
      const [t] = await q('SELECT * FROM traslados WHERE id = ? FOR UPDATE', [req.params.id]);
      if (!t) throw err(404, 'Traslado no encontrado.');
      exigirAcceso(req, t.sede_destino_id);
      if (!enSede(req, t.sede_destino_id)) throw err(409, 'Para recibir, cámbiate a la sede de destino.');
      if (t.estado !== 'enviado') throw err(409, t.estado === 'recibido' ? 'Este traslado ya fue recibido.' : 'Este traslado está anulado.');
      const items = await q('SELECT * FROM traslado_items WHERE traslado_id = ? ORDER BY id', [t.id]);

      const resumen = [];
      for (const it of items) {
        const e = elegidos.get(it.id);
        if (!e) throw err(422, `Falta indicar a qué producto entra "${it.nombre}".`);
        const prop = await proponer(q, it, t.sede_destino_id, conCodigo);
        let destId, tipo;
        if (e.crear) {
          // Producto nuevo en destino con los datos del de origen
          const [o] = await q('SELECT stock_minimo, descripcion, proveedor FROM inventario WHERE id = ?', [it.inventario_origen_id]);
          const [ins] = await conn.execute(
            `INSERT INTO inventario (nombre, categoria, cantidad, unidad, stock_minimo, precio_unitario, precio_compra,
               proveedor, descripcion, sede_id) VALUES (?,?,0,?,?,?,?,?,?,?)`,
            [it.nombre, it.categoria || 'otro', it.unidad || 'unidad', o ? r2(o.stock_minimo) : 5,
             it.precio_venta, r2(it.costo_unitario), o?.proveedor || null, o?.descripcion || null, t.sede_destino_id]);
          destId = ins.insertId; tipo = 'creado';
          if (conCodigo && it.codigo_barras) {
            const [dup] = await q('SELECT id FROM inventario WHERE codigo_barras = ? AND sede_id = ? AND id <> ? LIMIT 1',
              [it.codigo_barras, t.sede_destino_id, destId]);
            if (!dup) await conn.execute('UPDATE inventario SET codigo_barras = ? WHERE id = ?', [it.codigo_barras, destId]);
          }
        } else {
          destId = parseInt(e.inventario_destino_id, 10);
          if (!destId) throw err(422, `Elige el producto de destino para "${it.nombre}".`);
          tipo = prop.producto && prop.producto.id === destId && prop.tipo !== 'crear' ? prop.tipo : 'manual';
        }
        const [d] = await q('SELECT id, nombre, cantidad, precio_compra, sede_id, unidad FROM inventario WHERE id = ? FOR UPDATE', [destId]);
        if (!d || d.sede_id !== t.sede_destino_id) throw err(422, `El producto elegido para "${it.nombre}" no es de la sede de destino.`);

        // Stock y costo promedio ponderado (como en las compras)
        const stockAnt = Math.max(r2(d.cantidad), 0), costoAnt = r2(d.precio_compra), c = r2(it.cantidad), cu = r2(it.costo_unitario);
        const costo = stockAnt > 0 && costoAnt > 0 && cu > 0 ? (stockAnt * costoAnt + c * cu) / (stockAnt + c) : (cu > 0 ? cu : costoAnt);
        await conn.execute('UPDATE inventario SET cantidad = cantidad + ?, precio_compra = ?, updated_at = NOW() WHERE id = ?',
          [c, r2(costo), destId]);
        // Los mismos lotes y vencimientos
        const ls = await q('SELECT lote, DATE_FORMAT(fecha_vencimiento, \'%Y-%m-%d\') AS fv, cantidad FROM traslado_item_lotes WHERE traslado_item_id = ?', [it.id]);
        for (const l of ls) await lotes.agregarLote(conn, destId, { lote: l.lote, fecha_vencimiento: l.fv, cantidad: l.cantidad });
        await lotes.refrescar(conn, destId);

        // Equivalencia en ambos sentidos para el próximo traslado
        await conn.execute(
          `INSERT INTO inventario_equivalencias (inventario_origen_id, inventario_destino_id, sede_destino_id) VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE inventario_destino_id = VALUES(inventario_destino_id)`,
          [it.inventario_origen_id, destId, t.sede_destino_id]);
        await conn.execute(
          `INSERT INTO inventario_equivalencias (inventario_origen_id, inventario_destino_id, sede_destino_id) VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE inventario_destino_id = VALUES(inventario_destino_id)`,
          [destId, it.inventario_origen_id, t.sede_origen_id]);
        await conn.execute('UPDATE traslado_items SET inventario_destino_id = ?, homologacion = ? WHERE id = ?', [destId, tipo, it.id]);
        resumen.push({ item: it.id, destino: destId, homologacion: tipo, unidad_distinta: (d.unidad || '') !== (it.unidad || '') });
      }
      await conn.execute(
        "UPDATE traslados SET estado = 'recibido', recibido_por_id = ?, recibido_at = NOW(), obs_recepcion = ? WHERE id = ?",
        [req.user.id, txt(req.body?.observaciones, 500), t.id]);
      return { id: t.id, origen: t.sede_origen_id, destino: t.sede_destino_id, resumen };
    });
    avisar(req, r.origen, r.destino);
    const creados = r.resumen.filter(x => x.homologacion === 'creado').length;
    return res.json({ success: true, data: r,
      message: `✅ Traslado #${r.id} recibido: ${r.resumen.length} producto${r.resumen.length === 1 ? '' : 's'} sumado${r.resumen.length === 1 ? '' : 's'} al inventario` +
        (creados ? ` (${creados} nuevo${creados === 1 ? '' : 's'})` : '') + '.' });
  } catch (e) { next(e); }
});

// ── POST /:id/anular — solo si aún no se recibió ──────────────────
router.post('/:id/anular', requirePermiso('inventario.trasladar'), auditMiddleware('inventario:traslado_anulado', 'inventario'), async (req, res, next) => {
  try {
    if (!(await exigirMigracion(req, res))) return;
    const motivo = txt(req.body?.motivo, 300);
    if (!motivo) return res.status(422).json({ success: false, message: 'Indica el motivo de la anulación.' });
    const r = await req.db.withTransaction(async (conn) => {
      const q = async (s, p) => (await conn.execute(s, p))[0];
      const [t] = await q('SELECT * FROM traslados WHERE id = ? FOR UPDATE', [req.params.id]);
      if (!t) throw err(404, 'Traslado no encontrado.');
      exigirAcceso(req, t.sede_origen_id);
      if (!enSede(req, t.sede_origen_id)) throw err(409, 'Para anular, cámbiate a la sede de origen.');
      if (t.estado !== 'enviado')
        throw err(409, t.estado === 'recibido' ? 'Ya fue recibido: para devolverlo, haz un traslado de vuelta.' : 'Ya está anulado.');
      const items = await q('SELECT * FROM traslado_items WHERE traslado_id = ?', [t.id]);
      for (const it of items) {
        const [o] = await q('SELECT id FROM inventario WHERE id = ? FOR UPDATE', [it.inventario_origen_id]);
        if (!o) continue;   // el producto de origen se eliminó: no hay a dónde devolver
        await conn.execute('UPDATE inventario SET cantidad = cantidad + ?, updated_at = NOW() WHERE id = ?', [r2(it.cantidad), o.id]);
        const ls = await q('SELECT lote, DATE_FORMAT(fecha_vencimiento, \'%Y-%m-%d\') AS fv, cantidad FROM traslado_item_lotes WHERE traslado_item_id = ?', [it.id]);
        for (const l of ls) await lotes.agregarLote(conn, o.id, { lote: l.lote, fecha_vencimiento: l.fv, cantidad: l.cantidad });
        await lotes.refrescar(conn, o.id);
      }
      await conn.execute(
        "UPDATE traslados SET estado = 'anulado', anulado_por_id = ?, anulado_at = NOW(), motivo_anulacion = ? WHERE id = ?",
        [req.user.id, motivo, t.id]);
      return { id: t.id, origen: t.sede_origen_id, destino: t.sede_destino_id };
    });
    avisar(req, r.origen, r.destino);
    return res.json({ success: true, data: r, message: `Traslado #${r.id} anulado: el stock volvió a la sede de origen.` });
  } catch (e) { next(e); }
});

/** Aviso en vivo para refrescar inventario / la bandeja de traslados. */
function avisar(req, origen, destino) {
  try {
    if (!req.app.get('io')) return;
    const payload = { traslado: true, sedes: [origen, destino] };
    ['sala:admin', 'sala:veterinarios', 'sala:recepcionistas'].forEach(s => emitirSala(req, s, 'inventario:actualizado', payload));
  } catch { /* no crítico */ }
}

module.exports = router;
