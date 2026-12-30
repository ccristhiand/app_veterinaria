# Análisis: módulo "Control de Activos y Equipamiento"

Fecha: 26/12/2026. Origen: pedido de PetLover (sedes Socabaya, Umacollo y José Luis Bustamante y Rivero).
Documento interno: basado en la revisión del código. No se consultó la base de producción ni se cambió código.

## 1. Conclusión

- **Es viable** dentro del sistema actual, como módulo independiente del inventario comercial.
- **No cambia nada para las demás clínicas** mientras no se les active, si se respetan las reglas de la sección 3.
- **Se puede vender a otras clínicas**, porque sedes, categorías, ubicaciones y frecuencia de revisión serán configurables.
- La parte más compleja es la revisión física. La decisión que más pesa es si los bienes iguales llevan un código cada uno o uno por grupo; se propone soportar ambos.

## 2. Alcance: los 8 puntos del cliente

| # | Pedido | Cómo se resuelve |
|---|---|---|
| 1 | Registro de activos | Ficha con código automático, sede, categoría, descripción, cantidad y ubicación. El código no cambia al trasladar el bien ni se reutiliza tras una baja |
| 2 | Conjuntos | Un cajón, bandeja o maletín es un activo con código propio y una lista de piezas con su cantidad esperada |
| 3 | Estado | Bueno, deteriorado, requiere reparación o fuera de servicio |
| 4 | Control por sede | Usa el selector de sede actual; "Todas las sedes" sirve para consultar |
| 5 | Revisiones físicas | Se abre una revisión por sede, se cuenta desde el celular y el sistema calcula las diferencias |
| 6 | Historial | Cada alta, cambio de estado, traslado, reparación, ajuste y baja queda registrado; nada se borra |
| 7 | Reportes | Por sede, faltantes, diferencias, deteriorados y mantenimiento, con descarga a Excel |
| 8 | Fotografías | Varias fotos por bien, y fotos de evidencia en revisiones, reparaciones y bajas |

**Datos opcionales de la ficha:** marca, modelo, número de serie, fecha y valor de compra, proveedor, garantía, responsable y código anterior.

**Agregados recomendados:** carga inicial desde Excel y etiquetas con QR para abrir la ficha con la cámara. La librería de QR ya se usa en otras pantallas.

**Fuera del alcance (cotizar aparte):** depreciación contable, avisos automáticos por WhatsApp o correo, conteo sin internet y registro automático del costo de reparación en Gastos.

## 3. Cómo evitar que afecte a otros clientes

Cada clínica tiene su propia base de datos, así que los datos ya están separados. El código, en cambio, es común. Estas son las reglas necesarias:

| Riesgo encontrado | Dónde | Solución |
|---|---|---|
| El plan oculta el menú, pero la API no bloquea en modo "auditar" | `permisos.middleware.js` | El módulo comprueba siempre que la clínica lo tenga, sin cambiar el modo general |
| El plan `clinica_pro` por defecto incluye **todos** los módulos del catálogo. Lo recibirían las clínicas sin plan guardado y también al pulsar "restablecer plan" | `permisos.catalogo.js` | Excluir `activos` de esa lista; se activa solo como excepción por clínica |
| En modo "auditar", las consultas tampoco se bloquean por rol | `permisos.middleware.js` | Exigir `activos.ver` en todas las consultas del módulo |
| Se podría eliminar una sede que tiene activos | `sedes.routes.js` | Agregar los activos a la verificación previa |
| Si una migración falla en una clínica, el despliegue no reinicia la API | `deploy.sh` | Migración que solo crea tablas nuevas y se puede repetir |
| En pruebas, `nahumvet` tiene un esquema antiguo y hará fallar el despliegue | Entorno de pruebas | Usar `--solo` con las demás clínicas |

**Activación:** desde el panel SaaS, en permisos de la clínica, se agrega `activos.*` a PetLover. Para apagarlo se quita la excepción y los datos se conservan.

**Lo que no se toca:** stock, lotes, traslados de productos, compras, ventas, caja y gastos.

## 4. Decisiones de diseño

1. **Unidad o grupo.** Una autoclave se registra como unidad. Diez sillas iguales pueden ser un grupo con cantidad 10.
2. **Dividir un grupo.** Si 2 de las 10 sillas se rompen o se trasladan, se separan en un registro nuevo con su propio código. Así cada registro tiene un solo estado y una sola sede. El historial enlaza ambos.
3. **Piezas de un conjunto.** Las pinzas o tijeras comunes son líneas del conjunto, sin código propio. Un equipo valioso guardado en un maletín se registra como activo y se vincula al maletín, sin contarlo dos veces.
4. **Estado y situación van separados.** El estado describe la condición física. La situación indica si está en uso, en traslado, en reparación, faltante o dado de baja.
5. **Código sin la sede.** Por ejemplo `ACT-000123`. Si incluyera la sede, dejaría de ser correcto al trasladar el bien.
6. **Sin eliminación.** Un registro equivocado se da de baja con motivo "error de registro".

## 5. Cómo funcionan los procesos

### Revisión física

1. Un responsable abre la revisión de una sede. Solo puede haber una abierta por sede.
2. El sistema guarda una copia de lo que debería existir en ese momento.
3. El personal cuenta desde el celular, por ubicación. Cada línea se guarda al instante y puede llevar estado, observación y foto.
4. Cada bien queda como conforme, con diferencia de cantidad, faltante o pendiente. Lo encontrado sin registro se anota como sobrante.
5. Un usuario autorizado revisa y aprueba. Solo entonces se actualizan cantidades, estados y faltantes.
6. La revisión cerrada ya no se modifica y se puede comparar con las anteriores.

Mientras está abierta, se bloquean traslados, bajas y divisiones de esa sede para que el conteo no quede desfasado. No se puede cerrar con líneas pendientes. Un bien faltante que aparece después se recupera sin perder su historial.

### Traslado entre sedes

La sede de origen envía, el bien queda "en traslado" y la sede de destino confirma la recepción y su estado. Se puede anular antes de recibir. Un conjunto viaja con todas sus piezas y con los activos vinculados.

### Reparación y mantenimiento

Se registra motivo, técnico o proveedor, fecha de salida, costo, resultado y fecha de retorno. Una fecha opcional de próximo mantenimiento alimenta el reporte de vencidos y próximos. El costo es informativo y no afecta la caja.

### Baja

Exige motivo (robo, pérdida, daño irreparable, venta, donación o error de registro), fecha y responsable. La foto es opcional.

## 6. Base de datos

Migración `v34-activos.sql` para las clínicas actuales, y las mismas tablas en `tenant_schema.sql` para las nuevas.

| Tabla | Contenido |
|---|---|
| `activos` | Ficha, código, tipo (unidad, grupo o conjunto), sede, categoría, ubicación, cantidad, estado, situación, conjunto al que pertenece |
| `activo_piezas` | Piezas de cada conjunto: cantidad esperada, cantidad actual y estado |
| `activo_categorias` | Categorías editables por clínica |
| `activo_ubicaciones` | Ubicaciones por sede |
| `activo_movimientos` | Historial: tipo, datos antes y después, usuario, fecha y motivo |
| `activo_fotos` | Referencia al archivo y a qué ficha, revisión, reparación o baja pertenece |
| `activo_mantenimientos` | Reparaciones y mantenimientos |
| `activo_traslados` y `activo_traslado_items` | Envíos y recepciones |
| `activo_revisiones` y `activo_revision_items` | Cabecera, copia de lo esperado, conteo y resultado |

- El código se genera a partir del identificador interno, por lo que dos registros simultáneos no pueden repetirlo.
- Cada cambio y su movimiento de historial se guardan en la misma transacción.
- Las fotos van a un contenedor privado de Azure, igual que las de mascotas. El respaldo diario cubre la base de datos, **no los archivos de Azure**.

## 7. Permisos

| Permiso `activos.` | Permite |
|---|---|
| `ver`, `exportar` | Consultar, ver reportes y descargar Excel |
| `crear`, `editar` | Registrar, importar, modificar, dividir y subir fotos |
| `trasladar`, `recibir_traslado` | Enviar y recibir entre sedes |
| `mantenimiento` | Registrar reparaciones y mantenimientos |
| `baja` | Dar de baja |
| `revisar`, `aprobar_revision` | Contar y, por separado, aprobar los ajustes |
| `configurar` | Categorías y ubicaciones |

Al activarlo, solo lo usa el administrador. PetLover asigna el resto en "Roles y permisos". No se modifican los roles de ninguna clínica.

## 8. Pantallas y API

**Pantalla nueva `activos.html`**, con cinco pestañas:

- **Activos:** listado con filtros, ficha, fotos e historial.
- **Traslados:** enviados y por recibir.
- **Mantenimiento:** en reparación, vencidos y próximos.
- **Revisiones:** abrir, contar, aprobar y consultar anteriores.
- **Reportes:** los cinco pedidos.

**API nueva en `/api/v1/activos`:** fichas, piezas, fotos, categorías, ubicaciones, mantenimientos, traslados, revisiones y reportes.

**Archivos existentes con cambios pequeños:**

- Backend: `index.js`, `permisos.catalogo.js`, `audit.middleware.js`, `sedes.routes.js` y `tenant_schema.sql`.
- Frontend: `layout.js` (menú) y `shared.js` (botones según permiso). Este último ya tiene cambios tuyos sin commitear; conviene cerrarlos antes.

## 9. Reportes

| Reporte | Contenido |
|---|---|
| Por sede | Bienes por categoría, ubicación y estado, con valor si se registró |
| Faltantes | Bienes y piezas no encontrados, última ubicación y revisión en que faltaron |
| Diferencias | Esperado contra encontrado, por revisión |
| Deteriorados | Deteriorados, por reparar y fuera de servicio |
| Mantenimiento | En reparación, vencidos, próximos y costo acumulado |

## 10. Plan de trabajo

| Fase | Entrega | Tamaño |
|---|---|---|
| 1. Base | Migración, permisos, activación, fichas, estados, fotos, historial, bajas y carga desde Excel | Grande |
| 2. Operación | Conjuntos, división de grupos, traslados y mantenimiento | Grande |
| 3. Revisión física | Apertura, conteo, aprobación, ajustes y comparación | Grande |
| 4. Cierre | Reportes, Excel, etiquetas QR y manual | Mediano |

Se puede entregar por fases: con la 1, PetLover ya empieza a cargar sus bienes. Para que la primera revisión sea útil, el registro inicial debe estar completo.

## 11. Pruebas mínimas antes de producción

- Una clínica sin el módulo no lo ve en el menú y la API le responde 403.
- Un usuario de una sede no accede a activos de otra.
- Inventario, ventas y traslados de productos funcionan igual que antes.
- La migración se ejecuta dos veces sin error.
- Traslado enviado, recibido y anulado, sin duplicar ni perder bienes.
- Revisión con conforme, faltante, sobrante y diferencia; los ajustes se aplican una sola vez.
- El historial se conserva tras un traslado y una baja.

El `.env` local apunta a producción. En local solo se prueba con datos simulados; la migración y la prueba completa van en el servidor de pruebas.

## 12. Qué falta definir con el cliente

| Pregunta | Si no responde, se asume |
|---|---|
| ¿Código por unidad o por grupo? | Equipos por unidad; mobiliario e instrumentos iguales por grupo |
| ¿Ya usan códigos? | Se generan nuevos y se guarda el anterior |
| ¿Qué categorías y ubicaciones usan? | Las categorías de su mensaje; las ubicaciones las crean ellos |
| ¿Quién registra, traslada, da de baja y aprueba? | Solo el administrador |
| ¿Quien cuenta puede ver la cantidad esperada? | Sí, se muestra |
| ¿Quieren etiquetas QR? ¿Con qué impresora? | Hoja A4 con etiquetas |
| ¿Registrarán el valor de compra? | Campo opcional |

También se necesita la lista actual de bienes por sede, un ejemplo real de un maletín con sus piezas y un ejemplo de los reportes que esperan.

## 13. Decisiones comerciales tuyas

- **Cobro:** se recomienda ofrecerlo como adicional activable por clínica, no incluirlo en un plan existente.
- **Desarrollo:** definir si PetLover paga el desarrollo o una mensualidad. Si lo financia, aclarar por escrito que el módulo podrá ofrecerse a otras clínicas.
- **Alcance cerrado:** adjuntar las secciones 2 y 9 a la propuesta y cotizar aparte lo que quede fuera.
