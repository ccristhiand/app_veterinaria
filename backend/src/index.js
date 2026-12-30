'use strict';
require('dotenv').config();
const http       = require('http');
const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');
const { Server } = require('socket.io');
const logger                = require('./config/logger');
const { testMasterConnection } = require('./config/masterDB');
const { initSocket }        = require('./sockets');
const { resolveTenant }     = require('./middlewares/tenant.middleware');
const { adminAuth, ADMIN_SECRET } = require('./middlewares/admin.middleware');
const jwt                   = require('jsonwebtoken');
// ── Rutas ────────────────────────────────────────────────────────
const authRoutes        = require('./routes/auth.routes');
const tenantRoutes      = require('./routes/tenant.routes');
const propietarioRoutes = require('./routes/propietarios.routes');
const mascotaRoutes     = require('./routes/mascotas.routes');
const mascotaFotoRoutes = require('./routes/mascotas-foto.routes');   // ← NUEVO: foto de perfil de la mascota
const citaRoutes        = require('./routes/citas.routes');
const historiaRoutes    = require('./routes/historia.routes');
const inventarioRoutes  = require('./routes/inventario.routes');
const comprasRoutes     = require('./routes/compras.routes');
const trasladosRoutes   = require('./routes/traslados.routes');
const notifRoutes       = require('./routes/notificaciones.routes');
const usuarioRoutes     = require('./routes/usuarios.routes');
const vacunaRoutes      = require('./routes/vacunas.routes');
const esteticaRoutes    = require('./routes/estetica.routes');
const empresaRoutes     = require('./routes/empresa.routes');
const facturasRoutes    = require('./routes/facturas.routes');
const serviciosRoutes   = require('./routes/servicios.routes');
const reportesRoutes    = require('./routes/reportes.routes');
const cajaRoutes             = require('./routes/caja.routes');
const gastosRoutes           = require('./routes/gastos.routes');
const carnetRoutes           = require('./routes/carnet.routes');
const consentimientosRoutes  = require('./routes/consentimientos.routes');
const brandingRoutes         = require('./routes/branding.routes');
const { router: permisosAdminRoutes } = require('./routes/permisos.routes');
const permisosClinicaRoutes  = require('./routes/permisos-clinica.routes');
const rolesRoutes            = require('./routes/roles.routes');
const feRoutes               = require('./routes/fe.routes');
const waRoutes               = require('./routes/wa.routes');
const desparasitacionesRoutes = require('./routes/desparasitaciones.routes');
const sedesRoutes             = require('./routes/sedes.routes');   // ← NUEVO
const asistenciaRoutes        = require('./routes/asistencia.routes'); // ← NUEVO
const integracionRoutes       = require('./routes/integracion.routes');
const informesMedicosRoutes   = require('./routes/informes-medicos.routes');
const examenesRoutes          = require('./routes/examenes.routes');   // ← NUEVO: exámenes en atenciones/seguimientos
const proformasRoutes         = require('./routes/proformas.routes');  // ← NUEVO: proformas / cotizaciones
const puntoVentaRoutes        = require('./routes/punto-venta.routes'); // ← NUEVO: punto de venta
const waMetaRoutes            = require('./routes/wa-meta.routes');     // ← NUEVO: WhatsApp Meta (API oficial)
// Panel admin SaaS
const adminRoutes        = require('./routes/admin.routes');
const adminLogsRoutes    = require('./routes/admin_logs.routes');
const adminBackupRoutes  = require('./routes/admin_backup.routes');
const adminFeRoutes      = require('./routes/admin_fe.routes');
const adminWaRoutes      = require('./routes/admin_wa.routes');
const adminServidorRoutes = require('./routes/admin_servidor.routes');

const app    = express();
const server = http.createServer(app);

// Confiar en el proxy de Nginx para obtener IP real del cliente
app.set('trust proxy', 1);

// ── CORS dinámico por tenant ──────────────────────────────────────
const corsOptions = {
  origin: true,
  credentials: true,
};

// ── Socket.io ────────────────────────────────────────────────────
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'], credentials: true },
  pingTimeout: 60000, pingInterval: 25000,
});
app.set('io', io);
initSocket(io);

// ── Middlewares globales ─────────────────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc : ["'self'"],
      scriptSrc  : ["'self'", "'unsafe-inline'", "cdn.tailwindcss.com", "cdn.socket.io"],
      styleSrc   : ["'self'", "'unsafe-inline'", "fonts.googleapis.com", "cdn.tailwindcss.com"],
      fontSrc    : ["'self'", "fonts.gstatic.com"],
      imgSrc     : ["'self'", "data:", "blob:", "*.blob.core.windows.net"],
      connectSrc : ["'self'", "wss:", "ws:"],
      frameSrc   : ["'none'"],
    },
  },
}));
app.use(cors(corsOptions));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev', { stream: { write: msg => logger.http(msg.trim()) } }));
}

// Rate limit global
app.use(rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
  max     : parseInt(process.env.RATE_LIMIT_MAX       || '200',    10),
  standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Demasiadas peticiones.' },
  keyGenerator: (req) => {
    // Si hay token JWT válido, limitar por tenant + usuario (no por IP)
    // Así 10 usuarios de la misma clínica en la misma red no se bloquean entre sí.
    // Se verifica la firma: con jwt.decode bastaba inventar un id para saltarse el límite.
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      const token = auth.slice(7);
      try {
        const payload = jwt.verify(token, ADMIN_SECRET);
        if (payload?.id) return `admin:${payload.id}`;
      } catch {}
      try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        if (payload?.id) return `${req.hostname}:user:${payload.id}`;
      } catch {}
    }
    // Sin token (login, branding, etc.) → por hostname + ip
    return `${req.hostname}:${req.ip}`;
  },
}));

// ── Healthcheck (sin tenant) ──────────────────────────────────────
app.get('/health', (_req, res) =>
  res.json({ status: 'ok', uptime: process.uptime(), version: '2.0.0' })
);

// ── Favicon dinámico por tenant ───────────────────────────────────
app.get('/favicon.ico', async (req, res) => {
  try {
    const { masterQuery } = require('./config/masterDB');
    const host = req.headers['x-forwarded-host'] || req.hostname || '';
    const [config] = await masterQuery(
      `SELECT tc.logo_url, tc.favicon_url
       FROM tenants t
       JOIN tenant_config tc ON tc.tenant_id = t.id
       WHERE t.subdominio = ? LIMIT 1`, [host]
    );
    const iconUrl = config?.favicon_url || config?.logo_url;
    if (iconUrl) return res.redirect(302, iconUrl);
    res.status(204).end();
  } catch { res.status(204).end(); }
});

// ── Panel admin SaaS (sin tenant middleware) ──────────────────────
// Login admin: límite estricto por IP (anti fuerza bruta); no se salta en development
app.use('/admin/api/login', rateLimit({
  windowMs: parseInt(process.env.ADMIN_LOGIN_RATE_WINDOW_MS || String(15 * 60 * 1000), 10),
  max     : parseInt(process.env.ADMIN_LOGIN_RATE_MAX       || '10', 10),
  standardHeaders: true,
  legacyHeaders  : false,
  message: { success: false, message: 'Demasiados intentos de inicio de sesión. Espera unos minutos.' },
  keyGenerator: (req) => req.ip,
  skipSuccessfulRequests: true,
}));
// adminAuth protege TODO /admin/api (salvo POST /login) antes de montar los routers
app.use('/admin/api',         adminAuth);
app.use('/admin/api/logs',    adminLogsRoutes);
app.use('/admin/api/backups', adminBackupRoutes);
app.use('/admin/api/fe',      adminFeRoutes);
app.use('/admin/api/wa',      adminWaRoutes);
app.use('/admin/api/servidor', adminServidorRoutes);
app.use('/admin/api',         adminRoutes);

// ── Rate limit estricto para login (anti fuerza bruta) ───────────
app.use('/api/v1/auth/login', rateLimit({
  windowMs: parseInt(process.env.LOGIN_RATE_WINDOW_MS || String(5 * 60 * 1000), 10),
  max     : parseInt(process.env.LOGIN_RATE_MAX       || '30', 10),
  standardHeaders: true,
  legacyHeaders  : false,
  message: { success: false, message: 'Demasiados intentos de inicio de sesión. Espera unos minutos.' },
  keyGenerator: (req) => req.ip,
  skip: (req) => process.env.NODE_ENV === 'development',
}));

// ── Resolver tenant para todas las rutas de la API ────────────────
app.use('/api', resolveTenant);
const API = '/api/v1';
app.use(`${API}/auth`,             authRoutes);
app.use(`${API}/tenant`,           tenantRoutes);
app.use(`${API}/propietarios`,     propietarioRoutes);
app.use(`${API}/mascotas`,         mascotaRoutes);
app.use(`${API}/mascotas`,         mascotaFotoRoutes);        // ← NUEVO: /mascotas/:id/foto
app.use(`${API}/citas`,            citaRoutes);
app.use(`${API}/historia`,         historiaRoutes);
app.use(`${API}/historia`,         informesMedicosRoutes);    // ← v34: /historia/:id/informes
app.use(`${API}/inventario/compras`, comprasRoutes);         // ← antes de /inventario (choca con /:id)
app.use(`${API}/inventario/traslados`, trasladosRoutes);     // ← v32, también antes de /inventario
app.use(`${API}/inventario`,       inventarioRoutes);
app.use(`${API}/notificaciones`,   notifRoutes);
app.use(`${API}/usuarios`,         usuarioRoutes);
app.use(`${API}/vacunas`,          vacunaRoutes);
app.use(`${API}/estetica`,         esteticaRoutes);
app.use(`${API}/empresa`,          empresaRoutes);
app.use(`${API}/facturas`,         facturasRoutes);
app.use(`${API}/servicios`,        serviciosRoutes);
app.use(`${API}/reportes`,         reportesRoutes);
app.use(`${API}/caja`,             cajaRoutes);
app.use(`${API}/gastos`,           gastosRoutes);
app.use(`${API}/carnet`,           carnetRoutes);
app.use(`${API}/consentimientos`,  consentimientosRoutes);
app.use(`${API}/branding`,         brandingRoutes);
app.use('/admin/api/permisos',     permisosAdminRoutes);
app.use(`${API}/permisos`,         permisosClinicaRoutes);   // permisos del usuario (rol ∩ plan)
app.use(`${API}/roles`,            rolesRoutes);             // roles configurables de la clínica
app.use(`${API}/fe`,               feRoutes);
app.use(`${API}/wa`,               waRoutes);
app.use(`${API}/desparasitaciones`, desparasitacionesRoutes);
app.use(`${API}/sedes`,            sedesRoutes);             // ← NUEVO
app.use(`${API}/asistencia`,      asistenciaRoutes);         // ← NUEVO
app.use(`${API}/integracion`,      integracionRoutes);
app.use(`${API}/examenes`,         examenesRoutes);           // ← NUEVO
app.use(`${API}/proformas`,        proformasRoutes);          // ← NUEVO: proformas
app.use(`${API}/punto-venta`,      puntoVentaRoutes);         // ← NUEVO: punto de venta
app.use(`${API}/wa-meta`,          waMetaRoutes);             // ← NUEVO: WhatsApp Meta (API oficial)

// ── 404 ───────────────────────────────────────────────────────────
app.use((_req, res) =>
  res.status(404).json({ success: false, message: 'Ruta no encontrada.' })
);

// ── Error handler ─────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  logger.error(err);
  const status  = err.status || err.statusCode || 500;
  const message = process.env.NODE_ENV === 'production' && status === 500
    ? 'Error interno del servidor.' : err.message;
  res.status(status).json({ success: false, message, ...(err.code && String(err.code).startsWith('SEDE') ? { code: err.code } : {}) });
});

// ── Boot ──────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '4000', 10);
(async () => {
  try {
    await testMasterConnection();
    server.listen(PORT, () => {
      logger.info(`🚀 VetClinic SaaS en http://localhost:${PORT}`);
      logger.info(`🌐 Modo multitenant activo`);
      try {
        const { iniciarBackupScheduler } = require('./jobs/backup.scheduler');
        iniciarBackupScheduler();
      } catch (e) {
        logger.warn('⚠️  Backup scheduler no disponible: ' + e.message);
      }
      require('./jobs/servidor.monitor').iniciarMonitorServidor()
        .catch(e => logger.warn('⚠️  Monitor del servidor no disponible: ' + e.message));
    });
  } catch (err) {
    logger.error('Error al iniciar:', err);
    process.exit(1);
  }
})();

module.exports = { app, server, io };