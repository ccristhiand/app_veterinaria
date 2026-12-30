'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditMiddleware } = require('../middlewares/audit.middleware');
const { bloqueoFallecida } = require('../services/mascota.service');

const router = Router();
// ── GET /api/v1/estetica/foto-publica/:fotoId?carnet=TOKEN ────────
// Endpoint público para el carnet digital — valida el token del carnet
router.get('/foto-publica/:fotoId', async (req, res, next) => {
  try {
    const connStr   = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const container = process.env.AZURE_STORAGE_CONTAINER || 'vet-fotos';
    if (!connStr) return res.status(500).end();

    // Validar que el token de carnet es válido
    const carnetToken = req.query.carnet;
    if (!carnetToken) return res.status(401).end();

    const [carnet] = await req.db.query(
      'SELECT id FROM carnets_digitales WHERE token = ? AND activo = 1',
      [carnetToken]
    );
    if (!carnet) return res.status(403).end();

    // Obtener foto
    const [foto] = await req.db.query(
      'SELECT url FROM estetica_fotos WHERE id = ?', [req.params.fotoId]
    );
    if (!foto) return res.status(404).end();

    const parts       = Object.fromEntries(connStr.split(';').map(p => { const [k,...v] = p.split('='); return [k, v.join('=')]; }));
    const accountName = parts.AccountName;
    const accountKey  = parts.AccountKey;
    const blobName    = foto.url.split(`/${container}/`)[1];
    if (!blobName) return res.status(400).end();

    // Pipe directo — no redirect
    const { BlobServiceClient: BSC2 } = require('@azure/storage-blob');
    const client2     = BSC2.fromConnectionString(connStr);
    const blobClient2 = client2.getContainerClient(container).getBlobClient(blobName);
    const download2   = await blobClient2.download();
    const ext2        = blobName.split('.').pop().toLowerCase();
    const mimeMap2    = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp' };
    res.setHeader('Content-Type', download2.contentType || mimeMap2[ext2] || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=300');
    download2.readableStreamBody.pipe(res);
  } catch (err) { next(err); }
});

router.use(authenticate);

// ── GET /api/v1/estetica ─────────────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const { mascota_id, fecha } = req.query;
    let sql = `SELECT s.*, m.nombre AS mascota_nombre, m.especie,
                      CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
                      u.nombre AS atendido_por_nombre
               FROM servicios_estetica s
               JOIN mascotas m ON m.id = s.mascota_id
               JOIN propietarios p ON p.id = m.propietario_id
               JOIN usuarios u ON u.id = s.atendido_por_id
               WHERE 1=1`;
    const params = [];
    if (mascota_id) { sql += ' AND s.mascota_id = ?'; params.push(mascota_id); }
    if (fecha)      { sql += ' AND s.fecha = ?';      params.push(fecha); }
    sql += ' ORDER BY s.fecha DESC, s.created_at DESC';
    const rows = await req.db.query(sql, params);

    // Cargar fotos de cada servicio
    for (const s of rows) {
      s.fotos = await req.db.query(
        'SELECT * FROM estetica_fotos WHERE estetica_id = ? ORDER BY momento, created_at ASC',
        [s.id]
      );
    }

    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── GET /api/v1/estetica/:id ──────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const [s] = await req.db.query(
      `SELECT s.*, m.nombre AS mascota_nombre, m.especie,
              CONCAT(p.nombre,' ',p.apellido) AS propietario_nombre,
              u.nombre AS atendido_por_nombre
       FROM servicios_estetica s
       JOIN mascotas m ON m.id = s.mascota_id
       JOIN propietarios p ON p.id = m.propietario_id
       JOIN usuarios u ON u.id = s.atendido_por_id
       WHERE s.id = ?`, [req.params.id]
    );
    if (!s) return res.status(404).json({ success: false, message: 'Servicio no encontrado.' });
    s.fotos = await req.db.query(
      'SELECT * FROM estetica_fotos WHERE estetica_id = ? ORDER BY momento, created_at ASC',
      [s.id]
    );
    return res.json({ success: true, data: s });
  } catch (err) { next(err); }
});

// ── POST /api/v1/estetica ─────────────────────────────────────────
router.post('/', requirePermiso('estetica.crear'), auditMiddleware('estetica:creado', 'estetica'), async (req, res, next) => {
  try {
    const { mascota_id, cita_id, fecha, tipo_bano, incluye_corte, incluye_unas,
            incluye_dental, productos, precio, observaciones } = req.body;
    if (!mascota_id || !fecha)
      return res.status(422).json({ success: false, message: 'mascota_id y fecha requeridos.' });
    const bloqueo = await bloqueoFallecida(req, mascota_id, fecha);
    if (bloqueo) return res.status(409).json(bloqueo);
    // Sede del servicio: la de su cita o, sin cita, la activa o la principal del usuario
    let sedeServicio = req.sede.activa || req.sede.principal;
    if (cita_id) {
      const [cita] = await req.db.query('SELECT sede_id FROM citas WHERE id = ?', [cita_id]);
      if (cita?.sede_id) sedeServicio = cita.sede_id;
    }
    const result = await req.db.query(
      `INSERT INTO servicios_estetica
         (mascota_id, atendido_por_id, cita_id, fecha, tipo_bano,
          incluye_corte, incluye_unas, incluye_dental, productos, precio, observaciones, sede_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [mascota_id, req.user.id, cita_id||null, fecha, tipo_bano||'basico',
       incluye_corte?1:0, incluye_unas?1:0, incluye_dental?1:0,
       productos||null, precio||null, observaciones||null, sedeServicio]
    );
    if (cita_id) {
      await req.db.query("UPDATE citas SET estado='completada' WHERE id=?", [cita_id]);
    }
    return res.status(201).json({ success: true, data: { id: result.insertId } });
  } catch (err) { next(err); }
});

// ── PUT /api/v1/estetica/:id ──────────────────────────────────────
router.put('/:id', requirePermiso('estetica.editar'), auditMiddleware('estetica:actualizado', 'estetica'), async (req, res, next) => {
  try {
    const { fecha, tipo_bano, incluye_corte, incluye_unas,
            incluye_dental, productos, precio, observaciones } = req.body;
    await req.db.query(
      `UPDATE servicios_estetica SET fecha=?, tipo_bano=?, incluye_corte=?,
        incluye_unas=?, incluye_dental=?, productos=?, precio=?, observaciones=?
       WHERE id=?`,
      [fecha, tipo_bano||'basico', incluye_corte?1:0, incluye_unas?1:0,
       incluye_dental?1:0, productos||null, precio||null, observaciones||null, req.params.id]
    );
    return res.json({ success: true, message: 'Servicio actualizado.' });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/estetica/:id ───────────────────────────────────
router.delete('/:id', requirePermiso('estetica.eliminar'), async (req, res, next) => {
  try {
    const [servicio] = await req.db.query('SELECT id FROM servicios_estetica WHERE id = ?', [req.params.id]);
    if (!servicio) return res.status(404).json({ success: false, message: 'Servicio no encontrado.' });

    // Eliminar fotos de Azure antes de borrar los registros
    try {
      const { BlobServiceClient } = require('@azure/storage-blob');
      const connStr   = process.env.AZURE_STORAGE_CONNECTION_STRING;
      const container = process.env.AZURE_STORAGE_CONTAINER || 'vet-fotos';
      if (connStr) {
        const fotos = await req.db.query('SELECT url FROM estetica_fotos WHERE estetica_id = ?', [req.params.id]);
        const client = BlobServiceClient.fromConnectionString(connStr);
        const contClient = client.getContainerClient(container);
        for (const foto of fotos) {
          const blobName = foto.url.split(`/${container}/`)[1];
          if (blobName) await contClient.deleteBlob(blobName).catch(() => {});
        }
      }
    } catch {}

    await req.db.query('DELETE FROM estetica_fotos WHERE estetica_id = ?', [req.params.id]);
    await req.db.query('DELETE FROM servicios_estetica WHERE id = ?', [req.params.id]);
    return res.json({ success: true, message: 'Servicio de estética eliminado.' });
  } catch (err) { next(err); }
});

// ── POST /api/v1/estetica/upload — sube foto via backend a Azure ──
// El navegador manda la foto como multipart/form-data al backend
// El backend la sube a Azure y devuelve la URL pública
router.post('/upload', requirePermiso('estetica.crear', 'estetica.editar'), async (req, res, next) => {
  try {
    const { BlobServiceClient } = require('@azure/storage-blob');
    const multer = require('multer');

    const connStr   = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const container = process.env.AZURE_STORAGE_CONTAINER || 'vet-fotos';

    if (!connStr) return res.status(500).json({ success: false, message: 'Azure Storage no configurado.' });

    // Usar multer en memoria para procesar el archivo
    const upload = multer({
      storage: multer.memoryStorage(),
      limits : { fileSize: 10 * 1024 * 1024 }, // 10MB máximo
      fileFilter: (_req, file, cb) => {
        if (!file.mimetype.startsWith('image/')) {
          return cb(new Error('Solo se permiten imágenes.'));
        }
        cb(null, true);
      },
    }).single('foto');

    // Procesar el archivo con multer
    await new Promise((resolve, reject) => {
      upload(req, res, (err) => { if (err) reject(err); else resolve(); });
    });

    if (!req.file) return res.status(422).json({ success: false, message: 'No se recibió ningún archivo.' });

    const tenant   = req.tenant?.slug || 'default';
    const fecha    = new Date().toISOString().split('T')[0];
    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const blobName = `${tenant}/${fecha}/${Date.now()}_${safeName}`;

    // Subir a Azure desde el backend
    const client    = BlobServiceClient.fromConnectionString(connStr);
    const contClient = client.getContainerClient(container);
    const blobClient = contClient.getBlockBlobClient(blobName);

    await blobClient.uploadData(req.file.buffer, {
      blobHTTPHeaders: { blobContentType: req.file.mimetype },
    });

    const parts       = Object.fromEntries(connStr.split(';').map(p => { const [k,...v] = p.split('='); return [k, v.join('=')]; }));
    const accountName = parts.AccountName;
    const publicUrl   = `https://${accountName}.blob.core.windows.net/${container}/${blobName}`;

    return res.json({
      success: true,
      data: { public_url: publicUrl, blob_name: blobName },
    });
  } catch (err) { next(err); }
});




// ── GET /api/v1/estetica/foto/:fotoId — sirve foto via pipe ─────────
// El backend descarga de Azure y hace pipe al navegador
// Así nunca se expone la URL de Azure ni hay problemas de CORS/ORB
router.get('/foto/:fotoId', async (req, res, next) => {
  try {
    const { BlobServiceClient } = require('@azure/storage-blob');

    const connStr   = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const container = process.env.AZURE_STORAGE_CONTAINER || 'vet-fotos';

    if (!connStr) return res.status(500).end();

    const [foto] = await req.db.query(
      'SELECT url, nombre_archivo FROM estetica_fotos WHERE id = ?', [req.params.fotoId]
    );
    if (!foto) return res.status(404).end();

    const blobName = foto.url.split(`/${container}/`)[1];
    if (!blobName) return res.status(400).end();

    // Descargar directamente desde Azure con el SDK (usa las credenciales del servidor)
    const client     = BlobServiceClient.fromConnectionString(connStr);
    const blobClient = client.getContainerClient(container).getBlobClient(blobName);

    const download = await blobClient.download();

    // Detectar content-type por extensión si no viene del blob
    const ext = blobName.split('.').pop().toLowerCase();
    const mimeMap = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', webp:'image/webp', heic:'image/heic' };
    const contentType = download.contentType || mimeMap[ext] || 'image/jpeg';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=300'); // cache 5 min en el navegador

    // Pipe del stream de Azure al response
    download.readableStreamBody.pipe(res);
  } catch (err) { next(err); }
});

// ── POST /api/v1/estetica/:id/fotos — guardar URL de foto ─────────
router.post('/:id/fotos', requirePermiso('estetica.crear', 'estetica.editar'), async (req, res, next) => {
  try {
    const { momento, url, nombre_archivo } = req.body;

    if (!['antes','despues'].includes(momento))
      return res.status(422).json({ success: false, message: 'momento debe ser "antes" o "despues".' });
    if (!url)
      return res.status(422).json({ success: false, message: 'url requerida.' });

    const [existe] = await req.db.query('SELECT id FROM servicios_estetica WHERE id = ?', [req.params.id]);
    if (!existe) return res.status(404).json({ success: false, message: 'Servicio no encontrado.' });

    const result = await req.db.query(
      'INSERT INTO estetica_fotos (estetica_id, momento, url, nombre_archivo) VALUES (?,?,?,?)',
      [req.params.id, momento, url, nombre_archivo || null]
    );

    return res.status(201).json({
      success: true,
      message: 'Foto guardada.',
      data: { id: result.insertId, url, momento },
    });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/estetica/fotos/:fotoId — eliminar foto ─────────
router.delete('/fotos/:fotoId', requirePermiso('estetica.eliminar'), async (req, res, next) => {
  try {
    const [foto] = await req.db.query('SELECT * FROM estetica_fotos WHERE id = ?', [req.params.fotoId]);
    if (!foto) return res.status(404).json({ success: false, message: 'Foto no encontrada.' });

    // Opcional: eliminar de Azure también
    try {
      const { BlobServiceClient } = require('@azure/storage-blob');
      const connStr   = process.env.AZURE_STORAGE_CONNECTION_STRING;
      const container = process.env.AZURE_STORAGE_CONTAINER || 'vet-fotos';
      if (connStr && foto.nombre_archivo) {
        const client = BlobServiceClient.fromConnectionString(connStr);
        const tenant = req.tenant?.slug || 'default';
        await client.getContainerClient(container).deleteBlob(foto.url.split(`/${container}/`)[1]).catch(() => {});
      }
    } catch {}

    await req.db.query('DELETE FROM estetica_fotos WHERE id = ?', [req.params.fotoId]);
    return res.json({ success: true, message: 'Foto eliminada.' });
  } catch (err) { next(err); }
});

module.exports = router;