'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditLog, auditMiddleware, auditAuth } = require('../middlewares/audit.middleware');


const router = Router();
router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const { mascota_id, proximas } = req.query;
    let sql = `SELECT v.*, u.nombre AS veterinario_nombre,
                      m.nombre AS mascota_nombre
               FROM vacunas v
               JOIN usuarios u ON u.id = v.veterinario_id
               JOIN mascotas m ON m.id = v.mascota_id
               WHERE 1=1`;
    const params = [];
    if (mascota_id) { sql += ' AND v.mascota_id = ?'; params.push(mascota_id); }
    if (proximas)   { sql += ' AND v.proxima_dosis BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)'; }
    sql += ' ORDER BY v.fecha_aplicacion DESC';
    const rows = await req.db.query(sql, params);
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

router.post('/', requirePermiso('preventivo.crear'), auditMiddleware('vacunas:creado', 'vacunas'), async (req, res, next) => {
  try {
    const { mascota_id, cita_id, nombre, fabricante, lote, fecha_aplicacion, proxima_dosis, notas } = req.body;
    if (!mascota_id || !nombre || !fecha_aplicacion)
      return res.status(422).json({ success: false, message: 'mascota_id, nombre y fecha requeridos.' });
    const result = await req.db.query(
      `INSERT INTO vacunas (mascota_id, veterinario_id, nombre, fabricante, lote, fecha_aplicacion, proxima_dosis, notas)
       VALUES (?,?,?,?,?,?,?,?)`,
      [mascota_id, req.user.id, nombre, fabricante||null, lote||null, fecha_aplicacion, proxima_dosis||null, notas||null]
    );
    if (cita_id) {
      await req.db.query("UPDATE citas SET estado='completada' WHERE id=?", [cita_id]);
    }
    return res.status(201).json({ success: true, data: { id: result.insertId } });
  } catch (err) { next(err); }
});

router.put('/:id', requirePermiso('preventivo.editar'), auditMiddleware('vacunas:actualizado', 'vacunas'), async (req, res, next) => {
  try {
    const { nombre, fabricante, lote, fecha_aplicacion, proxima_dosis, notas } = req.body;
    await req.db.query(
      `UPDATE vacunas SET nombre=?, fabricante=?, lote=?, fecha_aplicacion=?, proxima_dosis=?, notas=?
       WHERE id=?`,
      [nombre, fabricante||null, lote||null, fecha_aplicacion, proxima_dosis||null, notas||null, req.params.id]
    );
    return res.json({ success: true, message: 'Vacuna actualizada.' });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/vacunas/:id ────────────────────────────────
router.delete('/:id', requirePermiso('preventivo.eliminar'), async (req, res, next) => {
  try {
    const [vacuna] = await req.db.query('SELECT id FROM vacunas WHERE id = ?', [req.params.id]);
    if (!vacuna) return res.status(404).json({ success: false, message: 'Vacuna no encontrada.' });
    await req.db.query('DELETE FROM vacunas WHERE id = ?', [req.params.id]);
    return res.json({ success: true, message: 'Vacuna eliminada.' });
  } catch (err) { next(err); }
});

module.exports = router;