/**
 * Informe médico de una atención (Historia clínica).
 *
 * Abre un borrador con lo ya escrito en la atención y sus seguimientos; el médico lo corrige,
 * puede ver cómo queda y lo emite. El PDF lo genera el servidor y queda guardado para volver a descargarlo.
 */
var _imHistoriaId = null, _imDatos = null;

function _imModal() {
  var el = document.getElementById('modal-informe');
  if (el) return el;
  document.body.insertAdjacentHTML('beforeend',
    '<div id="modal-informe" class="hidden vmodal-backdrop"><div class="vmodal" style="max-width:780px">' +
      '<div class="vmodal-head"><h3>📋 Informe médico</h3><button onclick="closeModal(\'modal-informe\')" class="vmodal-close">✕</button></div>' +
      '<div class="vmodal-body" id="im-body"></div>' +
      '<div class="vmodal-foot" style="flex-wrap:wrap;gap:.5rem">' +
        '<button onclick="closeModal(\'modal-informe\')" class="vbtn vbtn-ghost">Cancelar</button>' +
        '<button id="im-previa" onclick="previaInforme()" class="vbtn vbtn-ghost">👁️ Vista previa</button>' +
        '<button id="im-emitir" onclick="emitirInforme()" class="vbtn vbtn-primary">📄 Emitir y descargar PDF</button>' +
      '</div></div></div>');
  return document.getElementById('modal-informe');
}

function _imBotones(activos) {
  ['im-previa', 'im-emitir'].forEach(function (id) { document.getElementById(id).disabled = !activos; });
}

async function abrirInformeMedico(historiaId) {
  if (!historiaId) return;
  _imHistoriaId = historiaId;
  _imDatos = null;
  _imModal();
  if (!document.getElementById('modal-ver').classList.contains('hidden')) closeModal('modal-ver');
  var body = document.getElementById('im-body');
  body.innerHTML = '<div class="vempty"><div class="vspinner"></div><p>Preparando borrador…</p></div>';
  _imBotones(false);
  openModal('modal-informe');
  try {
    var rs = await Promise.all([
      api('/historia/' + historiaId + '/informes/borrador'),
      api('/historia/' + historiaId + '/informes'),
      api('/usuarios?profesionales=1&activo=true').catch(function () { return null; }),
    ]);
    if (!rs[0] || _imHistoriaId !== historiaId) return;
    var j = await rs[0].json();
    if (!rs[0].ok) { body.innerHTML = '<div class="vempty"><span class="icon">📋</span><p>' + esc(j.message || 'No se pudo preparar el informe.') + '</p></div>'; return; }
    var emitidos = rs[1] && rs[1].ok ? (await rs[1].json()).data || [] : [];
    var medicos  = rs[2] && rs[2].ok ? (await rs[2].json()).data || [] : [];
    _imDatos = j.data;
    _imPintar(emitidos, medicos);
    _imBotones(true);
  } catch (e) {
    console.error(e);
    body.innerHTML = '<p style="color:#e11d48;font-size:.85rem">Error al cargar.</p>';
  }
}

function _imFecha(f) { return String(f || '').slice(0, 10).split('-').reverse().join('/'); }

function _imPintar(emitidos, medicos) {
  var d = _imDatos;
  // Firman los médicos; el tratante siempre está aunque ya no figure en la lista
  medicos = medicos.filter(function (u) { return /veterinario|admin/.test(u.rol || ''); });
  if (!medicos.some(function (u) { return u.id === d.medico.id; })) medicos.unshift(d.medico);

  var html = '';
  if (emitidos.length) html +=
    '<div style="background:var(--green-50);border:1px solid var(--green-200);border-radius:.9rem;padding:.75rem 1rem;margin-bottom:1rem;font-size:.8rem">' +
      '<p style="font-weight:700;margin-bottom:.3rem">Informes ya emitidos</p>' +
      emitidos.map(function (i) {
        return '<div style="display:flex;justify-content:space-between;gap:.6rem;padding:.2rem 0">' +
          '<span>' + _imFecha(i.fecha_emision) + ' · ' + esc(i.veterinario_nombre) + '</span>' +
          '<button class="vlink" onclick="descargarInforme(' + i.id + ',' + jsArg(i.fecha_emision) + ')">⬇️ Descargar</button></div>';
      }).join('') + '</div>';
  if (d.avisos.length) html +=
    '<div style="background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:.9rem;padding:.75rem 1rem;margin-bottom:1rem;font-size:.78rem;line-height:1.6">' +
      d.avisos.map(function (a) { return '⚠️ ' + esc(a); }).join('<br>') + '</div>';

  html += '<div class="grid grid-cols-1 sm:grid-cols-2 gap-4" style="margin-bottom:1rem">' +
      '<div style="font-size:.82rem;line-height:1.7"><b>' + esc(d.paciente.nombre) + '</b> · ' + esc(d.tutor.nombre) +
        '<br><span style="color:var(--ink-soft)">Atención del ' + _imFecha(d.fecha_atencion) + ' · Se emite con fecha ' + _imFecha(d.fecha_emision) + '</span></div>' +
      '<div><label class="vlabel">Médico que firma</label><select id="im-medico" class="vinput">' +
        medicos.map(function (u) { return '<option value="' + u.id + '"' + (u.id === d.medico.id ? ' selected' : '') + '>' + esc(u.nombre) + '</option>'; }).join('') +
      '</select></div></div>' +
    '<p style="font-size:.76rem;color:var(--ink-soft);margin-bottom:.9rem">Revisa y corrige los textos: lo que cambies aquí no modifica la historia. Las secciones vacías no salen en el PDF.</p>' +
    d.secciones.map(function (s, i) {
      var filas = Math.min(12, Math.max(2, Math.ceil(s.texto.length / 85) + (s.texto.match(/\n/g) || []).length));
      return '<div style="margin-bottom:.9rem"><div style="display:flex;justify-content:space-between;align-items:center">' +
        '<label class="vlabel" for="im-s' + i + '">' + esc(s.titulo) + '</label>' +
        '<button type="button" title="Dictar" onclick="toggleMic(\'im-s' + i + '\', this)" style="background:none;border:none;cursor:pointer;font-size:.9rem">🎤</button></div>' +
        '<textarea id="im-s' + i + '" class="vinput" rows="' + filas + '" maxlength="20000"' +
        (s.titulo === 'Conclusión' ? ' placeholder="Escribe aquí tu conclusión médica…"' : '') + '>' + esc(s.texto) + '</textarea></div>';
    }).join('');
  document.getElementById('im-body').innerHTML = html;
}

function _imBody() {
  return {
    veterinario_id: parseInt(document.getElementById('im-medico').value, 10),
    secciones: _imDatos.secciones.map(function (s, i) {
      return { titulo: s.titulo, texto: document.getElementById('im-s' + i).value.trim() };
    }),
  };
}

async function previaInforme() {
  if (!_imDatos) return;
  var win = window.open('', '_blank');   // antes del pedido, para que el navegador no la bloquee
  _imBotones(false);
  try {
    var res = await api('/historia/' + _imHistoriaId + '/informes/previa', { method: 'POST', body: _imBody() });
    if (!res || !res.ok) {
      if (win) win.close();
      if (res) toast((await res.json().catch(function () { return {}; })).message || 'No se pudo generar la vista previa.', 'danger');
      return;
    }
    var url = URL.createObjectURL(await res.blob());
    if (win) win.location = url; else toast('El navegador bloqueó la vista previa. Permite las ventanas emergentes.', 'warning', 6000);
    setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
  } catch (e) { if (win) win.close(); toast('Error de conexión.', 'danger'); }
  finally { _imBotones(true); }
}

async function emitirInforme() {
  if (!_imDatos) return;
  var body = _imBody();
  var concl = body.secciones.find(function (s) { return s.titulo === 'Conclusión'; });
  if (concl && !concl.texto) {
    var ok = await vconfirm({ titulo: 'Falta la conclusión', mensaje: '¿Emitir el informe sin conclusión médica?', labelOk: 'Emitir así', labelCancel: 'Volver' });
    if (!ok) return;
  }
  _imBotones(false);
  try {
    var res = await api('/historia/' + _imHistoriaId + '/informes', { method: 'POST', body: body });
    if (!res) return;
    var j = await res.json();
    if (!res.ok) { toast(j.message || 'No se pudo emitir.', 'danger'); return; }
    closeModal('modal-informe');
    await descargarInforme(j.data.id, _imDatos.fecha_emision);
  } catch (e) { toast('Error de conexión.', 'danger'); }
  finally { _imBotones(true); }
}

async function descargarInforme(id, fecha) {
  try {
    var res = await api('/historia/informes/' + id + '/pdf');
    if (!res || !res.ok) { toast('El informe quedó guardado, pero no se pudo descargar. Ábrelo de nuevo desde 📋 Informe médico.', 'warning', 7000); return; }
    var url = URL.createObjectURL(await res.blob());
    var a = document.createElement('a');
    a.href = url;
    a.download = 'Informe_medico_' + String((_imDatos && _imDatos.paciente.nombre) || 'mascota').replace(/[^\p{L}\p{N}]+/gu, '_') + '_' + String(fecha).slice(0, 10) + '.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    toast('📄 Informe médico descargado', 'success');
  } catch (e) { toast('Error de conexión.', 'danger'); }
}
