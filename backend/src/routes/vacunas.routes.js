'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditLog, auditMiddleware, auditAuth } = require('../middlewares/audit.middleware');
const { leerCitaProxima, crearCitaProxima, enlazarCita, avisarCitaNueva, textoCita, selectCita } = require('../services/cita-proxima.service');


const { sqlViva, bloqueoFallecida } = require('../services/mascota.service');

const router = Router();
router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const { mascota_id, proximas } = req.query;
    const ci = await selectCita(req, 'vacunas', 'v');
    let sql = `SELECT v.*, u.nombre AS veterinario_nombre,
                      m.nombre AS mascota_nombre${ci.cols}
               FROM vacunas v
               JOIN usuarios u ON u.id = v.veterinario_id
               JOIN mascotas m ON m.id = v.mascota_id${ci.join}
               WHERE 1=1`;
    const params = [];
    if (mascota_id) { sql += ' AND v.mascota_id = ?'; params.push(mascota_id); }
    if (proximas)   { sql += ' AND v.proxima_dosis BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)' + await sqlViva(req); }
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
    const bloqueo = await bloqueoFallecida(req, mascota_id, fecha_aplicacion);
    if (bloqueo) return res.status(409).json(bloqueo);
    // Cita de la próxima dosis (opcional): por defecto el día de la próxima dosis
    const cp = await leerCitaProxima(req,
      req.body.cita_proxima && { fecha: proxima_dosis, ...req.body.cita_proxima },
      { tipo: 'vacuna', motivo: `Vacuna: ${nombre}`, fechaMinima: fecha_aplicacion,
        notas: `Próxima dosis de ${nombre} (agendada al registrar la vacuna)` });
    if (cp?.error) return res.status(cp.status).json({ success: false, code: cp.code, message: cp.message });

    const out = await req.db.withTransaction(async (conn) => {
      const [ins] = await conn.execute(
        `INSERT INTO vacunas (mascota_id, veterinario_id, nombre, fabricante, lote, fecha_aplicacion, proxima_dosis, notas)
         VALUES (?,?,?,?,?,?,?,?)`,
        [mascota_id, req.user.id, nombre, fabricante||null, lote||null, fecha_aplicacion, proxima_dosis||null, notas||null]
      );
      if (cita_id) await conn.execute("UPDATE citas SET estado='completada' WHERE id=?", [cita_id]);
      const cita = cp ? await crearCitaProxima(conn, req, cp, mascota_id) : null;
      if (cita) await enlazarCita(conn, req, 'vacunas', ins.insertId, cita.id);
      return { id: ins.insertId, cita };
    });
    await avisarCitaNueva(req, out.cita);
    return res.status(201).json({ success: true, data: { id: out.id, cita_proxima_id: out.cita?.id || null },
      message: 'Vacuna registrada' + textoCita(out.cita) + '.' });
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