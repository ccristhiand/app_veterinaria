'use strict';

/**
 * Productos "Terminados" (v33): con el check de Configuración activado, los productos con
 * stock 0 no aparecen al buscar para vender. El check es de toda la clínica (empresa_config).
 * Clínicas sin la migración: siempre desactivado.
 */
const { columnaExiste } = require('./esquema.service');

async function ocultarTerminados(req) {
  if (!(await columnaExiste(req, 'empresa_config', 'ocultar_terminados'))) return false;
  const [c] = await req.db.query('SELECT ocultar_terminados FROM empresa_config LIMIT 1');
  return !!Number(c?.ocultar_terminados);
}

module.exports = { ocultarTerminados };
