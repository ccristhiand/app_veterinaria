'use strict';

const { Router } = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const { requirePermiso } = require('../middlewares/permisos.middleware');
const { auditLog, auditMiddleware, auditAuth } = require('../middlewares/audit.middleware');
const { puede } = require('../services/permisos.service');
const { columnaExiste } = require('../services/esquema.service');

/**
 * costo (migración v29): lo que le cuesta a la clínica dar el servicio, para ver el margen.
 * Solo lo ven quienes pueden crear o editar servicios (el resto ve el precio, como hoy).
 */
const verCosto = req => puede(req, 'servicios.editar') || puede(req, 'servicios.crear');
const leerCosto = v => {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(parseFloat(v) * 100) / 100;
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};


const router = Router();
router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const { categoria, todos } = req.query;
    let sql = 'SELECT * FROM servicios_catalogo WHERE 1=1';
    const params = [];
    if (!todos)    { sql += ' AND activo = 1'; }
    if (categoria) { sql += ' AND categoria = ?'; params.push(categoria); }
    sql += ' ORDER BY categoria, nombre';
    const rows = await req.db.query(sql, params);
    if (!verCosto(req)) rows.forEach(r => { delete r.costo; });
    return res.json({ success: true, data: rows, costos: verCosto(req) && await columnaExiste(req, 'servicios_catalogo', 'costo') });
  } catch (err) { next(err); }
});

const DESC_MAX = 2000;   // servicios_catalogo.descripcion es TEXT (v20)

router.post('/', requirePermiso('servicios.crear'), auditMiddleware('servicios:creado', 'servicios'), async (req, res, next) => {
  try {
    const { nombre, categoria, precio, descripcion } = req.body;
    const costo = leerCosto(req.body.costo);
    if (!nombre?.trim()) return res.status(422).json({ success: false, message: 'Nombre obligatorio.' });
    if (descripcion?.length > DESC_MAX) return res.status(422).json({ success: false, message: `La descripción admite hasta ${DESC_MAX} caracteres.` });
    if (Number.isNaN(costo)) return res.status(422).json({ success: false, message: 'El costo debe ser un número mayor o igual a 0.' });
    const conCosto = costo !== null && await columnaExiste(req, 'servicios_catalogo', 'costo');
    const result = conCosto
      ? await req.db.query(
        'INSERT INTO servicios_catalogo (nombre, categoria, precio, costo, descripcion) VALUES (?,?,?,?,?)',
        [nombre.trim(), categoria||'consulta', parseFloat(precio)||0, costo, descripcion?.trim()||null])
      : await req.db.query(
        'INSERT INTO servicios_catalogo (nombre, categoria, precio, descripcion) VALUES (?,?,?,?)',
        [nombre.trim(), categoria||'consulta', parseFloat(precio)||0, descripcion?.trim()||null]);
    return res.status(201).json({ success: true, data: { id: result.insertId } });
  } catch (err) { next(err); }
});

router.put('/:id', requirePermiso('servicios.editar'), auditMiddleware('servicios:actualizado', 'servicios'), async (req, res, next) => {
  try {
    const { nombre, categoria, precio, descripcion, activo } = req.body;
    const costo = leerCosto(req.body.costo);   // sin costo en el cuerpo: se conserva el actual
    if (descripcion?.length > DESC_MAX) return res.status(422).json({ success: false, message: `La descripción admite hasta ${DESC_MAX} caracteres.` });
    if (Number.isNaN(costo)) return res.status(422).json({ success: false, message: 'El costo debe ser un número mayor o igual a 0.' });
    await req.db.query(
      'UPDATE servicios_catalogo SET nombre=?, categoria=?, precio=?, descripcion=?, activo=? WHERE id=?',
      [nombre?.trim(), categoria, parseFloat(precio)||0, descripcion?.trim()||null, activo?1:0, req.params.id]
    );
    if (costo !== null && await columnaExiste(req, 'servicios_catalogo', 'costo'))
      await req.db.query('UPDATE servicios_catalogo SET costo=? WHERE id=?', [costo, req.params.id]);
    return res.json({ success: true, message: 'Servicio actualizado.' });
  } catch (err) { next(err); }
});

router.patch('/:id/toggle', requirePermiso('servicios.editar'), async (req, res, next) => {
  try {
    const { activo } = req.body;
    await req.db.query(
      'UPDATE servicios_catalogo SET activo=? WHERE id=?',
      [activo ? 1 : 0, req.params.id]
    );
    return res.json({ success: true, message: activo ? 'Servicio activado.' : 'Servicio desactivado.' });
  } catch (err) { next(err); }
});

router.delete('/:id', requirePermiso('servicios.eliminar'), auditMiddleware('servicios:eliminado', 'servicios'), async (req, res, next) => {
  try {
    await req.db.query('UPDATE servicios_catalogo SET activo=0 WHERE id=?', [req.params.id]);
    return res.json({ success: true, message: 'Servicio desactivado.' });
  } catch (err) { next(err); }
});

module.exports = router;