#!/usr/bin/env node
'use strict';

/**
 * Genera las semillas SQL de permisos a partir de src/config/permisos.catalogo.js
 * (la única fuente), para pegarlas en las migraciones y en los schemas.
 *
 *   node scripts/sql-permisos.js roles    → roles del sistema + rol_permisos (base de la clínica)
 *   node scripts/sql-permisos.js planes   → saas_planes.permisos (vet_master)
 *
 * Todo es INSERT IGNORE / UPDATE ... WHERE permisos IS NULL: se puede ejecutar
 * varias veces y nunca pisa lo que la clínica o el admin SaaS ya cambiaron.
 */

const { ROLES_SISTEMA, PLANES_SEMILLA, expandir } = require('../src/config/permisos.catalogo');

const q = s => `'${String(s).replace(/'/g, "''")}'`;

function sqlRoles() {
  const out = [];
  out.push('-- Roles del sistema (generado por scripts/sql-permisos.js)');
  out.push('INSERT IGNORE INTO roles (codigo, nombre, descripcion, es_sistema, es_admin, atiende_citas) VALUES');
  out.push(Object.entries(ROLES_SISTEMA).map(([cod, r]) =>
    `  (${q(cod)}, ${q(r.nombre)}, ${q(r.descripcion)}, 1, ${r.es_admin}, ${r.atiende_citas})`).join(',\n') + ';');
  out.push('');
  for (const [cod, r] of Object.entries(ROLES_SISTEMA)) {
    if (r.es_admin) continue; // el admin tiene todo lo del plan; no guarda permisos
    const permisos = [...expandir(r.permisos)].sort();
    out.push(`-- ${r.nombre} (${permisos.length} permisos)`);
    out.push('INSERT IGNORE INTO rol_permisos (rol_id, permiso)');
    out.push(`SELECT r.id, p.permiso FROM roles r JOIN (`);
    out.push(permisos.map((p, i) => `  ${i ? 'UNION ALL ' : ''}SELECT ${q(p)} AS permiso`).join('\n'));
    out.push(`) p WHERE r.codigo = ${q(cod)};`);
    out.push('');
  }
  return out.join('\n');
}

function sqlPlanes() {
  const out = ['-- Permisos por plan (generado por scripts/sql-permisos.js)'];
  for (const [cod, lista] of Object.entries(PLANES_SEMILLA)) {
    out.push(`UPDATE saas_planes SET permisos = ${q(JSON.stringify(lista))} WHERE codigo = ${q(cod)} AND permisos IS NULL;`);
  }
  return out.join('\n');
}

const que = process.argv[2];
if (que === 'roles')       console.log(sqlRoles());
else if (que === 'planes') console.log(sqlPlanes());
else { console.error('Uso: node scripts/sql-permisos.js roles|planes'); process.exit(1); }
