/**
 * VetClinic SaaS — Shared JS v5
 * Detecta automáticamente si es local o producción
 */

// ── URL del backend ───────────────────────────────────────────────
const _isLocal = window.location.hostname === 'localhost' ||
                 window.location.hostname.endsWith('.test') ||
                 window.location.hostname.endsWith('.local') ||
                 window.location.hostname === '127.0.0.1';

const _baseDomain = window.location.hostname.split('.').slice(-2).join('.');

const API_URL    = _isLocal
  ? 'http://localhost:4000'
  : `https://api.${_baseDomain}`;

const SOCKET_URL = API_URL;

// ── Tailwind (CDN): las clases green-* / emerald-* siguen la marca de la clínica ──
if (window.tailwind) {
  const _escalaMarca = {};
  [50, 100, 200, 300, 400, 500, 600, 700, 800, 900].forEach(n => { _escalaMarca[n] = `var(--green-${n})`; });
  _escalaMarca[950] = "var(--green-900)";
  window.tailwind.config = { theme: { extend: { colors: { green: _escalaMarca, emerald: _escalaMarca } } } };
}

// ── Aplicar favicon inmediatamente al cargar shared.js ────────────
(async function aplicarFaviconInmediato() {
  try {
    const res = await fetch(`${API_URL}/api/v1/branding`, {
      headers: { 'X-Tenant-Host': window.location.hostname }
    });
    if (!res.ok) return;
    const b = (await res.json()).data;
    if (!b) return;

    const iconUrl = b.favicon_url || b.logo_url;
    if (iconUrl) {
      let link = document.querySelector("link[rel~='icon']");
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.href = iconUrl;
    }

    if (b.nombre_clinica && b.nombre_clinica !== 'VetClinic') {
      const title = document.querySelector('title');
      if (title) title.textContent = title.textContent.replace('VetClinic', b.nombre_clinica);
    }
  } catch {}
})();

// ── Auth Guard ───────────────────────────────────────────────────
function requireAuth() {
  const token = localStorage.getItem('vet_access');
  const user  = localStorage.getItem('vet_user');
  if (!token || !user) { window.location.href = 'login.html'; return null; }
  return JSON.parse(user);
}

function logout() {
  localStorage.clear();
  window.location.href = 'login.html';
}

// ── Loader global ────────────────────────────────────────────────
let _loaderCount = 0;
let _loaderTimer = null;

function showLoader() {
  _loaderCount++;
  if (_loaderCount === 1) {
    _loaderTimer = setTimeout(() => {
      let el = document.getElementById('__global-loader');
      if (!el) {
        el = document.createElement('div');
        el.id = '__global-loader';
        el.innerHTML = `
          <div style="position:fixed;inset:0;background:rgba(255,255,255,.6);
            backdrop-filter:blur(2px);z-index:99999;display:flex;
            align-items:center;justify-content:center;
            animation:loaderFadeIn .2s ease">
            <div style="background:#fff;border-radius:1.25rem;padding:1.5rem 2rem;
              box-shadow:0 20px 60px rgba(13,59,46,.15);
              display:flex;align-items:center;gap:1rem;
              border:1px solid rgba(var(--brand-rgb),.15)">
              <div style="width:28px;height:28px;border:3px solid #e8ede9;
                border-top-color:var(--green-500);border-radius:50%;
                animation:loaderSpin .7s linear infinite"></div>
              <span style="font-size:.88rem;font-weight:600;color:#1a2e28;
                font-family:'Inter',sans-serif">Procesando…</span>
            </div>
          </div>`;
        if (!document.getElementById('__loader-style')) {
          const s = document.createElement('style');
          s.id = '__loader-style';
          s.textContent = `
            @keyframes loaderSpin { to { transform:rotate(360deg) } }
            @keyframes loaderFadeIn { from{opacity:0} to{opacity:1} }
          `;
          document.head.appendChild(s);
        }
        document.body.appendChild(el);
      }
      el.style.display = 'block';
    }, 150);
  }
}

function hideLoader() {
  _loaderCount = Math.max(0, _loaderCount - 1);
  if (_loaderCount === 0) {
    clearTimeout(_loaderTimer);
    const el = document.getElementById('__global-loader');
    if (el) el.style.display = 'none';
  }
}


// ── Badge de sede para mostrar en cards/tablas ───────────────────
function badgeSede(sedeNombre, opts) {
  if (!sedeNombre) return '';
  opts = opts || {};
  var color = opts.color || '#0369a1';
  var bg    = opts.bg    || '#f0f9ff';
  var bdr   = opts.bdr   || '#bae6fd';
  return '<span style="font-size:.62rem;font-weight:700;background:' + bg + ';color:' + color +
    ';padding:.15rem .5rem;border-radius:999px;border:1px solid ' + bdr + ';white-space:nowrap">' +
    '🏥 ' + sedeNombre + '</span>';
}

// ── Sede activa ───────────────────────────────────────────────────
// Se elige en la barra superior (layout.js) y vale para todas las pantallas.
// null = "Todas": sirve para consultar; al registrar algo se pide una sede.
const SEDE_KEY = 'vet_sede_activa';

function getSedesUsuario() { return getUser().sedes || []; }

function getSedeActiva() {
  const user  = getUser();
  const sedes = user.sedes;
  if (!sedes) return user.rol === 'admin' ? null : (user.sede_id || null);   // sesión iniciada antes de multi-sede
  if (sedes.length === 1) return sedes[0].id;
  const guardada = localStorage.getItem(SEDE_KEY);
  if (guardada === 'all') return null;
  const id = parseInt(guardada, 10);
  if (sedes.some(s => s.id === id)) return id;
  return user.sede_principal_id || sedes[0]?.id || null;
}

function setSedeActiva(sedeId) { localStorage.setItem(SEDE_KEY, sedeId ? String(sedeId) : 'all'); }

function getSedeActivaNombre() {
  const id = getSedeActiva();
  return id ? (getSedesUsuario().find(s => s.id === id)?.nombre || null) : null;
}

// ¿Un registro de esa sede corresponde a lo que se está viendo? (eventos en tiempo real)
function sedeVisible(sedeId) {
  const activa = getSedeActiva();
  if (activa) return Number(sedeId) === activa;
  const sedes = getSedesUsuario();
  return !sedes.length || sedes.some(s => s.id === Number(sedeId));
}

// Refresca las sedes del usuario. No manda X-Sede-Id: debe funcionar aunque la guardada ya no valga.
async function actualizarSedesUsuario() {
  try {
    const res = await fetch(`${API_URL}/api/v1/sedes/mias`, {
      headers: { 'Authorization': `Bearer ${localStorage.getItem('vet_access')}`, 'X-Tenant-Host': window.location.hostname },
    });
    if (!res.ok) return null;
    const d = (await res.json()).data;
    const user = getUser();
    const antes = user.sedes;
    user.sedes = d.sedes;
    user.sede_principal_id = d.sede_principal_id;
    localStorage.setItem('vet_user', JSON.stringify(user));
    return { primeraVez: !antes, cambio: JSON.stringify(antes) !== JSON.stringify(d.sedes) };
  } catch { return null; }
}

// Modal para elegir sede. Devuelve el id elegido o null si se cancela.
function pedirSede(mensaje) {
  return new Promise(resolve => {
    document.getElementById('__pedir-sede')?.remove();
    const sedes = getSedesUsuario();
    const ov = document.createElement('div');
    ov.id = '__pedir-sede';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,20,.5);display:flex;align-items:center;justify-content:center;padding:1rem';
    ov.innerHTML = `
      <div style="background:#fff;border-radius:1.25rem;width:100%;max-width:400px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.18)">
        <div style="padding:1.3rem 1.5rem .6rem">
          <p style="font-weight:700;font-size:1rem;color:#1a2e28;margin:0">🏥 ¿En qué sede vas a registrar?</p>
          <p style="font-size:.78rem;color:#6b7c76;margin:.3rem 0 0;line-height:1.45">${esc(mensaje || 'Estás viendo todas las sedes. Para guardar, elige una.')}</p>
        </div>
        <div style="padding:.5rem 1.5rem 1.2rem;display:flex;flex-direction:column;gap:.4rem;max-height:50vh;overflow-y:auto">
          ${sedes.map(s => `<button type="button" data-sede="${s.id}" style="text-align:left;padding:.7rem .9rem;border:1.5px solid #e5ebe8;border-radius:.8rem;background:#fff;cursor:pointer;font-family:inherit;font-size:.85rem;font-weight:600;color:#1a2e28">
            ${s.es_principal ? '⭐' : '🏥'} ${esc(s.nombre)}${s.ciudad ? ` <span style="font-weight:400;color:#94a5a0">· ${esc(s.ciudad)}</span>` : ''}</button>`).join('')}
        </div>
        <div style="padding:.8rem 1.5rem;border-top:1px solid #f1f4f2;display:flex;justify-content:flex-end">
          <button type="button" data-cancelar style="padding:.55rem 1.2rem;border:1.5px solid #e5e7eb;background:#fff;border-radius:.75rem;font-size:.84rem;font-weight:600;cursor:pointer;font-family:inherit;color:#374151">Cancelar</button>
        </div>
      </div>`;
    const cerrar = valor => { ov.remove(); document.removeEventListener('keydown', onKey); resolve(valor); };
    const onKey  = e => { if (e.key === 'Escape') cerrar(null); };
    ov.addEventListener('click', e => {
      const btn = e.target.closest('[data-sede]');
      if (btn) cerrar(parseInt(btn.dataset.sede, 10));
      else if (e.target === ov || e.target.closest('[data-cancelar]')) cerrar(null);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
  });
}

// Para pantallas que solo tienen sentido en una sede concreta (Punto de Venta)
async function exigirSedeEnPantalla(mensaje) {
  if (getSedeActiva() || getSedesUsuario().length <= 1) return;
  const id = await pedirSede(mensaje);
  if (id) { setSedeActiva(id); location.reload(); }
}

function getUser() {
  try { return JSON.parse(localStorage.getItem('vet_user') || '{}'); } catch { return {}; }
}

/** ¿Su rol es de administrador? (rol configurable; sin permisos cargados, el rol fijo) */
function isAdmin() {
  const p = typeof permisosActuales === 'function' ? permisosActuales() : null;
  return p && p.rol ? !!p.rol.es_admin : getUser().rol === 'admin';
}

// ── API Helper ───────────────────────────────────────────────────
async function api(path, opciones = {}) {
  let res = await _apiLlamada(path, opciones);
  if (res && (res.status === 422 || res.status === 403)) {
    const code = await res.clone().json().then(d => d.code).catch(() => null);
    if (code === 'SEDE_NO_PERMITIDA') {          // la sede guardada ya no está disponible
      localStorage.removeItem(SEDE_KEY);
      await actualizarSedesUsuario();
      location.reload();
      return null;
    }
    if (code === 'SEDE_REQUERIDA') {             // está en "Todas" e intenta registrar
      const id = await pedirSede();
      if (!id) return null;
      setSedeActiva(id);
      window.pintarSelectorSede?.();
      res = await _apiLlamada(path, opciones);
    }
  }
  return res;
}

async function _apiLlamada(path, { method = 'GET', body } = {}) {
  const token   = localStorage.getItem('vet_access');
  const headers = {
    'Content-Type'  : 'application/json',
    'X-Tenant-Host' : window.location.hostname,
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  // Sede activa: del selector si es admin, del JWT si no lo es
  const sedeActiva = getSedeActiva();
  if (sedeActiva) headers['X-Sede-Id'] = String(sedeActiva);

  showLoader();
  try {
    const res = await fetch(`${API_URL}/api/v1${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401) {
      const ok = await tryRefresh();
      if (!ok) { logout(); return null; }
      headers['Authorization'] = `Bearer ${localStorage.getItem('vet_access')}`;
      return await fetch(`${API_URL}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    }
    return res;
  } finally {
    hideLoader();
  }
}

async function tryRefresh() {
  try {
    const r = localStorage.getItem('vet_refresh');
    if (!r) return false;
    const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({ refreshToken: r }),
    });
    if (!res.ok) return false;
    const d = await res.json();
    localStorage.setItem('vet_access',  d.accessToken);
    localStorage.setItem('vet_refresh', d.refreshToken);
    return true;
  } catch { return false; }
}

// ── Socket.io ────────────────────────────────────────────────────
let _socket = null;

function getSocket() {
  if (_socket) return _socket;
  const token = localStorage.getItem('vet_access');
  _socket = io(API_URL, {
    auth: { token },
    reconnection: true,
    reconnectionDelay: 2000,
  });
  _socket.on(`tenant:suspendido:${window.location.hostname}`, (data) => {
    const motivo = data?.mensaje || 'La clínica ha sido suspendida.';
    localStorage.setItem('vet_suspension_msg', motivo);
    setTimeout(() => {
      localStorage.removeItem('vet_access');
      localStorage.removeItem('vet_refresh');
      localStorage.removeItem('vet_user');
      window.location.href = 'login.html';
    }, 1500);
    toast(`🚫 ${motivo}`, 'danger', 1500);
  });

  _socket.on('connect',    () => updateWsIndicator(true));
  _socket.on('disconnect', () => updateWsIndicator(false));
  _socket.on('connect_error', (e) => { if (e.message === 'UNAUTHORIZED') logout(); });
  return _socket;
}

function updateWsIndicator(connected) {
  const dot   = document.getElementById('ws-dot');
  const label = document.getElementById('ws-label');
  if (!dot) return;
  dot.className = connected ? 'ws-dot-on' : 'ws-dot-off';
  if (label) label.textContent = connected ? 'En vivo' : 'Desconectado';
}

// ── Toast ────────────────────────────────────────────────────────
function toast(msg, type = 'info', duration = 4500) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  const icons = { info:'ℹ️', success:'✅', warning:'⚠️', danger:'❌' };
  const el = document.createElement('div');
  el.className = `vtoast vtoast-${type}`;
  el.innerHTML = `<span class="vtoast-icon">${icons[type]||icons.info}</span><span>${esc(msg)}</span>`;
  container.appendChild(el);
  setTimeout(() => { el.classList.add('vtoast-out'); setTimeout(() => el.remove(), 300); }, duration);
}

// ── Notificaciones ───────────────────────────────────────────────
let notifCount = 0;

function addNotif({ tipo, titulo, mensaje }) {
  notifCount++;
  const badge = document.getElementById('notif-badge');
  if (badge) { badge.textContent = notifCount; badge.classList.remove('hidden'); }
  const list = document.getElementById('notif-list');
  if (!list) return;
  const placeholder = list.querySelector('[data-placeholder]');
  if (placeholder) placeholder.remove();
  const icons = { cita_nueva:'📅', stock_minimo:'⚠️', vacuna_recordatorio:'💉', sistema:'ℹ️' };
  const li = document.createElement('li');
  li.className = 'notif-item';
  li.innerHTML = `<span class="notif-emoji">${icons[tipo]||'ℹ️'}</span>
    <div class="notif-content">
      <p class="notif-title">${esc(titulo)}</p>
      <p class="notif-msg">${esc(mensaje)}</p>
      <p class="notif-time">Ahora</p>
    </div>`;
  list.prepend(li);
}

async function marcarTodasLeidas() {
  await api('/notificaciones/leer-todas', { method:'PATCH' });
  notifCount = 0;
  const badge = document.getElementById('notif-badge');
  if (badge) badge.classList.add('hidden');
  const list = document.getElementById('notif-list');
  if (list) list.innerHTML = '<li data-placeholder class="notif-empty"><span>🔔</span>Sin notificaciones nuevas</li>';
}

// ── User info ─────────────────────────────────────────────────────
function renderUserInfo(user) {
  const nameEl   = document.getElementById('user-name');
  const rolEl    = document.getElementById('user-rol');
  const avatarEl = document.getElementById('user-avatar');
  if (nameEl)   nameEl.textContent   = user.nombre;
  if (rolEl)    rolEl.textContent    = permisosActuales()?.rol?.nombre || user.rol;
  if (avatarEl) avatarEl.textContent = user.nombre.charAt(0).toUpperCase();
}

// ── Sidebar / Modal helpers ──────────────────────────────────────
function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  const ov = document.getElementById('sidebar-overlay');
  const open = !sb.classList.contains('sidebar-closed');
  sb.classList.toggle('sidebar-closed', open);
  if (ov) ov.classList.toggle('hidden', open);
}

function openModal(id)  { document.getElementById(id)?.classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id)?.classList.add('hidden'); }

function toggleNotifPanel() {
  document.getElementById('notif-panel')?.classList.toggle('hidden');
}

// ── Fecha helpers ────────────────────────────────────────────────
function fechaHoyInput() {
  const now = new Date();
  const pad = n => String(n).padStart(2,'0');
  return `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
}

function fechaHoraAhoraInput() {
  const now = new Date();
  const pad = n => String(n).padStart(2,'0');
  return `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

// ── Utilities ────────────────────────────────────────────────────
const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
// Valores para handlers inline (onclick="fn(${jsArg(x)})"): esc() no basta, un apóstrofo
// (p.ej. "D'Jhanira") cierra la cadena '...' y rompe el JS del atributo. Se serializa a
// JSON y se escapa para atributo con comillas dobles; el navegador decodifica &quot; antes de ejecutar.
const jsVal = v => JSON.stringify(v ?? null).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const jsArg = s => jsVal(String(s ?? ''));

// ── Zona horaria dinámica del tenant ─────────────────────────────
function getTZ() {
  return _branding?.zona_horaria || 'America/Lima';
}

function getLocale() {
  const pais = _branding?.pais || 'Peru';
  const locales = {
    'Peru'      : 'es-PE',
    'Colombia'  : 'es-CO',
    'Mexico'    : 'es-MX',
    'Chile'     : 'es-CL',
    'Argentina' : 'es-AR',
    'Ecuador'   : 'es-EC',
    'Bolivia'   : 'es-BO',
    'Paraguay'  : 'es-PY',
    'Uruguay'   : 'es-UY',
    'Venezuela' : 'es-VE',
    'Panama'    : 'es-PA',
    'Guatemala' : 'es-GT',
  };
  return locales[pais] || 'es-PE';
}

function fDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(getLocale(), {
    day:'2-digit', month:'short', year:'numeric',
    timeZone: getTZ(),
  });
}

function fDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(getLocale(), {
    dateStyle:'short', timeStyle:'short',
    timeZone: getTZ(),
  });
}

function fTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString(getLocale(), {
    hour:'2-digit', minute:'2-digit',
    timeZone: getTZ(),
  });
}

/**
 * <option>s del selector de profesional de una cita, con su rol al costado.
 * Estética: groomers primero y luego los doctores. Otros tipos: solo doctores
 * (se conserva `seleccionado` aunque sea groomer, p. ej. al editar una cita).
 */
function opcionesProfesionales(lista, tipo, seleccionado) {
  var esGroomer = function(u) { return u.rol === 'groomer'; };
  var items = tipo === 'estetica'
    ? lista.filter(esGroomer).concat(lista.filter(function(u) { return !esGroomer(u); }))
    : lista.filter(function(u) { return !esGroomer(u) || String(u.id) === String(seleccionado); });
  return items.map(function(u) {
    var etiqueta = esGroomer(u) ? '✂️ ' + esc(u.nombre) + ' — Groomer' : '🩺 ' + esc(u.nombre) + ' — Doc';
    return '<option value="' + u.id + '"' + (String(u.id) === String(seleccionado) ? ' selected' : '') + '>' + etiqueta + '</option>';
  }).join('');
}

function badgeEstado(estado) {
  const map = { pendiente:'badge-pendiente', confirmada:'badge-confirmada', en_curso:'badge-encurso', completada:'badge-completada', cancelada:'badge-cancelada' };
  return `<span class="vbadge ${map[estado]||''}">${(estado||'').replace('_',' ')}</span>`;
}

function badgeEspecie(especie) {
  const icons = { perro:'🐕', gato:'🐈', ave:'🦜', reptil:'🦎', roedor:'🐹', otro:'🐾' };
  return icons[especie] || '🐾';
}

// ── Foto de perfil de la mascota ─────────────────────────────────
// Si la mascota tiene foto (m.foto_updated_at) devuelve un <img> que se carga solo
// con el token (contenedor privado). Si no tiene, devuelve el emoji de la especie.
// El <img> ocupa el 100% de su contenedor: el contenedor define tamaño y bordes
// (debe tener overflow:hidden).
var _mascotaFotoCache = {}; // 'id:version' → Promise<blobUrl|null>

function mascotaFotoHTML(m) {
  var emoji = badgeEspecie(m && m.especie);
  if (!m || !m.id || !m.foto_updated_at) return emoji;
  var v = encodeURIComponent(String(m.foto_updated_at));
  return '<img data-mfoto="' + m.id + '" data-mfv="' + v + '" data-emoji="' + emoji + '" alt="' + esc(m.nombre || 'foto') + '"' +
    ' style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;opacity:0;transition:opacity .25s"/>';
}

/** Etiqueta "🕊️ Fallecida" (v34) para listas y fichas; '' si la mascota está activa. */
function chipFallecida(m, conFecha) {
  if (!m || m.estado !== 'fallecida') return '';
  return '<span style="display:inline-block;font-size:.62rem;background:#f1f5f9;color:#475569;padding:.15rem .5rem;border-radius:999px;' +
    'font-weight:700;border:1px solid #cbd5e1;white-space:nowrap;vertical-align:middle">🕊️ Fallecida' +
    (conFecha && m.fecha_fallecimiento ? ' · ' + fDate(m.fecha_fallecimiento) : '') + '</span>';
}

function _cargarFotoMascota(img) {
  img.setAttribute('data-mfoto-ok', '1');
  var id  = img.getAttribute('data-mfoto');
  var v   = img.getAttribute('data-mfv');
  var key = id + ':' + v;
  if (!_mascotaFotoCache[key]) {
    var headers = { 'X-Tenant-Host': window.location.hostname };
    var token = localStorage.getItem('vet_access');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    _mascotaFotoCache[key] = fetch(API_URL + '/api/v1/mascotas/' + id + '/foto?v=' + v, { headers: headers })
      .then(function(r) { return r.ok ? r.blob() : null; })
      .then(function(b) { return b ? URL.createObjectURL(b) : null; })
      .catch(function() { return null; });
  }
  _mascotaFotoCache[key].then(function(url) {
    if (url) {
      img.onload = function() { img.style.opacity = '1'; };
      img.src = url;
    } else {
      // No se pudo cargar → volver al emoji
      var span = document.createElement('span');
      span.textContent = img.getAttribute('data-emoji') || '🐾';
      if (img.parentNode) img.parentNode.replaceChild(span, img);
      delete _mascotaFotoCache[key];
    }
  });
}

function cargarFotosMascotas(root) {
  (root || document).querySelectorAll('img[data-mfoto]:not([data-mfoto-ok])').forEach(_cargarFotoMascota);
}

// Carga automática: cualquier <img data-mfoto> que aparezca en la página se carga solo
(function() {
  var pendiente = false;
  function programar() {
    if (pendiente) return;
    pendiente = true;
    requestAnimationFrame(function() { pendiente = false; cargarFotosMascotas(); });
  }
  function iniciar() {
    cargarFotosMascotas();
    new MutationObserver(programar).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();

/** Reduce la foto en el navegador (máx. 600 px, JPG) antes de subirla. */
function comprimirFotoMascota(file, maxLado, calidad) {
  maxLado = maxLado || 600;
  calidad = calidad || 0.85;
  return new Promise(function(resolve, reject) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function() {
      var esc_ = Math.min(1, maxLado / Math.max(img.width, img.height));
      var w = Math.round(img.width * esc_), h = Math.round(img.height * esc_);
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';            // fondo blanco para PNG con transparencia
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      canvas.toBlob(function(blob) {
        if (blob) resolve(blob); else reject(new Error('No se pudo procesar la imagen.'));
      }, 'image/jpeg', calidad);
    };
    img.onerror = function() { URL.revokeObjectURL(url); reject(new Error('El archivo no es una imagen válida.')); };
    img.src = url;
  });
}

/** Sube (o reemplaza) la foto de la mascota. Devuelve { ok, foto_updated_at, message } */
async function subirFotoMascota(mascotaId, file) {
  if (['image/jpeg', 'image/png', 'image/webp'].indexOf(file.type) === -1) {
    return { ok: false, message: 'Solo se permiten imágenes JPG, PNG o WEBP.' };
  }
  showLoader();
  try {
    var blob = await comprimirFotoMascota(file);
    var fd = new FormData();
    fd.append('foto', blob, 'foto.jpg');
    var headers = { 'X-Tenant-Host': window.location.hostname };
    var token = localStorage.getItem('vet_access');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var sede = getSedeActiva();
    if (sede) headers['X-Sede-Id'] = String(sede);
    var res = await fetch(API_URL + '/api/v1/mascotas/' + mascotaId + '/foto', { method: 'POST', headers: headers, body: fd });
    var data = {};
    try { data = await res.json(); } catch (e) {}
    return { ok: res.ok, foto_updated_at: data.data && data.data.foto_updated_at, message: data.message || '' };
  } catch (e) {
    return { ok: false, message: e.message || 'Error al subir la foto.' };
  } finally {
    hideLoader();
  }
}

/** Quita la foto de la mascota (vuelve el emoji). Devuelve true/false */
async function eliminarFotoMascota(mascotaId) {
  try {
    var res = await api('/mascotas/' + mascotaId + '/foto', { method: 'DELETE' });
    return !!(res && res.ok);
  } catch (e) { return false; }
}

// ── Branding dinámico ─────────────────────────────────────────────
let _branding  = null;
let _permisos  = null;

async function cargarBranding() {
  if (_branding) return _branding;
  try {
    const res = await fetch(`${API_URL}/api/v1/branding`, {
      headers: { 'X-Tenant-Host': window.location.hostname }
    });
    if (!res.ok) return null;
    _branding = (await res.json()).data;
    aplicarBranding(_branding);
    // Guardar los colores para aplicarlos al instante en la próxima carga (sin parpadeo)
    try {
      localStorage.setItem('vet_brand_colors', JSON.stringify({
        color_primario: _branding?.color_primario, color_sidebar: _branding?.color_sidebar, color_acento: _branding?.color_acento,
      }));
    } catch {}
    return _branding;
  } catch { return null; }
}

// ── Utilidades de color para la marca ──────────────────────────────
function _rgb(hex) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const _hex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
// Mezcla con blanco (t>0) o negro (t<0); t en [-1, 1]
const _mix = (rgb, t) => rgb.map(v => (t >= 0 ? v + (255 - v) * t : v * (1 + t)));
function _lum(rgb) {
  const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const _contraste = (a, b) => { const [x, y] = [_lum(a), _lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// Oscurece hasta lograr contraste legible sobre blanco (texto de marca)
function _legibleSobreBlanco(rgb, min = 4.5) {
  let c = rgb;
  for (let i = 0; i < 20 && _contraste(c, [255, 255, 255]) < min; i++) c = _mix(c, -0.08);
  return c;
}

/**
 * Aplica los colores elegidos en el panel admin a toda la app.
 * Las pantallas usan la paleta --green-* (heredada) y el sidebar usa --sidebar-*;
 * aquí se recalculan ambas desde color_primario / color_sidebar / color_acento.
 * Los verdes de estado (pagado, activo, éxito) no dependen de la marca a propósito.
 */
function aplicarBranding(b) {
  if (!b) return;
  const r = document.documentElement;
  const set = (k, v) => r.style.setProperty(k, v);

  const p = _rgb(b.color_primario);
  if (p) {
    const texto = _legibleSobreBlanco(_mix(p, -0.15));
    set('--green-500', _hex(p));
    set('--green-600', _hex(_legibleSobreBlanco(_mix(p, -0.12), 3)));
    set('--green-700', _hex(texto));
    set('--green-800', _hex(_mix(texto, -0.2)));
    set('--green-400', _hex(_mix(p, 0.22)));
    set('--green-300', _hex(_mix(p, 0.45)));
    set('--green-200', _hex(_mix(p, 0.65)));
    set('--green-100', _hex(_mix(p, 0.8)));
    set('--green-50',  _hex(_mix(p, 0.92)));
    set('--brand-rgb', p.join(','));
    // Texto sobre botones de marca: blanco salvo que el color sea muy claro
    set('--on-brand', _contraste(p, [255, 255, 255]) >= 2.6 ? '#ffffff' : '#111827');
  }

  const a = _rgb(b.color_acento) || (p && _mix(p, -0.18));
  if (a) set('--accent', _hex(a));

  const s = _rgb(b.color_sidebar);
  if (s) {
    const claro = _lum(s) > 0.45;
    const tinta = claro ? '17,24,39' : '255,255,255';
    set('--green-900',      _hex(s));
    set('--sidebar-bg',     _hex(s));
    set('--sidebar-bg2',    _hex(_mix(s, claro ? -0.06 : -0.3)));
    set('--sidebar-strong', claro ? '#111827' : '#ffffff');
    set('--sidebar-text',   `rgba(${tinta},${claro ? .72 : .66})`);
    set('--sidebar-muted',  `rgba(${tinta},${claro ? .52 : .42})`);
    set('--sidebar-hover',  `rgba(${tinta},${claro ? .06 : .07})`);
    set('--sidebar-line',   `rgba(${tinta},${claro ? .1 : .08})`);
    // Ítem activo: el color de marca, aclarado sobre sidebar oscuro u oscurecido sobre uno claro
    if (p) {
      // Se ajusta contra el fondo real del ítem activo (primario al 16% sobre el sidebar) hasta 4.5:1
      const fondoActivo = s.map((v, i) => p[i] * 0.16 + v * 0.84);
      let act = claro ? p : _mix(p, _lum(p) < 0.2 ? 0.55 : 0.35);
      for (let i = 0; i < 24 && _contraste(act, fondoActivo) < 4.5; i++) act = _mix(act, claro ? -0.08 : 0.08);
      set('--sidebar-active', _hex(act));
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = _hex(s);
  }

  if (b.nombre_clinica) {
    const title = document.querySelector('title');
    if (title) {
      title.textContent = title.textContent.replace('VetClinic', b.nombre_clinica);
    }
    const nameEl = document.getElementById('sidebar-clinica-nombre');
    if (nameEl) nameEl.textContent = b.nombre_clinica;
  }

  if (b.logo_url) {
    const logoImg  = document.getElementById('sidebar-logo-img');
    const logoIcon = document.getElementById('sidebar-logo-icon');
    if (logoImg) {
      logoImg.src = b.logo_url;
      logoImg.style.display = 'block';
      if (logoIcon) logoIcon.style.display = 'none';
    }
  }

  if (b.favicon_url) {
    let link = document.querySelector("link[rel~='icon']");
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = b.favicon_url;
  }
}

// ── Permisos (rol ∩ plan) ─────────────────────────────────────────
// GET /api/v1/permisos/mios → { rol, plan, permisos[], plan_permisos[] }.
// Se guardan en localStorage para pintar el menú al instante en la próxima página.
const PERMISOS_KEY = 'vet_permisos';

function _prepPermisos(data) {
  return Object.assign({}, data, { set: new Set(data.permisos || []), planSet: new Set(data.plan_permisos || []) });
}

/** Permisos conocidos (de esta carga o de la anterior). null = aún no se sabe. */
function permisosActuales() {
  if (_permisos) return _permisos;
  try {
    const g = JSON.parse(localStorage.getItem(PERMISOS_KEY) || 'null');
    if (g && g.uid === getUser().id && g.data) _permisos = _prepPermisos(g.data);
  } catch {}
  return _permisos;
}

let _permisosPromesa = null;   // una sola petición aunque la pidan el menú y la página a la vez
function cargarPermisos(forzar) {
  if (_permisos && _permisos._fresco && !forzar) return Promise.resolve(_permisos);
  if (!_permisosPromesa) _permisosPromesa = _pedirPermisos().finally(() => { _permisosPromesa = null; });
  return _permisosPromesa;
}

/** Permisos ya conocidos (caché) o, si no hay, los pide. Para guardas de página. */
async function permisosListos() {
  return permisosActuales() || await cargarPermisos();
}

async function _pedirPermisos() {
  try {
    const token = localStorage.getItem('vet_access');
    if (!token) return null;
    const res = await fetch(`${API_URL}/api/v1/permisos/mios`, {
      headers: { 'Authorization': `Bearer ${token}`, 'X-Tenant-Host': window.location.hostname },
    });
    if (!res.ok) return null;   // API anterior a v24: el menú sigue por rol
    const data = (await res.json()).data;
    localStorage.setItem(PERMISOS_KEY, JSON.stringify({ uid: getUser().id, data }));
    _permisos = _prepPermisos(data);
    _permisos._fresco = true;
    document.dispatchEvent(new CustomEvent('permisos:cargados', { detail: _permisos }));
    return _permisos;
  } catch { return null; }
}

/**
 * ¿El usuario puede? puede('facturacion.anular') · puede('facturacion','anular') · puede('caja.*')
 * Mientras no se conozcan los permisos devuelve true (la API tiene la última palabra).
 */
function puede(modulo, accion) {
  const codigo = accion ? `${modulo}.${accion}` : String(modulo || '');
  const p = permisosActuales();
  if (!p) return true;
  if (codigo.endsWith('.*')) { const pre = codigo.slice(0, -1); return [...p.set].some(x => x.startsWith(pre)); }
  return p.set.has(codigo);
}

/** Varios códigos separados por "|": alcanza con uno. */
function puedeAlguno(lista) {
  return String(lista || '').split('|').map(s => s.trim()).filter(Boolean).some(c => puede(c));
}

/**
 * Como puedeAlguno, pero si los permisos aún no se conocen (API anterior a v24)
 * decide por el rol fijo: permite('usuarios.ver', ['admin']).
 */
function permite(lista, rolesLegado) {
  if (!permisosActuales()) return (rolesLegado || []).indexOf(getUser().rol) >= 0;
  return puedeAlguno(lista);
}

/**
 * ¿Puede atender una cita de este tipo? Estética se atiende en su pestaña; las médicas,
 * vacunas y desparasitaciones necesitan la historia clínica (p. ej. un Groomer puede
 * agendarlas, pero no atenderlas).
 */
function puedeAtenderTipo(tipo) {
  if (tipo === 'estetica') return permite('estetica.ver|historia.ver', ['admin','veterinario','recepcionista','veterinario_recepcionista','groomer']);
  return permite('historia.ver', ['admin','veterinario','recepcionista','veterinario_recepcionista']);
}

/** ¿Tiene el rol Groomer DEL SISTEMA? (los roles propios valen solo por sus permisos) */
function esGroomerSistema() {
  const p = permisosActuales();
  return p && p.rol && p.rol.id ? p.rol.codigo === 'groomer' : getUser().rol === 'groomer';
}

/** ¿El plan de la clínica incluye el permiso? (para distinguir "tu plan" de "tu rol") */
function planIncluye(codigo) {
  const p = permisosActuales();
  if (!p) return true;
  return String(codigo).split('|').some(c => {
    c = c.trim();
    if (c.endsWith('.*')) { const pre = c.slice(0, -1); return [...p.planSet].some(x => x.startsWith(pre)); }
    return p.planSet.has(c);
  });
}

// ── Botones de acción según permiso ───────────────────────────────
// Por pantalla: función del onclick (o "función:primer argumento") → permiso(s) "a|b".
// Cubre también lo que se pinta después (listas, modales): un observador revisa cada nodo nuevo.
// La API exige lo mismo; esto solo evita mostrar botones que el rol no puede usar.
const ACCIONES_UI = {
  propietarios: {
    abrirModalNuevo: 'propietarios.crear', descargarExcelMasivo: 'propietarios.exportar',
    guardarMascotaRapida: 'mascotas.crear', agregarFilaMascota: 'mascotas.crear',
  },
  mascotas: {
    abrirModalNuevo: 'mascotas.crear', abrirModalEditar: 'mascotas.editar', abrirModalEliminarMasc: 'mascotas.eliminar',
    abrirFallecimiento: 'mascotas.editar', abrirModalCarnet: 'carnet.ver', regenerarToken: 'carnet.gestionar',
  },
  historia: {
    'openModal:modal-consulta': 'historia.crear', abrirEditarConsulta: 'historia.editar', verAEditar: 'historia.editar',
    eliminarConsulta: 'historia.eliminar', eliminarConsultaDirecto: 'historia.eliminar',
    abrirModalSeguimiento: 'historia.crear|historia.editar', editarSeguimiento: 'historia.editar', eliminarSeguimiento: 'historia.eliminar',
    abrirModalVacuna: 'preventivo.crear', abrirEditarVacuna: 'preventivo.editar', eliminarVacuna: 'preventivo.eliminar',
    abrirModalDesparasitacion: 'preventivo.crear', eliminarDesparasitacion: 'preventivo.eliminar',
    abrirModalEstetica: 'estetica.crear', abrirEditarEstetica: 'estetica.editar', eliminarEstetica: 'estetica.eliminar',
    abrirSubidaFotos: 'estetica.crear|estetica.editar',
    abrirInformeMedico: 'historia.crear|historia.editar',
    abrirModalExamenes: 'examenes.crear', generarProformaDesdeConsulta: 'proformas.crear',
  },
  citas: {
    abrirModalCita: 'citas.crear', abrirEditarCita: 'citas.editar', abrirEstado: 'citas.cancelar', pedirEliminarCita: 'citas.eliminar',
  },
  calendario: { abrirNuevaCita: 'citas.crear', eliminarCitaCal: 'citas.eliminar', cambiarEstadoCita: 'citas.cancelar' },
  facturacion: {
    abrirNuevaFactura: 'facturacion.crear', abrirPagar: 'facturacion.crear', abrirNuevaProforma: 'proformas.crear',
    abrirAnular: 'facturacion.anular|facturacion.anular_fe', confirmarAnulacion: 'facturacion.anular|facturacion.anular_fe',
    emitirSUNAT: 'facturacion.emitir_fe', emitirMasivo: 'facturacion.emitir_fe', confirmarEmisionSUNAT: 'facturacion.emitir_fe',
    'mostrarTab:proformas': 'proformas.ver',
  },
  gastos: {
    abrirNuevoGasto: 'gastos.crear', abrirEditarGasto: 'gastos.editar', abrirAnular: 'gastos.anular', abrirTipos: 'gastos.categorias',
  },
  consentimientos: {
    generarDocumento: 'consentimientos.crear', marcarFirmado: 'consentimientos.firmar',
    abrirNuevaPlantilla: 'consentimientos.plantillas', editarPlantilla: 'consentimientos.plantillas',
    guardarPlantilla: 'consentimientos.plantillas', generarPromptIA: 'consentimientos.plantillas',
  },
  usuarios: { abrirModalNuevo: 'usuarios.crear', abrirModalEditar: 'usuarios.editar', toggleUsuario: 'usuarios.toggle' },
  asistencia: {
    marcarAsistencia: 'asistencia.marcar', abrirModalTurno: 'asistencia.turnos', abrirModalLote: 'asistencia.turnos',
    editarTurno: 'asistencia.turnos', eliminarTurno: 'asistencia.turnos', 'mostrarTab:reporte': 'asistencia.reporte',
  },
  configuracion: { guardar: 'configuracion.editar' },
  reportes: { descargarExcel: 'reportes.exportar', descargarPDF: 'reportes.exportar' },
  'punto-venta': { pvCrearCliente: 'propietarios.crear' },
  caja: { 'guardarCierre:true': 'caja.cerrar', 'guardarCierre:false': 'caja.crear_borrador' },
  servicios: { abrirNuevo: 'servicios.crear', abrirEditar: 'servicios.editar', toggleServicio: 'servicios.editar' },
};

function _paginaUI() {
  return (location.pathname.split('/').pop() || '').replace(/\.html$/, '') || 'dashboard';
}
function _permisoDeOnclick(mapa, txt) {
  const m = /^\s*(?:event\.stopPropagation\(\)\s*;\s*)?([A-Za-z_$][\w$]*)\s*\(\s*([^,)]*)/.exec(txt || '');
  if (!m) return null;
  const arg = m[2].trim().replace(/^[\\'"]+|[\\'"]+$/g, '');
  return mapa[m[1] + ':' + arg] || mapa[m[1]] || null;
}
function _revisarAccion(el, mapa) {
  const perm = _permisoDeOnclick(mapa, el.getAttribute('onclick'));
  if (perm) el.classList.toggle('sin-permiso', !puedeAlguno(perm));
}
/** Oculta (o vuelve a mostrar) los botones de acción de la pantalla según los permisos. */
function aplicarAccionesUI(root) {
  if (!permisosActuales()) return;              // sin permisos (API anterior): no se toca nada
  const mapa = ACCIONES_UI[_paginaUI()];
  if (!mapa) return;
  root = root || document;
  if (root.nodeType === 1 && root.hasAttribute('onclick')) _revisarAccion(root, mapa);
  if (root.querySelectorAll) root.querySelectorAll('[onclick]').forEach(el => _revisarAccion(el, mapa));
}
(function vigilarAccionesUI() {
  if (typeof MutationObserver === 'undefined') return;
  new MutationObserver(muts => {
    if (!permisosActuales() || !ACCIONES_UI[_paginaUI()]) return;
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) aplicarAccionesUI(n);
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('permisos:cargados', () => aplicarAccionesUI(document));
  document.addEventListener('DOMContentLoaded', () => aplicarAccionesUI(document));
})();

/**
 * Oculta los elementos con data-permiso="modulo.accion|otro.permiso" que el usuario no puede usar.
 * Llamarla después de pintar contenido dinámico; initPage la llama al cargar los permisos.
 */
function aplicarPermisosDOM(root) {
  (root || document).querySelectorAll('[data-permiso]').forEach(el => {
    const ok = puedeAlguno(el.getAttribute('data-permiso'));
    if (!ok) { el.hidden = true; el.setAttribute('data-permiso-oculto', '1'); }
    else if (el.hasAttribute('data-permiso-oculto')) { el.hidden = false; el.removeAttribute('data-permiso-oculto'); }
  });
}

// Helpers de color
function ajustarColor(hex, amount) {
  try {
    const num = parseInt(hex.replace('#',''), 16);
    const r = Math.min(255, Math.max(0, (num >> 16) + amount));
    const g = Math.min(255, Math.max(0, ((num >> 8) & 0xff) + amount));
    const b = Math.min(255, Math.max(0, (num & 0xff) + amount));
    return '#' + ((1<<24)+(r<<16)+(g<<8)+b).toString(16).slice(1);
  } catch { return hex; }
}

function hexToRgba(hex, alpha) {
  try {
    const num = parseInt(hex.replace('#',''), 16);
    const r = (num >> 16) & 255, g = (num >> 8) & 255, b = num & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  } catch { return hex; }
}

function getBranding() { return _branding; }

function vconfirm({ titulo = '¿Confirmas esta acción?', mensaje = '', labelOk = 'Confirmar', labelCancel = 'Cancelar', tipo = 'warning' } = {}) {
  return new Promise(resolve => {
    document.getElementById('__vconfirm')?.remove();

    const colors = {
      warning : { bg:'#fffbeb', border:'#fde68a', icon:'⚠️',  btn:'background:#f59e0b;color:#fff' },
      danger  : { bg:'#fff1f2', border:'#fecdd3', icon:'🚨',  btn:'background:#e11d48;color:#fff' },
      info    : { bg:'#eff6ff', border:'#bfdbfe', icon:'ℹ️',  btn:'background:#1d4ed8;color:#fff' },
      success : { bg:'#f0fdf4', border:'#bbf7d0', icon:'✅',  btn:'background:#15803d;color:#fff' },
    };
    const c = colors[tipo] || colors.warning;

    const overlay = document.createElement('div');
    overlay.id = '__vconfirm';
    overlay.style.cssText = `position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;
      display:flex;align-items:center;justify-content:center;padding:1rem;
      animation:fadeIn .15s ease`;

    overlay.innerHTML = `
      <div style="background:#fff;border-radius:1.25rem;box-shadow:0 24px 64px rgba(0,0,0,.15);
        max-width:420px;width:100%;overflow:hidden;animation:slideUp .2s ease">
        <div style="background:${c.bg};border-bottom:1px solid ${c.border};
          padding:1.25rem 1.5rem;display:flex;align-items:center;gap:.85rem">
          <span style="font-size:1.5rem">${c.icon}</span>
          <p style="font-weight:700;font-size:.95rem;margin:0;color:#1a2e28">${titulo}</p>
        </div>
        ${mensaje ? `<div style="padding:1.1rem 1.5rem;font-size:.85rem;color:#4b5563;line-height:1.6">${mensaje}</div>` : ''}
        <div style="padding:1rem 1.5rem;display:flex;justify-content:flex-end;gap:.6rem;
          border-top:1px solid #f3f4f6">
          <button id="__vconfirm-cancel" style="padding:.55rem 1.2rem;border:1.5px solid #e5e7eb;
            background:#fff;border-radius:.75rem;font-size:.84rem;font-weight:600;cursor:pointer;
            color:#374151;font-family:inherit;transition:all .15s">
            ${labelCancel}
          </button>
          <button id="__vconfirm-ok" style="padding:.55rem 1.4rem;border:none;border-radius:.75rem;
            font-size:.84rem;font-weight:700;cursor:pointer;font-family:inherit;
            ${c.btn};transition:all .15s">
            ${labelOk}
          </button>
        </div>
      </div>`;

    if (!document.getElementById('__vconfirm-style')) {
      const style = document.createElement('style');
      style.id = '__vconfirm-style';
      style.textContent = `
        @keyframes fadeIn  { from{opacity:0} to{opacity:1} }
        @keyframes slideUp { from{transform:translateY(12px);opacity:0} to{transform:translateY(0);opacity:1} }
        #__vconfirm-cancel:hover { background:#f9fafb!important; }
        #__vconfirm-ok:hover { opacity:.9; transform:translateY(-1px); }
      `;
      document.head.appendChild(style);
    }

    document.body.appendChild(overlay);

    const cleanup = (result) => {
      overlay.style.opacity = '0';
      overlay.style.transition = 'opacity .15s';
      setTimeout(() => overlay.remove(), 150);
      resolve(result);
    };

    document.getElementById('__vconfirm-ok').onclick     = () => cleanup(true);
    document.getElementById('__vconfirm-cancel').onclick = () => cleanup(false);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
    document.addEventListener('keydown', function esc(e) {
      if (e.key === 'Escape') { cleanup(false); document.removeEventListener('keydown', esc); }
      if (e.key === 'Enter')  { cleanup(true);  document.removeEventListener('keydown', esc); }
    });
  });
}

// ── Manejo centralizado de errores de API ─────────────────────────
function apiError(status, message) {
  if (status === 403) {
    toast('🔒 No tienes permisos para realizar esta acción.', 'warning', 5000);
  } else if (status === 401) {
    toast('⏱️ Tu sesión ha expirado. Vuelve a iniciar sesión.', 'danger', 5000);
    setTimeout(() => { localStorage.clear(); window.location.href = 'login.html'; }, 2000);
  } else if (status === 404) {
    toast('🔍 Registro no encontrado.', 'warning');
  } else if (status === 422) {
    toast(`⚠️ ${message || 'Datos inválidos.'}`, 'warning');
  } else if (status >= 500) {
    toast('🔧 Error del servidor. Intenta de nuevo.', 'danger');
  } else {
    toast(message || 'Ocurrió un error inesperado.', 'danger');
  }
}

// ── Marca guardada: se aplica al cargar shared.js (en <head>) para que la página
//    no aparezca con el verde por defecto mientras llega /branding
try {
  const _bc = JSON.parse(localStorage.getItem('vet_brand_colors') || 'null');
  if (_bc) aplicarBranding(_bc);
} catch {}
