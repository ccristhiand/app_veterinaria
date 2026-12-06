/**
 * Excel del inventario (con filtros de Excel en las cabeceras).
 *
 * construirExcelInventario(XS, filas, opciones) → { wb, productos }
 *   XS     : librería xlsx-js-style (window.XLSX en el navegador, require('xlsx-js-style') en Node)
 *   filas  : respuesta de GET /inventario/exportar (una fila por producto)
 *   opciones.clinica : nombre de la clínica para el título (opcional)
 *   opciones.filtros : texto con los filtros aplicados (opcional)
 *
 * Hojas:
 *   1. "Inventario" — una fila por producto: stock, costos, precios, valor del stock, lote y vencimiento.
 *   2. "Resumen"    — totales por categoría (y por sede si hay más de una).
 */
(function (root) {
  'use strict';

  var CATEGORIAS = { medicamento: 'Medicamento', vacuna: 'Vacuna', insumo: 'Insumo', alimento: 'Alimento', accesorio: 'Accesorio', otro: 'Otro' };
  var VD = '166534', VC = 'ECFDF5', BL = 'FFFFFF', NG = '1A2E28';
  var ROJO = { font: 'B91C1C', fill: 'FEE2E2' }, AMBAR = { font: 'B45309', fill: 'FEF3C7' };
  var MONEDA = '"S/" #,##0.00';

  var borde = function (c) {
    var l = { style: 'thin', color: { rgb: c } };
    return { top: l, bottom: l, left: l, right: l };
  };
  var ESTILOS = {
    titulo: { font: { bold: true, sz: 13, color: { rgb: BL } }, fill: { fgColor: { rgb: VD } },
              alignment: { horizontal: 'left', vertical: 'center' } },
    info:   { font: { italic: true, sz: 9, color: { rgb: '4B5F57' } }, fill: { fgColor: { rgb: VC } } },
    hdr:    { font: { bold: true, sz: 9, color: { rgb: BL } }, fill: { fgColor: { rgb: VD } },
              alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: borde(BL) },
    hdrV:   { font: { bold: true, sz: 9, color: { rgb: BL } }, fill: { fgColor: { rgb: '1D4ED8' } },
              alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: borde(BL) },
  };

  function txt(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  function num(v) { var n = parseFloat(v); return Number.isFinite(n) ? n : null; }
  function r2(n) { return Math.round(n * 100) / 100; }
  function fechaHoy(hoy) {
    var d = function (n) { return (n < 10 ? '0' : '') + n; };
    return d(hoy.getDate()) + '/' + d(hoy.getMonth() + 1) + '/' + hoy.getFullYear();
  }
  function fechaPE(iso) {           // 'YYYY-MM-DD' → 'DD/MM/YYYY'
    var p = txt(iso).slice(0, 10).split('-');
    return p.length === 3 && p[0] ? p[2] + '/' + p[1] + '/' + p[0] : '';
  }

  /** Estado del stock: 'Sin stock' · 'Bajo' (menos que el mínimo) · 'OK' */
  function estadoStock(f) {
    var c = num(f.cantidad) || 0, min = num(f.stock_minimo) || 0;
    if (c <= 0) return 'Sin stock';
    if (c < min) return 'Bajo';
    return 'OK';
  }
  /** Estado del vencimiento: 'Vencido' · 'Por vencer' (30 días) · 'Vigente' · '' (sin fecha) */
  function estadoVencimiento(f) {
    if (!f.fecha_vencimiento) return '';
    var d = num(f.dias_vencimiento);
    if (d === null) return '';
    if (d < 0) return 'Vencido';
    if (d <= 30) return 'Por vencer';
    return 'Vigente';
  }
  function colorDe(estado) {
    if (estado === 'Sin stock' || estado === 'Vencido') return ROJO;
    if (estado === 'Bajo' || estado === 'Por vencer') return AMBAR;
    return null;
  }

  function sDato(par, opc) {
    opc = opc || {};
    var s = { font: { sz: 9, color: { rgb: NG } }, fill: { fgColor: { rgb: par ? 'F6F8F6' : BL } },
              alignment: { horizontal: opc.num ? 'right' : 'left', vertical: 'center' }, border: borde('E8EDE9') };
    if (opc.color) { s.font = { sz: 9, bold: true, color: { rgb: opc.color.font } }; s.fill = { fgColor: { rgb: opc.color.fill } }; }
    if (opc.total) { s.font = { sz: 9, bold: true, color: { rgb: NG } }; s.fill = { fgColor: { rgb: 'D1FAE5' } }; }
    return s;
  }

  /**
   * Arma una hoja: título (fila 1), info (fila 2), cabecera (fila 3) y datos desde la fila 4.
   * columnas: [{ t: 'Título', w: ancho, s: estiloCabecera?, num: true?, z: formato? }]
   * datos   : arreglo de arreglos con los valores
   * colores : (opcional) por fila, { índiceColumna: {font, fill} } para resaltar celdas
   * total   : (opcional) la última fila de datos es un total (negrita, sin filtro)
   */
  function hoja(XS, titulo, info, columnas, datos, colores, total) {
    var n = columnas.length;
    var aoa = [[titulo], [info], columnas.map(function (c) { return c.t; })].concat(datos);
    var ws = XS.utils.aoa_to_sheet(aoa);
    var set = function (r, c, s) {
      var a = XS.utils.encode_cell({ r: r, c: c });
      if (!ws[a]) ws[a] = { t: 's', v: '' };
      ws[a].s = s;
    };
    for (var c = 0; c < n; c++) {
      set(0, c, ESTILOS.titulo);
      set(1, c, ESTILOS.info);
      set(2, c, columnas[c].s || ESTILOS.hdr);
    }
    datos.forEach(function (fila, i) {
      var par = i % 2 === 0;
      var esTotal = total && i === datos.length - 1;
      for (var c2 = 0; c2 < n; c2++) {
        var a = XS.utils.encode_cell({ r: i + 3, c: c2 });
        var v = fila[c2];
        if (v === null || v === undefined || v === '') {
          ws[a] = { t: 's', v: '' };
        } else if (columnas[c2].num) {
          ws[a] = { t: 'n', v: Number(v), z: columnas[c2].z || 'General' };
        } else {
          ws[a] = { t: 's', v: String(v) };   // texto: conserva ceros a la izquierda en códigos
        }
        ws[a].s = sDato(par, { num: columnas[c2].num, color: colores && colores[i] && colores[i][c2], total: esTotal });
      }
    });
    var ultima  = Math.max(3, datos.length + 3);
    var ultFilt = total && datos.length ? ultima - 1 : ultima;   // el total queda fuera del filtro
    ws['!ref']        = XS.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: ultima - 1, c: n - 1 } });
    ws['!merges']     = [{ s: { r: 0, c: 0 }, e: { r: 0, c: n - 1 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: n - 1 } }];
    ws['!cols']       = columnas.map(function (c) { return { wch: c.w || 14 }; });
    ws['!rows']       = [{ hpt: 24 }, { hpt: 16 }, { hpt: 28 }];
    ws['!autofilter'] = { ref: XS.utils.encode_range({ s: { r: 2, c: 0 }, e: { r: Math.max(2, ultFilt - 1), c: n - 1 } }) };
    ws['!freeze']     = { xSplit: 0, ySplit: 3 };
    return ws;
  }

  function construirExcelInventario(XS, filas, opciones) {
    opciones = opciones || {};
    var hoy = opciones.hoy || new Date();
    var clinica = txt(opciones.clinica);
    var sufijo = (clinica ? clinica + ' — ' : '') + 'generado el ' + fechaHoy(hoy) +
                 (opciones.filtros ? ' · Filtros: ' + opciones.filtros : '');
    filas = filas || [];

    // ── Hoja 1: una fila por producto ───────────────────────────
    var cols = [
      { t: 'N°', w: 6, num: true },
      { t: 'Código de barras', w: 15 }, { t: 'Producto', w: 32 }, { t: 'Categoría', w: 12 }, { t: 'Sede', w: 16 },
      { t: 'Stock', w: 9, num: true, z: '#,##0.##' }, { t: 'Unidad', w: 9 },
      { t: 'Stock mínimo', w: 9, num: true, z: '#,##0.##' }, { t: 'Estado stock', w: 11 },
      { t: 'Costo unit.', w: 11, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Precio venta', w: 11, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Margen %', w: 9, num: true, z: '0.0"%"', s: ESTILOS.hdrV },
      { t: 'Valor stock (costo)', w: 13, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Valor stock (venta)', w: 13, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Lote', w: 12 }, { t: 'Vencimiento', w: 11 }, { t: 'Días p/ vencer', w: 9, num: true },
      { t: 'Estado vencimiento', w: 12 },
      { t: 'Proveedor', w: 20 }, { t: 'Descripción', w: 30 }, { t: 'Última actualización', w: 12 },
    ];
    var COL_ESTADO_STOCK = 8, COL_ESTADO_VENC = 17;

    var datos = [], colores = [];
    var resumen = {}, sedes = {};
    filas.forEach(function (f, i) {
      var cant = num(f.cantidad) || 0;
      var costo = num(f.precio_compra), venta = num(f.precio_unitario);
      var margen = (costo > 0 && venta > 0) ? r2((venta - costo) / venta * 100) : null;
      var stockCalc = cant > 0 ? cant : 0;               // stock negativo no suma valor
      var valorCosto = costo != null ? r2(stockCalc * costo) : null;
      var valorVenta = venta != null ? r2(stockCalc * venta) : null;
      var eStock = estadoStock(f), eVenc = estadoVencimiento(f);
      var cat = CATEGORIAS[f.categoria] || txt(f.categoria);

      datos.push([
        i + 1, txt(f.codigo_barras), txt(f.nombre), cat, txt(f.sede_nombre),
        cant, txt(f.unidad), num(f.stock_minimo), eStock,
        costo, venta, margen, valorCosto, valorVenta,
        txt(f.lote), fechaPE(f.fecha_vencimiento), f.fecha_vencimiento ? num(f.dias_vencimiento) : null, eVenc,
        txt(f.proveedor), txt(f.descripcion), fechaPE(f.actualizado),
      ]);
      var col = {};
      if (colorDe(eStock)) col[COL_ESTADO_STOCK] = colorDe(eStock);
      if (colorDe(eVenc))  col[COL_ESTADO_VENC]  = colorDe(eVenc);
      colores.push(col);

      // Totales por categoría y por sede
      [['cat', cat], ['sede', txt(f.sede_nombre) || '(sin sede)']].forEach(function (par) {
        var k = par[0] + '|' + par[1];
        var t = resumen[k] || (resumen[k] = { tipo: par[0], nombre: par[1], productos: 0, unidades: 0, costo: 0, venta: 0, ganancia: 0, bajo: 0, sin: 0, vencidos: 0, porVencer: 0 });
        t.productos++; t.unidades += stockCalc;
        t.costo += valorCosto || 0; t.venta += valorVenta || 0;
        if (costo > 0 && venta > 0) t.ganancia += valorVenta - valorCosto;   // solo productos con costo y precio
        if (eStock === 'Bajo') t.bajo++;
        if (eStock === 'Sin stock') t.sin++;
        if (eVenc === 'Vencido') t.vencidos++;
        if (eVenc === 'Por vencer') t.porVencer++;
      });
      sedes[txt(f.sede_nombre) || '(sin sede)'] = 1;
    });

    // ── Hoja 2: resumen ─────────────────────────────────────────
    var variasSedes = Object.keys(sedes).length > 1;
    var colsR = [
      { t: 'Agrupado por', w: 12 }, { t: 'Nombre', w: 22 },
      { t: 'Productos', w: 10, num: true }, { t: 'Unidades en stock', w: 12, num: true, z: '#,##0.##' },
      { t: 'Valor stock (costo)', w: 14, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Valor stock (venta)', w: 14, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Ganancia potencial', w: 14, num: true, z: MONEDA, s: ESTILOS.hdrV },
      { t: 'Stock bajo', w: 9, num: true }, { t: 'Sin stock', w: 9, num: true },
      { t: 'Vencidos', w: 9, num: true }, { t: 'Por vencer (30 d)', w: 11, num: true },
    ];
    var filaR = function (t, etiqueta) {
      return [etiqueta, t.nombre, t.productos, r2(t.unidades), r2(t.costo), r2(t.venta), r2(t.ganancia),
              t.bajo, t.sin, t.vencidos, t.porVencer];
    };
    var grupos = Object.keys(resumen).map(function (k) { return resumen[k]; })
      .filter(function (t) { return t.tipo === 'cat' || variasSedes; })
      .sort(function (a, b) { return a.tipo === b.tipo ? b.costo - a.costo : (a.tipo === 'cat' ? -1 : 1); });
    var datosR = grupos.map(function (t) { return filaR(t, t.tipo === 'cat' ? 'Categoría' : 'Sede'); });
    var tot = { nombre: '', productos: 0, unidades: 0, costo: 0, venta: 0, ganancia: 0, bajo: 0, sin: 0, vencidos: 0, porVencer: 0 };
    grupos.filter(function (t) { return t.tipo === 'cat'; }).forEach(function (t) {
      ['productos', 'unidades', 'costo', 'venta', 'ganancia', 'bajo', 'sin', 'vencidos', 'porVencer'].forEach(function (k) { tot[k] += t[k]; });
    });
    datosR.push(filaR(tot, 'TOTAL'));

    var wb = XS.utils.book_new();
    XS.utils.book_append_sheet(wb, hoja(XS, 'INVENTARIO',
      filas.length + ' productos · ' + sufijo + ' · Usa las flechas de la fila de títulos para filtrar.',
      cols, datos, colores), 'Inventario');
    XS.utils.book_append_sheet(wb, hoja(XS, 'RESUMEN DEL INVENTARIO',
      'Valor del stock = stock × costo (o × precio de venta). Ganancia potencial: solo productos con costo y precio. ' + sufijo, colsR, datosR, null, true), 'Resumen');
    return { wb: wb, productos: filas.length, valorCosto: r2(tot.costo) };
  }

  root.construirExcelInventario = construirExcelInventario;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { construirExcelInventario: construirExcelInventario, _estadoStock: estadoStock, _estadoVencimiento: estadoVencimiento };
  }
})(typeof window !== 'undefined' ? window : globalThis);
