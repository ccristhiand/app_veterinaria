/* ══════════════════════════════════════════════════════════════
   Lotes y vencimientos (v31) — ayudantes de pantalla
   Lo usan Facturación, Punto de Venta e Inventario.
   ══════════════════════════════════════════════════════════════ */

/** Días desde hoy (local) hasta 'YYYY-MM-DD'. null si no hay fecha. */
function diasHasta(fechaISO) {
  if (!fechaISO) return null;
  var f = String(fechaISO).slice(0, 10).split('-');
  var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  var d = new Date(+f[0], +f[1] - 1, +f[2]);
  return Math.round((d - hoy) / 86400000);
}

function fechaCorta(fechaISO) {
  if (!fechaISO) return '';
  var f = String(fechaISO).slice(0, 10).split('-');
  return f[2] + '/' + f[1] + '/' + f[0];
}

/** Colores según cuánto falta: vencido rojo, ≤30 días ámbar, ≤90 amarillo, resto gris. */
function colorVence(dias) {
  if (dias === null) return ['#f8fafc', '#64748b', '#e2e8f0'];
  if (dias < 0)   return ['#fff1f2', '#be123c', '#fecdd3'];
  if (dias <= 30) return ['#fffbeb', '#b45309', '#fde68a'];
  if (dias <= 90) return ['#fefce8', '#a16207', '#fef08a'];
  return ['#f0fdf4', '#15803d', '#bbf7d0'];
}

/**
 * Etiqueta "⏳ Vence 05/01/2027 · Lote X" (+ "⚠️ 3 vencidas").
 * it: { vence, lote, vencido, unidad }  — vence = fecha de lo que se venderá primero (FEFO).
 */
function htmlVence(it, compacto) {
  if (!it) return '';
  var partes = [];
  if (it.vence) {
    var dias = diasHasta(it.vence), c = colorVence(dias);
    var txt = dias < 0 ? 'Vencido ' : dias === 0 ? 'Vence hoy ' : 'Vence ';
    partes.push('<span title="' + (dias >= 0 ? 'Faltan ' + dias + ' días' : 'Venció hace ' + (-dias) + ' días') +
      (it.lote ? ' · Lote ' + esc(it.lote) : '') + '" style="background:' + c[0] + ';color:' + c[1] + ';border:1px solid ' + c[2] +
      ';font-size:.62rem;font-weight:700;padding:.08rem .45rem;border-radius:999px;white-space:nowrap">⏳ ' + txt +
      (dias === 0 ? '' : fechaCorta(it.vence)) + (it.lote && !compacto ? ' · L. ' + esc(it.lote) : '') + '</span>');
  }
  if (parseFloat(it.vencido) > 0) {
    partes.push('<span title="Stock vencido: no sale en la venta mientras haya otro lote" style="background:#fff1f2;color:#be123c;border:1px solid #fecdd3;' +
      'font-size:.62rem;font-weight:700;padding:.08rem .45rem;border-radius:999px;white-space:nowrap">⚠️ ' +
      parseFloat(it.vencido) + ' vencid' + (parseFloat(it.vencido) === 1 ? 'a' : 'as') + '</span>');
  }
  return partes.join(' ');
}

/** Normaliza un ítem de /inventario (lista) al formato de htmlVence. */
function venceDeInventario(i) {
  if (!i) return null;
  if ('venc_venta' in i || 'cant_vencida' in i) {
    return { vence: i.venc_venta || null, lote: i.lote_venta || null, vencido: parseFloat(i.cant_vencida) || 0 };
  }
  // Clínica sin v31: el vencimiento del producto
  var f = i.fecha_vencimiento ? String(i.fecha_vencimiento).slice(0, 10) : null;
  var dias = diasHasta(f);
  return { vence: dias !== null && dias >= 0 ? f : null, lote: i.lote || null,
           vencido: dias !== null && dias < 0 ? parseFloat(i.cantidad) || 0 : 0 };
}
