/* ══════════════════════════════════════════════════════════════
   Traslados de inventario entre sedes (v32) — pantalla de Inventario
   Vistas en un mismo modal: lista · nuevo envío · detalle / recepción.
   Necesita: shared.js (api, toast, esc, openModal…), lotes.js (htmlVence, fechaCorta).
   ══════════════════════════════════════════════════════════════ */
var TR = { sedes: [], vista: 'lista', filtro: 'pendientes', items: [], detalle: null, buscarSeq: 0 };
var TR_ROLES = ['admin', 'veterinario', 'recepcionista', 'veterinario_recepcionista'];
function trPuedeEnviar()  { try { return permite('inventario.trasladar', TR_ROLES); } catch (e) { return false; } }
function trPuedeRecibir() { try { return permite('inventario.recibir_traslado', TR_ROLES); } catch (e) { return false; } }
function trN(n) { var v = parseFloat(n) || 0; return Number.isInteger(v) ? String(v) : v.toFixed(2); }

var TR_ESTADO = {
  enviado : ['#fffbeb', '#b45309', '#fde68a', '🚚 En camino'],
  recibido: ['#f0fdf4', '#15803d', '#bbf7d0', '✅ Recibido'],
  anulado : ['#f8fafc', '#64748b', '#e2e8f0', '✖️ Anulado'],
};
function trBadge(estado) {
  var c = TR_ESTADO[estado] || TR_ESTADO.anulado;
  return '<span style="background:' + c[0] + ';color:' + c[1] + ';border:1px solid ' + c[2] +
    ';font-size:.66rem;font-weight:700;padding:.15rem .55rem;border-radius:999px;white-space:nowrap">' + c[3] + '</span>';
}
var TR_HOMOL = {
  equivalencia: ['#eff6ff', '#1d4ed8', '🔗 Equivalencia guardada'],
  codigo      : ['#f0fdf4', '#15803d', '🏷️ Mismo código de barras'],
  nombre      : ['#fffbeb', '#b45309', '✋ Mismo nombre: confirma'],
  crear       : ['#f5f3ff', '#6d28d9', '➕ No existe: se creará'],
  manual      : ['#f8fafc', '#475569', '✍️ Elegido a mano'],
  creado      : ['#f5f3ff', '#6d28d9', '➕ Creado al recibir'],
  nombre_ok   : ['#fffbeb', '#b45309', '✋ Mismo nombre (confirmado)'],
};
function trHomol(tipo) {
  var c = TR_HOMOL[tipo]; if (!c) return '';
  return '<span style="background:' + c[0] + ';color:' + c[1] + ';font-size:.64rem;font-weight:700;padding:.12rem .5rem;border-radius:999px;white-space:nowrap">' + c[2] + '</span>';
}

// ── Montaje ───────────────────────────────────────────────────────
function trMontar() {
  if (document.getElementById('modal-traslados')) return;
  document.body.insertAdjacentHTML('beforeend',
    '<div id="modal-traslados" class="hidden vmodal-backdrop">' +
      '<div class="vmodal" style="max-width:980px">' +
        '<div class="vmodal-head"><div><h3 id="tr-titulo">🚚 Traslados entre sedes</h3>' +
          '<p id="tr-sub" style="font-size:.74rem;color:var(--ink-faint);margin-top:.15rem"></p></div>' +
          '<button onclick="closeModal(\'modal-traslados\')" class="vmodal-close">✕</button></div>' +
        '<div class="vmodal-body" id="tr-body"></div>' +
      '</div></div>' +
    '<div id="tr-sug" style="display:none;position:fixed;z-index:9999;background:#fff;border:1px solid var(--line);' +
      'border-radius:.7rem;box-shadow:var(--shadow-md);max-height:300px;overflow-y:auto;padding:.3rem"></div>');
  document.addEventListener('mousedown', function (e) {
    var b = document.getElementById('tr-sug');
    if (b && !b.contains(e.target) && !(e.target.classList && e.target.classList.contains('tr-buscar'))) b.style.display = 'none';
  });
}

/** Botón de la cabecera: visible si la clínica tiene más de una sede y la v32. Muestra cuántos hay por recibir. */
async function trIniciarBoton() {
  var btn = document.getElementById('btn-traslados');
  if (!btn) return;
  try {
    var rs = await api('/sedes');
    TR.sedes = rs && rs.ok ? ((await rs.json()).data || []) : [];
    if (TR.sedes.length < 2) return;
    var r = await api('/inventario/traslados?estado=enviado');
    if (!r || !r.ok) return;              // sin migración v32 o sin permiso: el botón no aparece
    var j = await r.json();
    btn.style.display = '';
    var n = j.por_recibir || 0;
    btn.innerHTML = '🚚 Traslados' + (n ? ' <span style="background:#e11d48;color:#fff;border-radius:999px;font-size:.64rem;padding:.05rem .4rem;margin-left:.2rem">' + n + '</span>' : '');
    btn.title = n ? n + ' traslado' + (n === 1 ? '' : 's') + ' por recibir en esta sede' : 'Enviar y recibir mercadería entre sedes';
  } catch (e) {}
}

async function abrirTraslados(filtro) {
  trMontar();
  TR.filtro = filtro || (TR.filtro || 'pendientes');
  openModal('modal-traslados');
  await trLista();
}

// ── Lista ─────────────────────────────────────────────────────────
async function trLista() {
  TR.vista = 'lista';
  document.getElementById('tr-titulo').textContent = '🚚 Traslados entre sedes';
  var activa = getSedeActiva();
  document.getElementById('tr-sub').textContent = activa
    ? 'Sede actual: ' + (getSedeActivaNombre() || '') + ' · lo que envía y lo que recibe'
    : 'Todas tus sedes';
  var body = document.getElementById('tr-body');
  var chips = [['pendientes', '🚚 En camino'], ['recibidos', '📥 Recibidos aquí'], ['enviados', '📤 Enviados desde aquí'], ['todos', 'Todos']];
  body.innerHTML =
    '<div style="display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between;margin-bottom:1rem">' +
      '<div style="display:flex;flex-wrap:wrap;gap:.4rem">' + chips.filter(function (c) {
          return activa || (c[0] === 'pendientes' || c[0] === 'todos');
        }).map(function (c) {
          return '<button type="button" class="hc-chip' + (TR.filtro === c[0] ? ' on' : '') + '" onclick="TR.filtro=\'' + c[0] + '\';trLista()">' + c[1] + '</button>';
        }).join('') + '</div>' +
      (trPuedeEnviar() ? '<button type="button" class="vbtn vbtn-primary" onclick="trNuevo()">＋ Nuevo traslado</button>' : '') +
    '</div><div id="tr-lista"><div class="vempty"><div class="vspinner"></div><p>Cargando…</p></div></div>';
  var qs = TR.filtro === 'pendientes' ? '?estado=enviado' : TR.filtro === 'recibidos' ? '?ver=recibidos' : TR.filtro === 'enviados' ? '?ver=enviados' : '';
  try {
    var r = await api('/inventario/traslados' + qs);
    if (!r) return;
    var j = await r.json();
    var cont = document.getElementById('tr-lista');
    if (!r.ok) { cont.innerHTML = '<p style="color:#be123c;font-size:.85rem">' + esc(j.message || 'Error.') + '</p>'; return; }
    var filas = j.data || [];
    if (!filas.length) {
      cont.innerHTML = '<div class="vempty"><span class="icon">📦</span><p>' +
        (TR.filtro === 'pendientes' ? 'No hay traslados en camino.' : 'Sin traslados.') + '</p></div>';
      return;
    }
    cont.innerHTML = '<div style="overflow-x:auto"><table class="vtable" style="width:100%;font-size:.82rem"><thead><tr>' +
      '<th>#</th><th>Enviado</th><th>Ruta</th><th style="text-align:right">Productos</th><th>Estado</th><th>Responsables</th><th></th></tr></thead><tbody>' +
      filas.map(function (t) {
        var llega = activa && t.sede_destino_id === activa && t.estado === 'enviado';
        return '<tr>' +
          '<td style="font-weight:700">#' + t.id + '</td>' +
          '<td style="white-space:nowrap">' + esc(t.enviado_txt || '') + '</td>' +
          '<td><b>' + esc(t.sede_origen || '') + '</b> → <b>' + esc(t.sede_destino || '') + '</b></td>' +
          '<td style="text-align:right">' + t.items + ' <span style="color:var(--ink-faint);font-size:.7rem">(' + trN(t.unidades) + ' u.)</span></td>' +
          '<td>' + trBadge(t.estado) + '</td>' +
          '<td style="font-size:.74rem;color:var(--ink-soft)">📤 ' + esc(t.enviado_por || '—') +
            (t.recibido_por ? '<br>📥 ' + esc(t.recibido_por) : '') + (t.anulado_por ? '<br>✖️ ' + esc(t.anulado_por) : '') + '</td>' +
          '<td><button type="button" class="vlink" style="color:' + (llega ? '#15803d;font-weight:800' : 'var(--sky)') + '" onclick="trVer(' + t.id + ')">' +
            (llega && trPuedeRecibir() ? '📥 Recibir' : 'Ver') + '</button></td></tr>';
      }).join('') + '</tbody></table></div>';
  } catch (e) { document.getElementById('tr-lista').innerHTML = '<div class="vempty"><span class="icon">😿</span><p>Error de conexión.</p></div>'; }
}

// ── Nuevo envío ───────────────────────────────────────────────────
function trNuevo() {
  var activa = getSedeActiva();
  var body = document.getElementById('tr-body');
  TR.vista = 'nuevo'; TR.items = [];
  document.getElementById('tr-titulo').textContent = '📤 Nuevo traslado';
  if (!activa) {
    body.innerHTML = '<p style="font-size:.85rem;color:var(--ink-soft)">Elige arriba la <b>sede de origen</b> (la que envía la mercadería) y vuelve a abrir el traslado.</p>' +
      '<button type="button" class="vbtn vbtn-ghost" style="margin-top:1rem" onclick="trLista()">← Volver</button>';
    return;
  }
  document.getElementById('tr-sub').textContent = 'Sale de: ' + (getSedeActivaNombre() || 'sede actual');
  var destinos = TR.sedes.filter(function (s) { return s.id !== activa; });
  body.innerHTML =
    '<div style="display:grid;grid-template-columns:1fr 2fr;gap:1rem;margin-bottom:1rem">' +
      '<div><label class="vlabel">Sede de destino *</label><select id="tr-destino" class="vinput">' +
        '<option value="">— Elige —</option>' + destinos.map(function (s) { return '<option value="' + s.id + '">' + esc(s.nombre) + '</option>'; }).join('') +
      '</select></div>' +
      '<div><label class="vlabel">Agregar producto</label><input type="text" class="vinput tr-buscar" id="tr-buscar" autocomplete="off" ' +
        'placeholder="🔎 Nombre o código del producto de esta sede…" oninput="trBuscar(this)"/></div>' +
    '</div>' +
    '<div id="tr-items"></div>' +
    '<div style="margin-top:1rem"><label class="vlabel">Observaciones</label>' +
      '<input id="tr-obs" class="vinput" maxlength="500" placeholder="Ej. Reposición semanal, guía 001-55"/></div>' +
    '<p style="font-size:.72rem;color:var(--ink-faint);margin-top:.6rem;line-height:1.5">El stock sale ahora de esta sede (primero los lotes que vencen antes) ' +
      'y queda <b>en camino</b> hasta que la otra sede lo reciba. Si no llega, puedes anular el envío y el stock vuelve.</p>' +
    '<div style="display:flex;justify-content:space-between;gap:.6rem;margin-top:1.1rem">' +
      '<button type="button" class="vbtn vbtn-ghost" onclick="trLista()">← Volver</button>' +
      '<button type="button" class="vbtn vbtn-primary" id="tr-enviar" onclick="trEnviar()">🚚 Enviar traslado</button></div>';
  trPintarItems();
  document.getElementById('tr-buscar').focus();
}

async function trBuscar(inp) {
  var q = inp.value.trim(), seq = ++TR.buscarSeq;
  var box = document.getElementById('tr-sug');
  if (q.length < 2) { box.style.display = 'none'; return; }
  try {
    var r = await api('/inventario?limit=15&orden=vencimiento&search=' + encodeURIComponent(q));
    if (!r || !r.ok || seq !== TR.buscarSeq) return;
    var activa = getSedeActiva();
    var lista = ((await r.json()).data || []).filter(function (p) { return p.sede_id === activa; });
    box.innerHTML = lista.length ? lista.map(function (p, i) {
      var sin = !(parseFloat(p.cantidad) > 0);
      return '<button type="button" data-i="' + i + '" ' + (sin ? 'disabled ' : '') + 'style="display:block;width:100%;text-align:left;padding:.5rem .65rem;border:none;' +
        'background:none;border-radius:.5rem;cursor:' + (sin ? 'not-allowed;opacity:.5' : 'pointer') + ';font-family:inherit">' +
        '<span style="font-weight:700;font-size:.82rem">' + esc(p.nombre) + '</span> ' +
        (typeof htmlVence === 'function' ? htmlVence(venceDeInventario(p), true) : '') +
        '<span style="display:block;font-size:.68rem;color:var(--ink-faint)">Stock ' + trN(p.cantidad) + ' ' + esc(p.unidad || '') + '</span></button>';
    }).join('') : '<p style="padding:.6rem;font-size:.78rem;color:var(--ink-faint)">Sin productos con ese nombre en esta sede.</p>';
    box.querySelectorAll('button[data-i]').forEach(function (b) {
      b.onmousedown = function (e) { e.preventDefault(); if (!b.disabled) trAgregar(lista[+b.dataset.i]); };
    });
    var rc = inp.getBoundingClientRect();
    box.style.display = 'block'; box.style.left = rc.left + 'px'; box.style.width = Math.max(rc.width, 320) + 'px';
    box.style.top = (rc.bottom + 4) + 'px';
  } catch (e) {}
}

function trAgregar(p) {
  document.getElementById('tr-sug').style.display = 'none';
  var inp = document.getElementById('tr-buscar'); inp.value = ''; inp.focus();
  if (TR.items.some(function (x) { return x.p.id === p.id; })) { toast('"' + p.nombre + '" ya está en la lista.', 'warning'); return; }
  TR.items.push({ p: p, cant: Math.min(1, parseFloat(p.cantidad) || 0) });
  trPintarItems();
  var ult = document.querySelectorAll('#tr-items .tr-cant'); if (ult.length) { ult[ult.length - 1].select(); }
}

function trPintarItems() {
  var cont = document.getElementById('tr-items');
  if (!TR.items.length) {
    cont.innerHTML = '<div style="border:1px dashed var(--line);border-radius:.8rem;padding:1.2rem;text-align:center;font-size:.8rem;color:var(--ink-faint)">Busca y agrega los productos que vas a enviar.</div>';
    return;
  }
  cont.innerHTML = '<table class="vtable" style="width:100%;font-size:.82rem"><thead><tr><th>Producto</th><th>Stock aquí</th><th style="width:130px">Cantidad a enviar</th><th></th></tr></thead><tbody>' +
    TR.items.map(function (x, i) {
      var v = typeof htmlVence === 'function' ? htmlVence(venceDeInventario(x.p), false) : '';
      return '<tr><td><b>' + esc(x.p.nombre) + '</b>' + (v ? '<div style="margin-top:.2rem">' + v + '</div>' : '') +
        (parseInt(x.p.n_lotes) > 1 ? '<div style="font-size:.66rem;color:var(--ink-faint)">' + parseInt(x.p.n_lotes) + ' lotes: sale primero el que vence antes</div>' : '') + '</td>' +
        '<td>' + trN(x.p.cantidad) + ' ' + esc(x.p.unidad || '') + '</td>' +
        '<td><input type="number" class="vinput tr-cant" min="0.01" step="any" value="' + x.cant + '" ' +
          'oninput="TR.items[' + i + '].cant=parseFloat(this.value)||0" style="width:110px"/></td>' +
        '<td><button type="button" class="vlink" style="color:#e11d48" onclick="TR.items.splice(' + i + ',1);trPintarItems()">✕</button></td></tr>';
    }).join('') + '</tbody></table>';
}

async function trEnviar() {
  var destino = parseInt(document.getElementById('tr-destino').value);
  if (!destino) { toast('Elige la sede de destino.', 'warning'); return; }
  if (!TR.items.length) { toast('Agrega al menos un producto.', 'warning'); return; }
  for (var i = 0; i < TR.items.length; i++) {
    var x = TR.items[i];
    if (!(x.cant > 0)) { toast('Indica la cantidad de "' + x.p.nombre + '".', 'warning'); return; }
    if (x.cant > parseFloat(x.p.cantidad)) { toast('Solo hay ' + trN(x.p.cantidad) + ' de "' + x.p.nombre + '".', 'warning'); return; }
  }
  var btn = document.getElementById('tr-enviar'); btn.disabled = true;
  try {
    var r = await api('/inventario/traslados', { method: 'POST', body: {
      sede_destino_id: destino, observaciones: document.getElementById('tr-obs').value.trim() || null,
      items: TR.items.map(function (x) { return { inventario_id: x.p.id, cantidad: x.cant }; }) } });
    if (!r) return;
    var j = await r.json();
    if (!r.ok) { toast(j.message || 'Error al enviar.', 'danger'); return; }
    toast(j.message, 'success', 6000);
    if (typeof cargar === 'function') cargar();
    TR.filtro = 'enviados';
    await trVer(j.data.id);
  } catch (e) { toast('Error de conexión.', 'danger'); }
  finally { btn.disabled = false; }
}

// ── Detalle / recepción ───────────────────────────────────────────
async function trVer(id) {
  var body = document.getElementById('tr-body');
  TR.vista = 'detalle';
  body.innerHTML = '<div class="vempty"><div class="vspinner"></div><p>Cargando…</p></div>';
  try {
    var r = await api('/inventario/traslados/' + id);
    if (!r) return;
    var j = await r.json();
    if (!r.ok) { body.innerHTML = '<p style="color:#be123c">' + esc(j.message || 'Error.') + '</p>'; return; }
    var t = TR.detalle = j.data;
    document.getElementById('tr-titulo').textContent = '🚚 Traslado #' + t.id;
    document.getElementById('tr-sub').textContent = t.sede_origen + ' → ' + t.sede_destino;
    var recibir = t.puede_recibir;
    var lin = function (ic, txt) { return '<div style="font-size:.78rem;color:var(--ink-soft)">' + ic + ' ' + txt + '</div>'; };
    var cab = '<div style="display:flex;flex-wrap:wrap;gap:1rem;justify-content:space-between;background:var(--green-50);border:1px solid var(--green-200);border-radius:.9rem;padding:.8rem 1rem;margin-bottom:1rem">' +
      '<div><div style="font-size:.95rem;font-weight:800">' + esc(t.sede_origen) + ' → ' + esc(t.sede_destino) + '</div>' +
        '<div style="margin-top:.3rem">' + trBadge(t.estado) + '</div>' +
        (t.observaciones ? lin('📝', esc(t.observaciones)) : '') + '</div>' +
      '<div>' + lin('📤', 'Envió <b>' + esc(t.enviado_por || '—') + '</b> · ' + esc(t.enviado_txt || '')) +
        (t.recibido_por ? lin('📥', 'Recibió <b>' + esc(t.recibido_por) + '</b> · ' + esc(t.recibido_txt || '')) : '') +
        (t.obs_recepcion ? lin('📝', esc(t.obs_recepcion)) : '') +
        (t.anulado_por ? lin('✖️', 'Anuló <b>' + esc(t.anulado_por) + '</b> · ' + esc(t.anulado_txt || '') + (t.motivo_anulacion ? ' — ' + esc(t.motivo_anulacion) : '')) : '') +
      '</div></div>';
    var filas = t.items.map(function (it, i) {
      var lotesHtml = (it.lotes || []).map(function (l) {
        return '<span style="display:inline-block;font-size:.66rem;background:#f8fafc;border:1px solid var(--line);border-radius:.4rem;padding:.05rem .35rem;margin:.1rem .15rem 0 0">' +
          (l.lote ? 'L. ' + esc(l.lote) : 's/n') + (l.fecha_vencimiento ? ' · ⏳ ' + fechaCorta(l.fecha_vencimiento) : '') + ' · ' + trN(l.cantidad) + '</span>';
      }).join('') + (it.sin_lote > 0 ? '<span style="font-size:.66rem;color:var(--ink-faint)"> + ' + trN(it.sin_lote) + ' sin lote</span>' : '');
      var destino = '';
      if (recibir) destino = trCeldaRecepcion(it, i);
      else if (it.inventario_destino_id) destino = '<b>' + esc(it.destino_nombre || ('#' + it.inventario_destino_id)) + '</b><div style="margin-top:.2rem">' + trHomol(it.homologacion === 'nombre' ? 'nombre_ok' : it.homologacion) + '</div>';
      else destino = '<span style="color:var(--ink-faint)">—</span>';
      return '<tr><td><b>' + esc(it.nombre) + '</b>' + (it.codigo_barras ? '<div style="font-size:.66rem;color:var(--ink-faint)">' + esc(it.codigo_barras) + '</div>' : '') + '</td>' +
        '<td style="white-space:nowrap;font-weight:700">' + trN(it.cantidad) + ' ' + esc(it.unidad || '') + '</td>' +
        '<td>' + (lotesHtml || '<span style="color:var(--ink-faint);font-size:.72rem">sin lote</span>') + '</td>' +
        '<td style="min-width:260px">' + destino + '</td></tr>';
    }).join('');
    body.innerHTML = cab +
      (recibir ? '<p style="font-size:.76rem;color:var(--ink-soft);margin-bottom:.6rem;line-height:1.5">Indica a qué producto de <b>' + esc(t.sede_destino) +
        '</b> entra cada ítem. El sistema lo propone (equivalencia guardada → código de barras → nombre). Se suma al stock con sus mismos lotes y vencimientos, ' +
        'y la elección se recuerda para el próximo traslado.</p>' : '') +
      '<div style="overflow-x:auto"><table class="vtable" style="width:100%;font-size:.82rem"><thead><tr><th>Producto enviado</th><th>Cantidad</th><th>Lotes</th><th>' +
        (recibir ? 'Entra en ' + esc(t.sede_destino) + ' como…' : 'Producto en destino') + '</th></tr></thead><tbody>' + filas + '</tbody></table></div>' +
      (recibir ? '<div style="margin-top:1rem"><label class="vlabel">Observaciones de la recepción</label>' +
        '<input id="tr-obs-rec" class="vinput" maxlength="500" placeholder="Ej. Llegó completo"/></div>' : '') +
      '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.6rem;margin-top:1.1rem">' +
        '<button type="button" class="vbtn vbtn-ghost" onclick="trLista()">← Volver</button>' +
        '<div style="display:flex;gap:.6rem">' +
          (t.puede_anular ? '<button type="button" class="vbtn vbtn-ghost" style="color:#e11d48;border-color:#fecdd3" onclick="trAnular(' + t.id + ')">✖️ Anular envío</button>' : '') +
          (recibir ? '<button type="button" class="vbtn vbtn-primary" id="tr-recibir" onclick="trRecibir()">📥 Recibir y sumar al inventario</button>' : '') +
        '</div></div>';
    if (recibir) t.items.forEach(function (it, i) { trCambioDestino(i); });
  } catch (e) { body.innerHTML = '<div class="vempty"><span class="icon">😿</span><p>Error de conexión.</p></div>'; }
}

/** Control de homologación de un ítem: lo propuesto, alternativas, crear u "otro producto". */
function trCeldaRecepcion(it, i) {
  var p = it.propuesta || { tipo: 'crear' };
  var ops = [];
  (p.opciones || (p.producto ? [p.producto] : [])).forEach(function (o) {
    ops.push('<option value="' + o.id + '">' + esc(o.nombre) + ' — stock ' + trN(o.cantidad) + ' ' + esc(o.unidad || '') + '</option>');
  });
  ops.push('<option value="crear">➕ Crear producto nuevo en esta sede</option>');
  ops.push('<option value="otro">🔎 Otro producto…</option>');
  it._sel = p.producto ? String(p.producto.id) : 'crear';
  return '<div style="margin-bottom:.3rem">' + trHomol(p.tipo) + '</div>' +
    '<select class="vinput tr-dest" data-i="' + i + '" onchange="trCambioDestino(' + i + ')" style="font-size:.8rem">' +
      ops.join('').replace('value="' + it._sel + '"', 'value="' + it._sel + '" selected') + '</select>' +
    '<input type="text" class="vinput tr-buscar tr-otro" data-i="' + i + '" style="display:none;margin-top:.35rem;font-size:.8rem" ' +
      'placeholder="🔎 Buscar en el inventario de destino…" oninput="trBuscarDestino(this,' + i + ')" autocomplete="off"/>' +
    '<label class="tr-conf" data-i="' + i + '" style="display:none;margin-top:.35rem;font-size:.74rem;color:#b45309;align-items:center;gap:.35rem;cursor:pointer">' +
      '<input type="checkbox" style="accent-color:#b45309"/> Confirmo que es el mismo producto</label>' +
    '<div class="tr-aviso" data-i="' + i + '" style="font-size:.68rem;color:#b45309;margin-top:.25rem"></div>';
}

function trCambioDestino(i) {
  var it = TR.detalle.items[i], p = it.propuesta || {};
  var sel = document.querySelector('.tr-dest[data-i="' + i + '"]');
  var otro = document.querySelector('.tr-otro[data-i="' + i + '"]');
  var conf = document.querySelector('.tr-conf[data-i="' + i + '"]');
  var aviso = document.querySelector('.tr-aviso[data-i="' + i + '"]');
  it._sel = sel.value;
  otro.style.display = sel.value === 'otro' ? '' : 'none';
  if (sel.value === 'otro') { otro.focus(); }
  // El nombre igual pide confirmación (puede ser otra presentación)
  conf.style.display = p.tipo === 'nombre' && sel.value !== 'crear' && sel.value !== 'otro' ? 'flex' : 'none';
  var elegido = (p.opciones || (p.producto ? [p.producto] : [])).find(function (o) { return String(o.id) === sel.value; }) || it._otro;
  aviso.textContent = elegido && (elegido.unidad || '') !== (it.unidad || '')
    ? '⚠️ Unidad distinta: se envía en "' + (it.unidad || '') + '" y aquí se maneja en "' + (elegido.unidad || '') + '".' : '';
}

async function trBuscarDestino(inp, i) {
  var q = inp.value.trim(), seq = ++TR.buscarSeq, box = document.getElementById('tr-sug');
  if (q.length < 2) { box.style.display = 'none'; return; }
  try {
    var r = await api('/inventario?limit=15&search=' + encodeURIComponent(q));
    if (!r || !r.ok || seq !== TR.buscarSeq) return;
    var dest = TR.detalle.sede_destino_id;
    var lista = ((await r.json()).data || []).filter(function (p) { return p.sede_id === dest; });
    box.innerHTML = lista.length ? lista.map(function (p, k) {
      return '<button type="button" data-k="' + k + '" style="display:block;width:100%;text-align:left;padding:.45rem .6rem;border:none;background:none;border-radius:.5rem;cursor:pointer;font-family:inherit">' +
        '<b style="font-size:.8rem">' + esc(p.nombre) + '</b><span style="display:block;font-size:.66rem;color:var(--ink-faint)">Stock ' + trN(p.cantidad) + ' ' + esc(p.unidad || '') + '</span></button>';
    }).join('') : '<p style="padding:.6rem;font-size:.76rem;color:var(--ink-faint)">Sin resultados en ' + esc(TR.detalle.sede_destino) +
      '. Si no ves productos de esa sede, cámbiate a ella en el selector de sede.</p>';
    box.querySelectorAll('button[data-k]').forEach(function (b) {
      b.onmousedown = function (e) {
        e.preventDefault();
        var p = lista[+b.dataset.k], it = TR.detalle.items[i];
        it._otro = p;
        var sel = document.querySelector('.tr-dest[data-i="' + i + '"]');
        var op = sel.querySelector('option[value="' + p.id + '"]');
        if (!op) sel.insertAdjacentHTML('afterbegin', '<option value="' + p.id + '">' + esc(p.nombre) + ' — stock ' + trN(p.cantidad) + ' ' + esc(p.unidad || '') + '</option>');
        sel.value = String(p.id); inp.value = ''; box.style.display = 'none';
        trCambioDestino(i);
      };
    });
    var rc = inp.getBoundingClientRect();
    box.style.display = 'block'; box.style.left = rc.left + 'px'; box.style.width = Math.max(rc.width, 300) + 'px'; box.style.top = (rc.bottom + 4) + 'px';
  } catch (e) {}
}

async function trRecibir() {
  var t = TR.detalle, items = [];
  for (var i = 0; i < t.items.length; i++) {
    var it = t.items[i], sel = it._sel;
    if (sel === 'otro' || !sel) { toast('Elige a qué producto entra "' + it.nombre + '".', 'warning'); return; }
    if (sel === 'crear') { items.push({ id: it.id, crear: true }); continue; }
    var conf = document.querySelector('.tr-conf[data-i="' + i + '"]');
    if (conf.style.display !== 'none' && !conf.querySelector('input').checked) {
      toast('Confirma que "' + it.nombre + '" es el mismo producto (o elige otro / crear nuevo).', 'warning'); return;
    }
    items.push({ id: it.id, inventario_destino_id: parseInt(sel) });
  }
  var nuevos = items.filter(function (x) { return x.crear; }).length;
  if (nuevos && !confirm('Se crearán ' + nuevos + ' producto' + (nuevos === 1 ? '' : 's') + ' nuevo' + (nuevos === 1 ? '' : 's') + ' en ' + t.sede_destino + '. ¿Continuar?')) return;
  var btn = document.getElementById('tr-recibir'); btn.disabled = true;
  try {
    var r = await api('/inventario/traslados/' + t.id + '/recibir', { method: 'POST',
      body: { items: items, observaciones: (document.getElementById('tr-obs-rec').value || '').trim() || null } });
    if (!r) return;
    var j = await r.json();
    if (!r.ok) { toast(j.message || 'Error al recibir.', 'danger'); return; }
    toast(j.message, 'success', 6000);
    if (typeof cargar === 'function') cargar();
    trIniciarBoton();
    await trVer(t.id);
  } catch (e) { toast('Error de conexión.', 'danger'); }
  finally { if (btn) btn.disabled = false; }
}

async function trAnular(id) {
  var motivo = prompt('Motivo de la anulación (el stock vuelve a la sede de origen):');
  if (motivo === null) return;
  if (!motivo.trim()) { toast('Indica el motivo.', 'warning'); return; }
  try {
    var r = await api('/inventario/traslados/' + id + '/anular', { method: 'POST', body: { motivo: motivo.trim() } });
    if (!r) return;
    var j = await r.json();
    if (!r.ok) { toast(j.message || 'Error.', 'danger'); return; }
    toast(j.message, 'success');
    if (typeof cargar === 'function') cargar();
    trIniciarBoton();
    await trVer(id);
  } catch (e) { toast('Error de conexión.', 'danger'); }
}
