'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { emitirSala } = require('../sockets/emitir');

const { filtroSede, sedeEscritura, exigirAcceso } = require('../services/sede.service');
const { TOLERANCIA, diaPagoSql, PAGADO_SQL, redondear } = require('../services/pagos.service');
const { columnaExiste } = require('../services/esquema.service');
const lotes = require('../services/lotes.service');

const router = Router();
router.use(authenticate);

// ── GET /api/v1/facturas/resumen ──────────────────────────────────
router.get('/resumen', async (req, res, next) => {
  try {
    const { desde, hasta } = req.query;
    const hoy    = desde || new Date().toISOString().split('T')[0];
    const hasta_ = hasta || hoy;
    const { sql: sff, params: spf } = filtroSede(req, 'f.sede_id');
    const diaPago = diaPagoSql(req);

    // Documentos emitidos en el periodo; "pendiente" = saldo por cobrar de esos documentos
    const [totales] = await req.db.query(
      `SELECT
         COUNT(*)                                                                        AS total_docs,
         COALESCE(SUM(CASE WHEN f.estado='pendiente' THEN f.total - ${PAGADO_SQL} ELSE 0 END),0) AS pendiente,
         COALESCE(SUM(CASE WHEN f.estado='pagado'    THEN f.comision_tarjeta ELSE 0 END),0)      AS total_comisiones,
         COUNT(CASE WHEN f.estado='pagado'    THEN 1 END) AS docs_pagados,
         COUNT(CASE WHEN f.estado='pendiente' THEN 1 END) AS docs_pendientes,
         COUNT(CASE WHEN f.estado='anulado'   THEN 1 END) AS docs_anulados
       FROM facturas f
       WHERE f.fecha BETWEEN ? AND ? AND f.estado != 'anulado' ${sff}`,
      [hoy, hasta_, ...spf]
    );

    // Ingresos = lo cobrado en el periodo (adelantos y abonos el día que entraron)
    const porMetodo = await req.db.query(
      `SELECT fp.metodo_pago, SUM(fp.monto) AS monto, COUNT(*) AS cantidad
       FROM factura_pagos fp
       JOIN facturas f ON f.id = fp.factura_id
       WHERE ${diaPago} BETWEEN ? AND ? AND f.estado != 'anulado' ${sff}
       GROUP BY fp.metodo_pago ORDER BY monto DESC`,
      [hoy, hasta_, ...spf]
    );
    totales.ingresos = redondear(porMetodo.reduce((a, r) => a + parseFloat(r.monto), 0));

    const por7dias = await req.db.query(
      `SELECT ${diaPago} AS dia, SUM(fp.monto) AS monto, COUNT(DISTINCT f.id) AS cantidad
       FROM factura_pagos fp
       JOIN facturas f ON f.id = fp.factura_id
       WHERE ${diaPago} >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) AND f.estado != 'anulado' ${sff}
       GROUP BY dia ORDER BY dia ASC`,
      [...spf]
    );

    const topServicios = await req.db.query(
      `SELECT fi.descripcion,
              SUM(fi.cantidad) AS cantidad_total,
              SUM(fi.subtotal) AS monto_total
       FROM factura_items fi
       JOIN facturas f ON f.id = fi.factura_id
       WHERE f.fecha BETWEEN ? AND ? AND f.estado = 'pagado' ${sff}
       GROUP BY fi.descripcion ORDER BY monto_total DESC LIMIT 8`,
      [hoy, hasta_, ...spf]
    );

    return res.json({
      success: true,
      data: { totales, porMetodo, por7dias, topServicios, periodo: { desde: hoy, hasta: hasta_ } },
    });
  } catch (err) { next(err); }
});

// ── GET /api/v1/facturas — listar ─────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const { fecha, estado, tipo, propietario_id, page = 1, limit = 30 } = req.query;
    const limitN  = Math.min(parseInt(limit) || 30, 100);
    const offsetN = (Math.max(parseInt(page) || 1, 1) - 1) * limitN;

    let sql = `
      SELECT f.id, f.numero, f.tipo, f.fecha,
             f.subtotal_bruto, f.descuento_items, f.descuento_global, f.descuento_global_pct,
             f.comision_tarjeta, f.comision_tarjeta_pct,
             f.subtotal, f.igv, f.total,
             f.estado, f.metodo_pago, f.created_at, f.updated_at,
             ${PAGADO_SQL} AS pagado,
             f.observaciones, f.anulado_por,
             f.sunat_estado, f.sunat_mensaje, f.enlace_pdf, f.enlace_xml, f.sunat_enviado_at,
             CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
             CONCAT(p.nombre,' ',p.apellido) AS cliente_nombre,
             p.dni AS cliente_dni,
             m.nombre AS mascota_nombre, m.especie,
             u.nombre AS emitido_por_nombre,
             s.nombre AS sede_nombre
      FROM facturas f
      JOIN propietarios p ON p.id = f.propietario_id
      LEFT JOIN mascotas m ON m.id = f.mascota_id
      JOIN usuarios u ON u.id = f.emitido_por_id
      LEFT JOIN sedes s ON s.id = f.sede_id
      WHERE 1=1`;
    const params = [];

    const _sf = filtroSede(req, 'f.sede_id');
    sql += ' ' + _sf.sql; params.push(..._sf.params);
    if (fecha)          { sql += ' AND f.fecha = ?';            params.push(fecha); }
    if (estado)         { sql += ' AND f.estado = ?';           params.push(estado); }
    if (tipo)           { sql += ' AND f.tipo = ?';             params.push(tipo); }
    if (propietario_id) { sql += ' AND f.propietario_id = ?';   params.push(propietario_id); }

    sql += ` ORDER BY f.created_at DESC LIMIT ${limitN} OFFSET ${offsetN}`;

    const rows = await req.db.query(sql, params);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── GET /api/v1/facturas/:id — detalle ───────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const [factura] = await req.db.query(
      `SELECT f.*,
              CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              p.dni, p.telefono, p.email AS propietario_email,
              p.direccion AS propietario_dir,
              p.ruc AS propietario_ruc,
              p.razon_social AS propietario_razon_social,
              p.direccion_fiscal AS propietario_dir_fiscal,
              m.nombre AS mascota_nombre, m.especie,
              u.nombre AS emitido_por_nombre,
              s.nombre AS sede_nombre
       FROM facturas f
       JOIN propietarios p ON p.id = f.propietario_id
       LEFT JOIN mascotas m ON m.id = f.mascota_id
       JOIN usuarios u ON u.id = f.emitido_por_id
       LEFT JOIN sedes s ON s.id = f.sede_id
       WHERE f.id = ?`, [req.params.id]
    );
    if (!factura) return res.status(404).json({ success: false, message: 'Factura no encontrada.' });

    const items = await req.db.query(
      'SELECT * FROM factura_items WHERE factura_id = ? ORDER BY id', [req.params.id]
    );
    const pagos = await req.db.query(
      'SELECT * FROM factura_pagos WHERE factura_id = ? ORDER BY id', [req.params.id]
    );

    exigirAcceso(req, factura.sede_id);
    const pagado = redondear(pagos.reduce((a, p) => a + parseFloat(p.monto), 0));
    const saldo  = factura.estado === 'anulado' ? 0 : Math.max(redondear(factura.total - pagado), 0);
    return res.json({ success: true, data: { ...factura, items, pagos, pagado, saldo } });
  } catch (err) { next(err); }
});

// ── POST /api/v1/facturas — crear ────────────────────────────────
router.post('/', requirePermiso('facturacion.crear'), auditMiddleware('facturacion:emitido', 'facturacion'), async (req, res, next) => {
  try {
    const {
      tipo = 'boleta', propietario_id, mascota_id, cita_id, fecha,
      items = [], igv_incluido = true, pagos = [], notas,
      cliente_ruc, cliente_razon_social, cliente_direccion_fiscal,
      descuento_global_pct = 0,   // % de descuento global sobre subtotal bruto
      comision_tarjeta_pct = 0,   // % de comisión bancaria (solo tarjeta)
      proforma_id = null,         // ← NUEVO: proforma de origen (si se convierte desde Proformas)
      origen = 'atencion',        // ← NUEVO: 'atencion' | 'punto_venta'
    } = req.body;
    const proformaId = parseInt(proforma_id) || null;
    const origenVenta = origen === 'punto_venta' ? 'punto_venta' : 'atencion';

    if (!propietario_id) return res.status(422).json({ success: false, message: 'propietario_id requerido.' });
    if (!fecha)          return res.status(422).json({ success: false, message: 'fecha requerida.' });
    if (!items.length)   return res.status(422).json({ success: false, message: 'Debe incluir al menos un ítem.' });

    if (tipo === 'factura') {
      const rucFinal = cliente_ruc?.trim() || '';
      if (!rucFinal || !/^\d{11}$/.test(rucFinal))
        return res.status(422).json({ success: false, message: 'Para emitir una factura se requiere RUC válido de 11 dígitos.' });
      if (!cliente_razon_social?.trim())
        return res.status(422).json({ success: false, message: 'Para emitir una factura se requiere la razón social.' });
    }

    const sedeId = sedeEscritura(req);
    // v29: líneas de servicio unidas al catálogo, con su costo del momento
    const conServicio = await columnaExiste(req, 'factura_items', 'servicio_id');
    // v31: la salida de productos sale de los lotes (FEFO)
    const conLotes = await lotes.conLotes(req);

    const result = await req.db.withTransaction(async (conn) => {
      // ── Proforma de origen: bloquear y validar ─────────────────
      // FOR UPDATE evita que dos usuarios conviertan la misma proforma a la vez
      if (proformaId) {
        const [[pf]] = await conn.execute(
          'SELECT id, numero, estado, propietario_id FROM proformas WHERE id = ? FOR UPDATE', [proformaId]
        );
        if (!pf) throw Object.assign(new Error('La proforma de origen no existe.'), { status: 404 });
        if (pf.estado === 'facturada')
          throw Object.assign(new Error(`La proforma ${pf.numero} ya fue facturada.`), { status: 422 });
        if (pf.estado === 'rechazada')
          throw Object.assign(new Error(`La proforma ${pf.numero} está rechazada. Reábrela antes de facturar.`), { status: 422 });
        if (parseInt(pf.propietario_id) !== parseInt(propietario_id))
          throw Object.assign(new Error('El propietario no coincide con el de la proforma.'), { status: 422 });
      }

      // ── Validar stock ─────────────────────────────────────────
      for (const it of items) {
        if (it.inventario_id) {
          const [[inv]] = await conn.execute(
            'SELECT nombre, cantidad, unidad, sede_id FROM inventario WHERE id = ?', [it.inventario_id]
          );
          if (inv && inv.sede_id && inv.sede_id !== sedeId) {
            throw Object.assign(new Error(`"${inv.nombre}" pertenece a otra sede y no se puede vender desde la sede seleccionada.`), { status: 422 });
          }
          if (inv && parseFloat(it.cantidad) > parseFloat(inv.cantidad)) {
            throw Object.assign(
              new Error(`Stock insuficiente para "${inv.nombre}": solicitado ${it.cantidad} ${inv.unidad||''}, disponible ${inv.cantidad} ${inv.unidad||''}.`),
              { status: 422 }
            );
          }
        }
      }

      // FOR UPDATE: bloquea la fila mientras se toma el correlativo → evita números duplicados
      const [[cfg]] = await conn.execute('SELECT * FROM empresa_config LIMIT 1 FOR UPDATE');
      if (!cfg) throw Object.assign(new Error('Configuración de empresa no encontrada.'), { status: 500 });

      const igvPct = parseFloat(cfg.igv_porcentaje) / 100;

      // ── Número correlativo ────────────────────────────────────
      let numero;
      if (tipo === 'factura') {
        numero = `${cfg.serie_factura}-${String(cfg.correlativo_f).padStart(5, '0')}`;
        await conn.execute('UPDATE empresa_config SET correlativo_f = correlativo_f + 1 WHERE id = ?', [cfg.id]);
      } else {
        numero = `${cfg.serie_boleta}-${String(cfg.correlativo_b).padStart(5, '0')}`;
        await conn.execute('UPDATE empresa_config SET correlativo_b = correlativo_b + 1 WHERE id = ?', [cfg.id]);
      }

      // ── Calcular ítems con descuento por ítem ─────────────────
      // descuento_pct viene por ítem desde el frontend (0–100)
      let subtotalBruto = 0;      // suma precio * cant sin ningún descuento
      let totalDescItems = 0;     // suma de descuentos ítem a ítem

      const itemsCalc = items.map(it => {
        const cant       = parseFloat(it.cantidad)       || 1;
        const pu         = parseFloat(it.precio_unit)    || 0;
        const descPct    = Math.min(Math.max(parseFloat(it.descuento_pct) || 0, 0), 100);
        const bruto      = parseFloat((cant * pu).toFixed(2));
        const descMonto  = parseFloat((bruto * descPct / 100).toFixed(2));
        const sub        = parseFloat((bruto - descMonto).toFixed(2));

        subtotalBruto   += bruto;
        totalDescItems  += descMonto;

        return {
          descripcion   : it.descripcion,
          cantidad      : cant,
          precio_unit   : pu,
          descuento_pct : descPct,
          descuento_monto: descMonto,
          subtotal      : sub,
          inventario_id : it.inventario_id || null,
          servicio_id   : it.inventario_id ? null : (parseInt(it.servicio_id) || null),
        };
      });

      subtotalBruto  = parseFloat(subtotalBruto.toFixed(2));
      totalDescItems = parseFloat(totalDescItems.toFixed(2));

      // ── Descuento global (sobre subtotal bruto después de ítems)
      const descGlobalPct   = Math.min(Math.max(parseFloat(descuento_global_pct) || 0, 0), 100);
      const subtotalConDescItems = parseFloat((subtotalBruto - totalDescItems).toFixed(2));
      const descGlobalMonto = parseFloat((subtotalConDescItems * descGlobalPct / 100).toFixed(2));
      const precioFinalAntesIgv = parseFloat((subtotalConDescItems - descGlobalMonto).toFixed(2));

      // ── Desglose IGV ─────────────────────────────────────────
      let subtotal, igv, totalBase;
      if (igv_incluido) {
        // Los precios YA incluyen IGV → extraer
        subtotal  = parseFloat((precioFinalAntesIgv / (1 + igvPct)).toFixed(2));
        igv       = parseFloat((precioFinalAntesIgv - subtotal).toFixed(2));
        totalBase = precioFinalAntesIgv;
      } else {
        // Los precios NO incluyen IGV → sumar encima
        subtotal  = precioFinalAntesIgv;
        igv       = parseFloat((subtotal * igvPct).toFixed(2));
        totalBase = parseFloat((subtotal + igv).toFixed(2));
      }

      // ── Comisión bancaria — informativa, no suma al total ────────
      const pagoTarjeta   = pagos.filter(p => p.metodo_pago === 'tarjeta' && parseFloat(p.monto) > 0);
      const montoTarjeta  = pagoTarjeta.reduce((a, p) => a + parseFloat(p.monto), 0);
      const hayTarjeta    = montoTarjeta > 0;
      const comisionPct   = hayTarjeta ? Math.min(Math.max(parseFloat(comision_tarjeta_pct) || 0, 0), 20) : 0;
      const comisionMonto = hayTarjeta ? parseFloat((montoTarjeta * comisionPct / 100).toFixed(2)) : 0;
      const total         = totalBase; // total NO incluye comisión

      // ── SUNAT: boleta de S/ 700 a más debe identificar al cliente ──
      if (tipo === 'boleta' && total >= 700) {
        let esGenerico = false;
        try {
          const [[pr]] = await conn.execute('SELECT es_generico FROM propietarios WHERE id = ?', [propietario_id]);
          esGenerico = !!pr?.es_generico;
        } catch { /* sin migración del Punto de Venta: no hay cliente genérico */ }
        if (esGenerico) {
          throw Object.assign(
            new Error('Para boletas de S/ 700 a más se debe identificar al cliente con su DNI. Cambia "Público General" por el cliente.'),
            { status: 422, code: 'REQUIERE_DNI' }
          );
        }
      }

      // ── Estado de pago ────────────────────────────────────────
      const pagosValidos    = pagos.filter(p => p.metodo_pago && parseFloat(p.monto) > 0);
      const totalPagado     = redondear(pagosValidos.reduce((a, p) => a + parseFloat(p.monto), 0));
      if (totalPagado > total + TOLERANCIA) {
        throw Object.assign(
          new Error(`Los pagos (S/ ${totalPagado.toFixed(2)}) superan el total del comprobante (S/ ${total.toFixed(2)}).`),
          { status: 422, code: 'PAGO_EXCEDE_TOTAL' }
        );
      }
      // Con pago menor al total (adelanto) queda pendiente con saldo por cobrar
      const estado          = totalPagado >= total - TOLERANCIA ? 'pagado' : 'pendiente';
      const metodoPrincipal = pagosValidos.length > 0
        ? pagosValidos.reduce((a, b) => parseFloat(b.monto) > parseFloat(a.monto) ? b : a).metodo_pago
        : null;

      // ── INSERT factura ────────────────────────────────────────
      const [ins] = await conn.execute(
        `INSERT INTO facturas
           (numero, tipo, propietario_id, mascota_id, cita_id, emitido_por_id, sede_id,
            fecha, subtotal_bruto, descuento_items, descuento_global, descuento_global_pct,
            comision_tarjeta, comision_tarjeta_pct,
            subtotal, igv, total, estado, metodo_pago, notas,
            cliente_ruc, cliente_razon_social, cliente_direccion_fiscal)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          numero, tipo, propietario_id, mascota_id || null, cita_id || null,
          req.user.id, sedeId,
          fecha,
          subtotalBruto, totalDescItems, descGlobalMonto, descGlobalPct,
          comisionMonto, comisionPct,
          subtotal, igv, total,
          estado, metodoPrincipal, notas?.trim() || null,
          cliente_ruc?.trim() || null, cliente_razon_social?.trim() || null, cliente_direccion_fiscal?.trim() || null,
        ]
      );
      const facturaId = ins.insertId;

      // ── Origen de la venta (Punto de Venta) ──────────────────
      if (origenVenta !== 'atencion') {
        try {
          await conn.execute('UPDATE facturas SET origen = ? WHERE id = ?', [origenVenta, facturaId]);
        } catch (e) {
          if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;   // sin migración: se ignora
        }
      }

      // ── Enlazar con la proforma de origen ────────────────────
      if (proformaId) {
        await conn.execute('UPDATE facturas SET proforma_id = ? WHERE id = ?', [proformaId, facturaId]);
        await conn.execute(
          "UPDATE proformas SET estado = 'facturada', factura_id = ?, facturada_at = NOW() WHERE id = ?",
          [facturaId, proformaId]
        );
      }

      // ── INSERT ítems ─────────────────────────────────────────
      for (const it of itemsCalc) {
        const invId = it.inventario_id ? parseInt(it.inventario_id) : null;

        // Snapshot del costo en el momento de la venta: precio de compra (producto) o costo (servicio)
        let precioCompraSnap = 0;
        let svcId = null;
        if (invId) {
          const [[inv]] = await conn.execute(
            'SELECT precio_compra FROM inventario WHERE id = ?', [invId]
          );
          if (inv) precioCompraSnap = parseFloat(inv.precio_compra) || 0;
        } else if (conServicio && it.servicio_id) {
          const [[svc]] = await conn.execute('SELECT id, costo FROM servicios_catalogo WHERE id = ?', [it.servicio_id]);
          if (svc) { svcId = svc.id; precioCompraSnap = parseFloat(svc.costo) || 0; }
        }

        let itemRes;
        if (conServicio) {
          [itemRes] = await conn.execute(
            `INSERT INTO factura_items
               (factura_id, descripcion, cantidad, precio_unit, descuento_pct, descuento_monto,
                subtotal, inventario_id, servicio_id, precio_compra_snapshot)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            [facturaId, it.descripcion, it.cantidad, it.precio_unit,
             it.descuento_pct, it.descuento_monto, it.subtotal, invId, svcId, precioCompraSnap]
          );
        } else {
          [itemRes] = await conn.execute(
            `INSERT INTO factura_items
               (factura_id, descripcion, cantidad, precio_unit, descuento_pct, descuento_monto,
                subtotal, inventario_id, precio_compra_snapshot)
             VALUES (?,?,?,?,?,?,?,?,?)`,
            [facturaId, it.descripcion, it.cantidad, it.precio_unit,
             it.descuento_pct, it.descuento_monto, it.subtotal, invId, precioCompraSnap]
          );
        }

        // Descontar stock
        if (invId) {
          await conn.execute(
            'UPDATE inventario SET cantidad = GREATEST(0, cantidad - ?) WHERE id = ?',
            [it.cantidad, invId]
          );
          if (conLotes) await lotes.salidaVenta(conn, invId, it.cantidad, itemRes.insertId);
          const [[inv]] = await conn.execute(
            'SELECT nombre, cantidad, stock_minimo, unidad FROM inventario WHERE id = ?', [invId]
          );
          if (inv) {
            const io = req.app.get('io');
            if (io) {
              const payload = { id: invId, nombre: inv.nombre, cantidad: inv.cantidad, unidad: inv.unidad };
              emitirSala(req, 'sala:admin', 'inventario:actualizado', payload);
              emitirSala(req, 'sala:veterinarios', 'inventario:actualizado', payload);
              emitirSala(req, 'sala:recepcionistas', 'inventario:actualizado', payload);
              if (parseFloat(inv.cantidad) < parseFloat(inv.stock_minimo)) {
                emitirSala(req, 'sala:admin', 'notif:stock_minimo', {
                  nombre: inv.nombre, cantidad: inv.cantidad,
                  stock_minimo: inv.stock_minimo, unidad: inv.unidad,
                });
              }
            }
          }
        }
      }

      // ── INSERT pagos ─────────────────────────────────────────
      for (const pago of pagosValidos) {
        await conn.execute(
          'INSERT INTO factura_pagos (factura_id, metodo_pago, monto, referencia) VALUES (?,?,?,?)',
          [facturaId, pago.metodo_pago, parseFloat(pago.monto), pago.referencia?.trim() || null]
        );
      }

      return {
        id: facturaId, numero,
        subtotal_bruto: subtotalBruto,
        descuento_items: totalDescItems,
        descuento_global: descGlobalMonto,
        descuento_global_pct: descGlobalPct,
        comision_tarjeta: comisionMonto,
        comision_tarjeta_pct: comisionPct,
        subtotal, igv, total, estado,
        pagos: pagosValidos.length,
      };
    });

    return res.status(201).json({ success: true, data: result, message: 'Documento emitido correctamente.' });
  } catch (err) { next(err); }
});

// ── PATCH /api/v1/facturas/:id/pagar — registrar un abono ────────
// Suma pagos a los ya registrados (adelantos). Cuando el saldo llega a 0 pasa a 'pagado'.
router.patch('/:id/pagar', requirePermiso('facturacion.crear'), auditMiddleware('facturacion:pago_registrado', 'facturacion'), async (req, res, next) => {
  try {
    const { pagos = [], metodo_pago } = req.body;

    const result = await req.db.withTransaction(async (conn) => {
      // FOR UPDATE: dos cobros simultáneos no pueden pasarse del saldo
      const [[fac]] = await conn.execute(
        'SELECT id, estado, total, sede_id FROM facturas WHERE id = ? FOR UPDATE', [req.params.id]
      );
      if (!fac) throw Object.assign(new Error('Factura no encontrada.'), { status: 404 });
      exigirAcceso(req, fac.sede_id);
      if (fac.estado === 'anulado') throw Object.assign(new Error('No se puede pagar una factura anulada.'), { status: 422 });
      if (fac.estado === 'pagado')  throw Object.assign(new Error('La factura ya está pagada.'), { status: 422 });

      const [[{ pagado: yaPagado }]] = await conn.execute(
        'SELECT COALESCE(SUM(monto),0) AS pagado FROM factura_pagos WHERE factura_id = ?', [fac.id]
      );
      const saldo = redondear(parseFloat(fac.total) - parseFloat(yaPagado));

      let pagosValidos = [];
      if (pagos.length > 0) {
        pagosValidos = pagos.filter(p => p.metodo_pago && parseFloat(p.monto) > 0);
      } else if (metodo_pago) {
        pagosValidos = [{ metodo_pago, monto: saldo, referencia: null }];
      }
      if (!pagosValidos.length)
        throw Object.assign(new Error('Debes ingresar al menos un método de pago con monto.'), { status: 422 });

      const abono = redondear(pagosValidos.reduce((a, p) => a + parseFloat(p.monto), 0));
      if (abono > saldo + TOLERANCIA) {
        throw Object.assign(
          new Error(`El pago (S/ ${abono.toFixed(2)}) supera el saldo pendiente (S/ ${saldo.toFixed(2)}).`),
          { status: 422, code: 'PAGO_EXCEDE_SALDO' }
        );
      }

      for (const pago of pagosValidos) {
        await conn.execute(
          'INSERT INTO factura_pagos (factura_id, metodo_pago, monto, referencia) VALUES (?,?,?,?)',
          [fac.id, pago.metodo_pago, redondear(pago.monto), pago.referencia?.trim() || null]
        );
      }

      // Método principal = el de mayor monto acumulado
      const [[principal]] = await conn.execute(
        `SELECT metodo_pago FROM factura_pagos WHERE factura_id = ?
         GROUP BY metodo_pago ORDER BY SUM(monto) DESC LIMIT 1`, [fac.id]
      );
      const nuevoSaldo = Math.max(redondear(saldo - abono), 0);
      const estado     = nuevoSaldo <= TOLERANCIA ? 'pagado' : 'pendiente';
      await conn.execute(
        'UPDATE facturas SET estado = ?, metodo_pago = ? WHERE id = ?',
        [estado, principal?.metodo_pago || null, fac.id]
      );
      return { estado, abono, pagado: redondear(parseFloat(yaPagado) + abono), saldo: nuevoSaldo };
    });

    return res.json({
      success: true,
      message: result.estado === 'pagado'
        ? 'Pago registrado. Comprobante cancelado por completo.'
        : `Abono registrado. Saldo pendiente: S/ ${result.saldo.toFixed(2)}.`,
      data: result,
    });
  } catch (err) { next(err); }
});

// ── PATCH /api/v1/facturas/:id/anular — solo admin ───────────────
router.patch('/:id/anular', requirePermiso('facturacion.anular'), auditMiddleware('facturacion:anulado', 'facturacion'), async (req, res, next) => {
  try {
    const { observaciones } = req.body;
    if (!observaciones?.trim())
      return res.status(422).json({ success: false, message: 'El motivo de anulación es obligatorio.' });

    const [fac] = await req.db.query(
      `SELECT f.id, f.estado, f.numero, f.total, f.tipo, f.sede_id,
              CONCAT(p.nombre,' ',p.apellido) AS cliente
       FROM facturas f JOIN propietarios p ON p.id = f.propietario_id
       WHERE f.id = ?`, [req.params.id]
    );
    if (!fac)                       return res.status(404).json({ success: false, message: 'Factura no encontrada.' });
    exigirAcceso(req, fac.sede_id);
    if (fac.estado === 'anulado')   return res.status(422).json({ success: false, message: 'Ya está anulada.' });

    await req.db.query(
      "UPDATE facturas SET estado='anulado', observaciones=?, anulado_por=?, updated_at=NOW() WHERE id=?",
      [observaciones.trim(), req.user.nombre, req.params.id]
    );

    // ── Si venía de una proforma, liberarla para poder facturarla de nuevo ──
    try {
      const [fp] = await req.db.query('SELECT proforma_id FROM facturas WHERE id = ?', [req.params.id]);
      if (fp?.proforma_id) {
        await req.db.query(
          "UPDATE proformas SET estado='aceptada', factura_id=NULL, facturada_at=NULL WHERE id=? AND factura_id=?",
          [fp.proforma_id, req.params.id]
        );
      }
    } catch { /* tenant sin migración de proformas: no crítico */ }

    // Devolver stock
    const items = await req.db.query(
      'SELECT id, inventario_id, cantidad FROM factura_items WHERE factura_id = ? AND inventario_id IS NOT NULL',
      [req.params.id]
    );
    const io = req.app.get('io');
    const conLotes = await lotes.conLotes(req);
    for (const item of items) {
      await req.db.withTransaction(async (conn) => {
        await conn.execute(
          'UPDATE inventario SET cantidad = cantidad + ?, updated_at=NOW() WHERE id = ?',
          [item.cantidad, item.inventario_id]
        );
        if (conLotes) await lotes.devolverVenta(conn, item.id, item.inventario_id);   // al mismo lote
      });
      if (io) {
        const [inv] = await req.db.query(
          'SELECT nombre, cantidad, unidad FROM inventario WHERE id = ?', [item.inventario_id]
        );
        if (inv) {
          const payload = { id: item.inventario_id, nombre: inv.nombre, cantidad: inv.cantidad, unidad: inv.unidad };
          emitirSala(req, 'sala:admin', 'inventario:actualizado', payload);
          emitirSala(req, 'sala:veterinarios', 'inventario:actualizado', payload);
          emitirSala(req, 'sala:recepcionistas', 'inventario:actualizado', payload);
        }
      }
    }

    const mensaje = `${fac.tipo === 'factura' ? 'Factura' : 'Boleta'} ${fac.numero} anulada por ${req.user.nombre}. Motivo: ${observaciones.trim()}. Total: S/. ${parseFloat(fac.total).toFixed(2)}`;
    const admins  = await req.db.query("SELECT id FROM usuarios WHERE rol='admin' AND activo=1");
    for (const admin of admins) {
      await req.db.query(
        "INSERT INTO notificaciones (usuario_id, tipo, titulo, mensaje) VALUES (?, 'anulacion', '🚫 Documento anulado', ?)",
        [admin.id, mensaje]
      );
    }
    if (io) {
      emitirSala(req, 'sala:admin', 'notif:anulacion', {
        tipo: 'anulacion', titulo: '🚫 Documento anulado',
        mensaje, numero: fac.numero, total: fac.total,
      });
    }

    return res.json({ success: true, message: `Documento ${fac.numero} anulado correctamente.` });
  } catch (err) { next(err); }
});

module.exports = router;