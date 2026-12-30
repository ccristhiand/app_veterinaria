'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { leerCitaProxima, crearCitaProxima, enlazarCita, avisarCitaNueva, textoCita, selectCita } = require('../services/cita-proxima.service');

const { bloqueoFallecida } = require('../services/mascota.service');

const router = Router();
router.use(authenticate);

// ── GET /api/v1/desparasitaciones?mascota_id=X ───────────────
router.get('/', async (req, res, next) => {
  try {
    const { mascota_id } = req.query;
    if (!mascota_id) return res.status(422).json({ success: false, message: 'mascota_id requerido' });

    const ci = await selectCita(req, 'desparasitaciones', 'd');
    const rows = await req.db.query(
      `SELECT d.*, u.nombre AS veterinario_nombre${ci.cols}
       FROM desparasitaciones d
       JOIN usuarios u ON u.id = d.veterinario_id${ci.join}
       WHERE d.mascota_id = ?
       ORDER BY d.fecha_aplicacion DESC`,
      [mascota_id]
    );
    return res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

// ── POST /api/v1/desparasitaciones ───────────────────────────
router.post('/', requirePermiso('preventivo.crear'), async (req, res, next) => {
  try {
    const { mascota_id, cita_id, tipo, producto, dosis, fecha_aplicacion, proxima_dosis, notas } = req.body;
    if (!mascota_id || !producto || !fecha_aplicacion) {
      return res.status(422).json({ success: false, message: 'mascota_id, producto y fecha_aplicacion son requeridos' });
    }
    const bloqueo = await bloqueoFallecida(req, mascota_id, fecha_aplicacion);
    if (bloqueo) return res.status(409).json(bloqueo);
    const cp = await leerCitaProxima(req,
      req.body.cita_proxima && { fecha: proxima_dosis, ...req.body.cita_proxima },
      { tipo: 'desparasitacion', motivo: `Desparasitación: ${producto}`, fechaMinima: fecha_aplicacion,
        notas: `Próxima desparasitación con ${producto} (agendada al registrar la anterior)` });
    if (cp?.error) return res.status(cp.status).json({ success: false, code: cp.code, message: cp.message });

    const out = await req.db.withTransaction(async (conn) => {
      const [ins] = await conn.execute(
        `INSERT INTO desparasitaciones
           (mascota_id, veterinario_id, tipo, producto, dosis, fecha_aplicacion, proxima_dosis, notas)
         VALUES (?,?,?,?,?,?,?,?)`,
        [mascota_id, req.user.id, tipo || 'interna', producto, dosis || null,
         fecha_aplicacion, proxima_dosis || null, notas || null]
      );
      if (cita_id) await conn.execute("UPDATE citas SET estado='completada' WHERE id=?", [cita_id]);
      const cita = cp ? await crearCitaProxima(conn, req, cp, mascota_id) : null;
      if (cita) await enlazarCita(conn, req, 'desparasitaciones', ins.insertId, cita.id);
      return { id: ins.insertId, cita };
    });
    await avisarCitaNueva(req, out.cita);
    return res.status(201).json({ success: true, data: { id: out.id, cita_proxima_id: out.cita?.id || null },
      message: 'Desparasitación registrada' + textoCita(out.cita) + '.' });
  } catch (err) { next(err); }
});

// ── PUT /api/v1/desparasitaciones/:id ────────────────────────
router.put('/:id', requirePermiso('preventivo.editar'), async (req, res, next) => {
  try {
    const { tipo, producto, dosis, fecha_aplicacion, proxima_dosis, notas } = req.body;
    await req.db.query(
      `UPDATE desparasitaciones SET tipo=?, producto=?, dosis=?, fecha_aplicacion=?, proxima_dosis=?, notas=?, notificado=0
       WHERE id=?`,
      [tipo || 'interna', producto, dosis || null, fecha_aplicacion, proxima_dosis || null, notas || null, req.params.id]
    );
    return res.json({ success: true, message: 'Desparasitación actualizada.' });
  } catch (err) { next(err); }
});

// ── DELETE /api/v1/desparasitaciones/:id ─────────────────────
router.delete('/:id', requirePermiso('preventivo.eliminar'), async (req, res, next) => {
  try {
    await req.db.query('DELETE FROM desparasitaciones WHERE id=?', [req.params.id]);
    return res.json({ success: true, message: 'Desparasitación eliminada.' });
  } catch (err) { next(err); }
});

module.exports = router;