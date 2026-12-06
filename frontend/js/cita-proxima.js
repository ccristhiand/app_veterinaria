/* ══════════════════════════════════════════════════════════════
   Cita de la próxima dosis / control (v30)
   Un check "📅 Agendar cita" en vacuna, desparasitación y atención.
   Al guardar el registro, la API crea la cita en la misma operación.

   citaProximaMontar('v', { contenedor:'v-cita-wrap', fechaDe:'v-proxima', texto:'…' })
   citaProximaLeer('v')   → null (no marcado) | { error } | { fecha, hora, veterinario_id }
   citaProximaReset('v')
   citaProximaBadge(fila) → HTML "📅 Cita agendada …" para las tarjetas
   ══════════════════════════════════════════════════════════════ */
var _cpProfesionales = null;   // se cargan una vez
var _cpCfg = {};               // prefijo → opciones

function citaProximaPuede() {
  try { return permite('citas.crear', ['admin', 'recepcionista', 'veterinario', 'veterinario_recepcionista']); }
  catch (e) { return false; }
}

async function _cpCargarProfesionales() {
  if (_cpProfesionales) return _cpProfesionales;
  try {
    var r = await api('/usuarios?profesionales=1&activo=true');
    _cpProfesionales = r && r.ok ? ((await r.json()).data || []) : [];
  } catch (e) { _cpProfesionales = []; }
  return _cpProfesionales;
}

function _cpEl(p, s) { return document.getElementById('cp-' + p + '-' + s); }

/**
 * opts.contenedor : id del div donde se pinta
 * opts.fechaDe    : id del input de "próxima dosis" (la cita va ese día). Sin él, se pide la fecha.
 * opts.texto      : texto del check
 * opts.color      : color de acento
 */
function citaProximaMontar(p, opts) {
  var cont = document.getElementById(opts.contenedor);
  if (!cont) return;
  _cpCfg[p] = opts;
  if (!citaProximaPuede()) { cont.innerHTML = ''; cont.style.display = 'none'; return; }
  var color = opts.color || 'var(--green-600)';
  cont.style.display = '';
  cont.innerHTML =
    '<div class="cp-box" style="border:1px dashed var(--line);border-radius:.9rem;padding:.7rem .9rem">' +
      '<label style="display:flex;align-items:center;gap:.55rem;cursor:pointer;font-size:.82rem;font-weight:600;color:var(--ink)">' +
        '<input type="checkbox" id="cp-' + p + '-check" onchange="citaProximaToggle(\'' + p + '\')" style="accent-color:' + color + ';width:16px;height:16px"/>' +
        '📅 ' + (opts.texto || 'Agendar cita') +
      '</label>' +
      '<div id="cp-' + p + '-panel" style="display:none;margin-top:.7rem;flex-direction:column;gap:.6rem">' +
        '<div style="display:grid;grid-template-columns:' + (opts.fechaDe ? '' : '1fr ') + '110px 1fr;gap:.6rem">' +
          (opts.fechaDe ? '' : '<div><label class="vlabel">Fecha *</label><input id="cp-' + p + '-fecha" type="date" class="vinput"/></div>') +
          '<div><label class="vlabel">Hora *</label><input id="cp-' + p + '-hora" type="time" class="vinput" value="09:00"/></div>' +
          '<div><label class="vlabel">Profesional</label><select id="cp-' + p + '-vet" class="vinput"><option value="">Yo mismo</option></select></div>' +
        '</div>' +
        '<p id="cp-' + p + '-info" style="font-size:.7rem;color:var(--ink-faint);line-height:1.45"></p>' +
      '</div>' +
    '</div>';
  if (opts.fechaDe) {
    var f = document.getElementById(opts.fechaDe);
    if (f && !f._cpEscucha) { f._cpEscucha = true; f.addEventListener('change', function () { citaProximaInfo(p); }); }
  }
}

async function citaProximaToggle(p) {
  var cfg = _cpCfg[p] || {};
  var on = _cpEl(p, 'check').checked;
  if (on && cfg.fechaDe && !document.getElementById(cfg.fechaDe).value) {
    _cpEl(p, 'check').checked = false;
    toast('Primero indica la fecha de la próxima dosis: la cita se agenda ese día.', 'warning');
    document.getElementById(cfg.fechaDe).focus();
    return;
  }
  _cpEl(p, 'panel').style.display = on ? 'flex' : 'none';
  if (!on) return;
  citaProximaInfo(p);
  var sel = _cpEl(p, 'vet');
  if (sel.options.length <= 1) {
    var lista = await _cpCargarProfesionales();
    var yo = (typeof getUser === 'function' ? getUser() : {}) || {};
    var tipo = cfg.tipo || 'medica';
    var html = lista.length && typeof opcionesProfesionales === 'function'
      ? opcionesProfesionales(lista, tipo, yo.id)
      : '';
    if (html) {
      sel.innerHTML = html;
      if (yo.id && sel.querySelector('option[value="' + yo.id + '"]')) sel.value = String(yo.id);
      else sel.insertAdjacentHTML('afterbegin', '<option value="" selected>Seleccionar profesional…</option>');
      sel.dataset.lista = '1';   // hay lista: elegir es obligatorio
    }
  }
}

function citaProximaInfo(p) {
  var cfg = _cpCfg[p] || {};
  var info = _cpEl(p, 'info');
  if (!info) return;
  if (cfg.fechaDe) {
    var v = document.getElementById(cfg.fechaDe).value;
    if (!v && _cpEl(p, 'check').checked) { _cpEl(p, 'check').checked = false; _cpEl(p, 'panel').style.display = 'none'; return; }
    var d = v.split('-');
    info.innerHTML = v ? 'La cita se agenda el <b>' + d[2] + '/' + d[1] + '/' + d[0] + '</b> (fecha de la próxima dosis) y aparece en Citas y Calendario.' : '';
  } else {
    info.textContent = 'La cita aparece en Citas y Calendario como pendiente.';
  }
}

function citaProximaLeer(p) {
  var chk = _cpEl(p, 'check');
  if (!chk || !chk.checked) return null;
  var cfg = _cpCfg[p] || {};
  var fecha = cfg.fechaDe ? document.getElementById(cfg.fechaDe).value : (_cpEl(p, 'fecha').value || '');
  var hora = _cpEl(p, 'hora').value;
  if (!fecha) return { error: cfg.fechaDe ? 'Indica la fecha de la próxima dosis para agendar la cita.' : 'Indica la fecha de la cita.' };
  if (!hora) return { error: 'Indica la hora de la cita.' };
  if (_cpEl(p, 'vet').dataset.lista && !_cpEl(p, 'vet').value) return { error: 'Elige el profesional de la cita.' };
  var hoy = (typeof fechaHoyInput === 'function') ? fechaHoyInput() : new Date().toISOString().slice(0, 10);
  if (fecha < hoy) return { error: 'La fecha de la cita ya pasó.' };
  return { fecha: fecha, hora: hora, veterinario_id: parseInt(_cpEl(p, 'vet').value) || undefined };
}

function citaProximaReset(p) {
  var chk = _cpEl(p, 'check');
  if (!chk) return;
  chk.checked = false;
  _cpEl(p, 'panel').style.display = 'none';
  _cpEl(p, 'hora').value = '09:00';
  if (_cpEl(p, 'fecha')) _cpEl(p, 'fecha').value = '';
}

/** Distintivo para la tarjeta del registro. */
function citaProximaBadge(f) {
  if (!f || !f.cita_proxima_id || !f.cita_proxima_fecha) return '';
  var est = f.cita_proxima_estado;
  var cfg = est === 'completada' ? ['#f0fdf4', '#15803d', '#bbf7d0', '✅ Cita atendida']
          : est === 'cancelada'  ? ['#f8fafc', '#64748b', '#e2e8f0', '✖️ Cita cancelada']
          :                        ['#eff6ff', '#1d4ed8', '#bfdbfe', '📅 Cita agendada'];
  var cuando = typeof fDateTime === 'function' ? fDateTime(f.cita_proxima_fecha) : f.cita_proxima_fecha;
  return '<span title="Cita #' + f.cita_proxima_id + '" style="background:' + cfg[0] + ';color:' + cfg[1] +
    ';font-size:.62rem;font-weight:700;padding:.2rem .55rem;border-radius:999px;border:1px solid ' + cfg[2] +
    ';white-space:nowrap">' + cfg[3] + ' · ' + cuando + '</span>';
}

// Atención: el bloque de "cita de control" se monta una vez, cuando ya se conocen los permisos
document.addEventListener('DOMContentLoaded', async function () {
  if (!document.getElementById('co-cita-wrap')) return;
  try { if (typeof permisosListos === 'function') await permisosListos(); } catch (e) {}
  citaProximaMontar('co', { contenedor: 'co-cita-wrap', tipo: 'medica', texto: 'Agendar cita de control' });
});
