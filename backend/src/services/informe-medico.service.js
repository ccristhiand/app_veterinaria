'use strict';

/**
 * Informe médico (v34): arma el borrador a partir de una atención y dibuja el PDF.
 *
 *   borrador(datos)      → secciones con los textos del médico, listas para corregir
 *   generarPDF(contenido) → Buffer del PDF (membrete con logo, secciones y firma)
 *   leerLogo(url)         → Buffer PNG/JPG o null (nunca lanza)
 */
const PDFDocument = require('pdfkit');
const logger = require('../config/logger');

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
/** 'YYYY-MM-DD…' → '29 de diciembre de 2026' (sin pasar por Date: no se corre de día) */
function fechaLarga(f) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(f || ''));
  return m ? `${+m[3]} de ${MESES[+m[2] - 1]} de ${m[1]}` : '';
}

// ── Borrador ──────────────────────────────────────────────────────
const lineas = arr => arr.filter(Boolean).join('\n');
const t = v => String(v ?? '').trim();

function borrador({ historia: h, seguimientos = [], recetas = [], examenes = [], mascota: m }) {
  const nombresExamenes = [...new Set(examenes.map(e => t(e.nombre_examen)).filter(Boolean))];
  const fallecida = m?.estado === 'fallecida';
  return [
    { titulo: 'Motivo de consulta', texto: t(h.motivo) },
    { titulo: 'Antecedentes', texto: t(h.anamnesis) },
    { titulo: 'Examen clínico', texto: t(h.exploracion) },
    { titulo: 'Diagnóstico', texto: t(h.diagnostico) },
    { titulo: 'Procedimiento y tratamiento', texto: lineas([
      t(h.tratamiento),
      recetas.length && 'Medicación indicada: ' + recetas.map(r =>
        [r.medicamento, r.dosis, r.frecuencia, r.duracion_dias && `por ${r.duracion_dias} días`].map(t).filter(Boolean).join(', ')).join('; ') + '.',
    ]) },
    { titulo: 'Evolución', texto: seguimientos.map(s => {
      const signos = [s.peso_kg && `peso ${s.peso_kg} kg`, s.temperatura_c && `temperatura ${s.temperatura_c} °C`].filter(Boolean).join(', ');
      return lineas([
        `${fechaLarga(s.fecha)}: ${t(s.evolucion)}`,
        signos && `Control: ${signos}.`,
        t(s.tratamiento) && `Tratamiento: ${t(s.tratamiento)}`,
        t(s.pruebas_complementarias) && `Pruebas: ${t(s.pruebas_complementarias)}`,
        t(s.observaciones) && `Observaciones: ${t(s.observaciones)}`,
      ]);
    }).join('\n\n') },
    { titulo: 'Exámenes complementarios', texto: lineas([
      t(h.pruebas_complementarias),
      nombresExamenes.length && `Exámenes registrados: ${nombresExamenes.join(', ')}.`,
    ]) },
    { titulo: 'Observaciones', texto: t(h.observaciones) },
    { titulo: 'Conclusión', texto: fallecida
      ? `Paciente fallecido(a)${m.fecha_fallecimiento ? ' el ' + fechaLarga(m.fecha_fallecimiento) : ''}.` +
        (t(m.causa_fallecimiento) ? ` Causa registrada: ${t(m.causa_fallecimiento).replace(/\.$/, '')}.` : '')
      : '' },
  ];
}

// ── Logo ──────────────────────────────────────────────────────────
const LOGO_MAX = 4 * 1024 * 1024;
const esPNG = b => b.length > 8 && b.readUInt32BE(0) === 0x89504e47;
const esJPG = b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

/** Descarga el logo. Solo https hacia un dominio (nada de IPs ni la red interna) y solo PNG/JPG. */
async function leerLogo(url) {
  try {
    if (!url) return null;
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port || !/^(?=.*[a-z])[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname)
        || /\.(local|localhost|internal)$/i.test(u.hostname)) return null;
    const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (!r.ok || Number(r.headers.get('content-length') || 0) > LOGO_MAX) return null;
    const b = Buffer.from(await r.arrayBuffer());
    return b.length <= LOGO_MAX && (esPNG(b) || esJPG(b)) ? b : null;
  } catch (err) {
    logger.warn(`Informe médico: no se pudo leer el logo (${err.message})`);
    return null;
  }
}

// ── PDF ───────────────────────────────────────────────────────────
// Las fuentes estándar del PDF solo tienen Latin-1 y algunos signos: lo demás se traduce o se quita
const CAMBIOS = { '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '→': '->', '←': '<-', '−': '-', '‐': '-', '‑': '-', '⁰': '°',
                  '₂': '2', '₃': '3', '₄': '4', '✓': 'Sí', '✔': 'Sí', '●': '•', '▪': '•', '·': '·', 'α': 'alfa', 'β': 'beta', 'γ': 'gamma', 'μ': 'µ' };
function limpiar(v) {
  return String(v ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
    .replace(/[^\n\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu, c => CAMBIOS[c] ?? '')
    .replace(/[^\S\n]+\n/g, '\n').trim();
}

const VERDE = '#15803d', TINTA = '#1f2937', GRIS = '#6b7280', LINEA = '#d1d5db';
const ESPECIES = { perro: 'Canino', gato: 'Felino', ave: 'Ave', reptil: 'Reptil', roedor: 'Roedor' };
const mayus = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';

function generarPDF(c, logo = null) {
  return new Promise((resolve, reject) => {
    const margen = 56;
    const doc = new PDFDocument({
      size: 'A4', bufferPages: true, margins: { top: margen, bottom: 62, left: margen, right: margen },
      info: { Title: limpiar(`Informe médico veterinario - ${c.paciente.nombre}`), Author: limpiar(c.clinica.nombre) },
    });
    const trozos = [];
    doc.on('data', d => trozos.push(d));
    doc.on('end', () => resolve(Buffer.concat(trozos)));
    doc.on('error', reject);

    const ancho = doc.page.width - margen * 2;
    const fondo = () => doc.page.height - doc.page.margins.bottom;

    // Membrete
    const cl = c.clinica;
    let xTexto = margen;
    if (logo) {
      try { doc.image(logo, margen, margen - 12, { fit: [92, 66], valign: 'center' }); xTexto = margen + 106; }
      catch (err) { logger.warn(`Informe médico: logo ilegible (${err.message})`); }
    }
    const anchoFecha = 132, anchoTexto = margen + ancho - xTexto - anchoFecha - 10;
    doc.font('Helvetica-Bold').fontSize(15).fillColor(VERDE).text(limpiar(cl.nombre), xTexto, margen - 8, { width: anchoTexto });
    doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
    const info = [cl.ruc && `RUC: ${cl.ruc}`, cl.direccion,
      [cl.telefono && `Tel.: ${cl.telefono}`, cl.email].filter(Boolean).join('  |  ')].filter(Boolean);
    for (const l of info) doc.text(limpiar(l), { width: anchoTexto });
    const yMembrete = doc.y;
    doc.fontSize(8).fillColor(GRIS).text('Fecha de emisión', margen + ancho - anchoFecha, margen - 5, { width: anchoFecha, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(TINTA).text(fechaLarga(c.fecha_emision), { width: anchoFecha, align: 'right' });
    let y = Math.max(yMembrete, logo ? margen + 56 : 0) + 10;
    doc.moveTo(margen, y).lineTo(margen + ancho, y).lineWidth(1.6).strokeColor(VERDE).stroke();

    // Título
    doc.font('Helvetica-Bold').fontSize(14).fillColor(TINTA)
      .text('INFORME MÉDICO VETERINARIO', margen, y + 16, { width: ancho, align: 'center', characterSpacing: 0.6 });

    // Ficha: paciente a la izquierda, tutor a la derecha
    const p = c.paciente;
    const izq = [
      ['Paciente', p.nombre],
      ['Especie / raza', [ESPECIES[p.especie] || mayus(p.especie), p.raza].filter(Boolean).join(' / ')],
      ['Sexo / edad', [p.sexo === 'desconocido' ? '' : mayus(p.sexo), p.edad].filter(Boolean).join(' / ')],
      ['Peso / temp.', [p.peso_kg && `${p.peso_kg} kg`, p.temperatura_c && `${p.temperatura_c} °C`].filter(Boolean).join(' / ')],
    ];
    const der = [
      ['Tutor', c.tutor.nombre],
      ['Documento', c.tutor.documento],
      ['Atención', fechaLarga(c.fecha_atencion)],
      ['Médico tratante', c.tratante || c.medico.nombre],
    ];
    y = doc.y + 14;
    const col = ancho / 2, pad = 11, etiqueta = 78;
    const fila = (lista, x, yIni) => {
      let yy = yIni;
      for (const [k, v] of lista) {
        const txt = limpiar(v) || '—';
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(GRIS).text(k, x, yy, { width: etiqueta });
        doc.font('Helvetica').fontSize(9.5).fillColor(TINTA).text(txt, x + etiqueta, yy - 0.5, { width: col - etiqueta - pad * 1.6 });
        yy = Math.max(doc.y, yy + 11) + 4;
      }
      return yy;
    };
    const yFin = Math.max(fila(izq, margen + pad, y + pad), fila(der, margen + col + pad / 2, y + pad)) + 4;
    doc.roundedRect(margen, y, ancho, yFin - y, 5).lineWidth(0.8).strokeColor(LINEA).stroke();
    doc.x = margen; doc.y = yFin + 14;

    // Secciones
    const ALTO_FIRMA = 155;
    c.secciones.forEach((s, i) => {
      if (doc.y > fondo() - 52) doc.addPage();   // el título no queda solo al pie de la hoja
      else if (i > 0 && i === c.secciones.length - 1) {
        // La firma no va sola en una hoja: si no entra, pasa junto con la última sección (la conclusión)
        const alto = 34 + doc.font('Helvetica').fontSize(10).heightOfString(limpiar(s.texto), { width: ancho, lineGap: 2.2, paragraphGap: 3 });
        const hoja = fondo() - margen;
        if (doc.y + alto + ALTO_FIRMA > fondo() && alto + ALTO_FIRMA < hoja) doc.addPage();
      }
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(VERDE).text(limpiar(s.titulo), margen, doc.y, { width: ancho });
      doc.moveDown(0.25);
      doc.font('Helvetica').fontSize(10).fillColor(TINTA)
        .text(limpiar(s.texto), { width: ancho, align: 'left', lineGap: 2.2, paragraphGap: 3 });
      doc.moveDown(0.8);
    });

    // Firma: siempre completa en una misma hoja
    if (doc.y > fondo() - ALTO_FIRMA + 5) doc.addPage();
    doc.font('Helvetica').fontSize(10).fillColor(TINTA).text('Atentamente,', margen, doc.y + 6, { width: ancho });
    const anchoFirma = 230, xFirma = margen + (ancho - anchoFirma) / 2, yFirma = doc.y + 72;
    doc.moveTo(xFirma, yFirma).lineTo(xFirma + anchoFirma, yFirma).lineWidth(0.8).strokeColor(TINTA).stroke();
    const firma = { width: anchoFirma, align: 'center' };
    doc.font('Helvetica-Bold').fontSize(10.5).text(limpiar(c.medico.nombre), xFirma, yFirma + 6, firma);
    doc.font('Helvetica').fontSize(9).fillColor(GRIS).text('Médico Veterinario', firma);
    if (c.medico.colegiatura) doc.text(limpiar(`CMVP ${String(c.medico.colegiatura).replace(/^cmvp\W*/i, '')}`), firma);
    doc.text(limpiar(cl.nombre), firma);

    // Pie en todas las hojas
    const { start, count } = doc.bufferedPageRange();
    for (let i = start; i < start + count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;   // sin esto, escribir en el pie agrega una hoja
      const yPie = doc.page.height - 40;
      doc.moveTo(margen, yPie - 7).lineTo(margen + ancho, yPie - 7).lineWidth(0.5).strokeColor(LINEA).stroke();
      doc.font('Helvetica').fontSize(7.5).fillColor(GRIS)
        .text(limpiar(`Documento confidencial emitido el ${fechaLarga(c.fecha_emision)}`), margen, yPie, { width: ancho * 0.75, lineBreak: false });
      doc.text(`Página ${i - start + 1} de ${count}`, margen + ancho - 100, yPie, { width: 100, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { borrador, generarPDF, leerLogo, fechaLarga };
