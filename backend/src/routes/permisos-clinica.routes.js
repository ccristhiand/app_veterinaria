'use strict';

/**
 * Permisos del usuario logueado y catálogo de permisos (API de la clínica).
 *   GET /api/v1/permisos/mios      → rol, plan y permisos reales del usuario
 *   GET /api/v1/permisos/catalogo  → módulos y acciones (para dibujar la matriz)
 */

const { Router }       = require('express');
const { authenticate } = require('../middlewares/auth.middleware');
const cat              = require('../config/permisos.catalogo');

const router = Router();
router.use(authenticate);

router.get('/mios', (req, res) => {
  const a = req.acceso;
  if (!a) return res.status(503).json({ success: false, message: 'No se pudieron calcular los permisos.' });
  return res.json({
    success: true,
    data: {
      rol          : a.rol,
      plan         : a.plan,
      modo         : a.modo,
      permisos     : [...a.permisos].sort(),
      plan_permisos: [...a.plan_permisos].sort(),
    },
  });
});

router.get('/catalogo', (_req, res) => {
  return res.json({ success: true, data: cat.MODULOS });
});

module.exports = router;
