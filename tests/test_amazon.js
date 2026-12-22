// Pruebas del adaptador de Amazon Photos (funciones puras de detección y claves).
// Ejecutar: node --test tests/test_amazon.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'content', 'amazon.js'), 'utf8');

function extraer(iniTexto, finTexto) {
  const ini = codigo.indexOf(iniTexto);
  const fin = codigo.indexOf(finTexto);
  if (ini < 0 || fin < 0 || fin <= ini) throw new Error(`No encuentro el bloque ${iniTexto}..${finTexto}`);
  return codigo.slice(ini, fin);
}

const bloqueControles = extraer('  const RE_GRUPO', '  function tipoDeItem');
const bloqueClaves = extraer('  function claveDeAmazon', '  function leerRejillaAmazon');

function ariaLabelDe(el) {
  if (!el) return '';
  const l = (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || el.textContent || '';
  return String(l).trim();
}

const { RE_DESCARGAR, RE_ELIMINAR, esControl, esControlDeGrupo, estadoMarcado } = new Function(
  'ariaLabelDe',
  bloqueControles + '\nreturn { RE_DESCARGAR, RE_ELIMINAR, esControl, esControlDeGrupo, estadoMarcado };'
)(ariaLabelDe);

const { claveDeAmazon } = new Function(
  'ariaLabelDe',
  bloqueClaves + '\nreturn { claveDeAmazon };'
)(ariaLabelDe);

// Elemento simulado mínimo
function elem(opciones = {}) {
  const attrs = opciones.attrs || {};
  return {
    tagName: (opciones.tagName || 'div').toUpperCase(),
    type: opciones.type || '',
    className: opciones.className || '',
    checked: !!opciones.checked,
    textContent: opciones.textContent || '',
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    matches: (sel) => !!(opciones.matches && opciones.matches(sel)),
    querySelector: (sel) => (opciones.querySelector ? opciones.querySelector(sel) : null),
    closest: (sel) => (opciones.closest ? opciones.closest(sel) : null),
  };
}

test('esControl reconoce los controles de selección', () => {
  assert.equal(esControl(elem({ className: 'count-select' })), true);
  assert.equal(esControl(elem({ tagName: 'input', type: 'checkbox' })), true);
  assert.equal(esControl(elem({ attrs: { role: 'checkbox' } })), true);
  assert.equal(esControl(elem({ tagName: 'button', attrs: { 'aria-label': 'Seleccionar foto' } })), true);
  assert.equal(esControl(elem({ tagName: 'div', className: 'photo' })), false);
});

test('esControlDeGrupo distingue el "seleccionar todo"', () => {
  assert.equal(esControlDeGrupo(elem({ attrs: { 'aria-label': 'Select all photos' } })), true);
  assert.equal(esControlDeGrupo(elem({ attrs: { 'aria-label': 'Seleccionar todas las fotos' } })), true);
  assert.equal(esControlDeGrupo(elem({ attrs: { 'aria-label': 'Seleccionar foto' } })), false);
});

test('estadoMarcado no se cuela con clases genéricas', () => {
  assert.equal(estadoMarcado(elem({ tagName: 'input', type: 'checkbox', checked: true })), true);
  assert.equal(estadoMarcado(elem({ attrs: { 'aria-checked': 'true' } })), true);
  assert.equal(estadoMarcado(elem({ className: 'count-select active' })), true);
  assert.equal(estadoMarcado(elem({ className: 'nav-active' })), false);
  assert.equal(estadoMarcado(elem({ className: 'active' })), false);
  assert.equal(estadoMarcado(elem({ className: 'count-select' })), false);
});

test('claveDeAmazon usa el enlace (con su query) como identidad', () => {
  const enlace = elem({ attrs: { href: '/photos/photo/ABC123?part=1' }, tagName: 'a' });
  const raiz = elem({ querySelector: (sel) => (sel.includes('a[href]') ? enlace : null) });
  const control = elem({ attrs: { 'aria-label': 'Seleccionar foto' } });
  assert.equal(claveDeAmazon(raiz, control, null, 0), 'az:/photos/photo/ABC123?part=1');
});

test('claveDeAmazon usa atributos con id o la miniatura, y desempata el texto por índice', () => {
  const control = elem({ attrs: { 'data-photo-id': 'PHOTO99' } });
  assert.equal(claveDeAmazon(elem({}), control, null, 3), 'az:id:PHOTO99');

  const img = elem({ attrs: { src: 'https://m.media-amazon.com/images/I/abc._SX300_.jpg?x=1' } });
  const k = claveDeAmazon(elem({}), elem({}), img, 0);
  assert.ok(/^az:img:/.test(k), k);
  assert.ok(k.includes('images/I/abc._SX300_.jpg'), k);

  const texto1 = claveDeAmazon(elem({}), elem({ attrs: { 'aria-label': 'Foto' } }), null, 0);
  const texto2 = claveDeAmazon(elem({}), elem({ attrs: { 'aria-label': 'Foto' } }), null, 1);
  assert.notEqual(texto1, texto2, 'el fallback por texto debe incluir el índice para no colisionar');
});

test('pasos del filtro de fechas de Amazon y URL resultante', () => {
  const bloquePasos = extraer('  function pasosDeFiltro', '  function urlDeFiltro');
  const bloqueUrl = extraer('  function urlDeFiltro', '  function esControl');
  const { pasosDeFiltro } = new Function(bloquePasos + '\nreturn { pasosDeFiltro };')();
  const { urlDeFiltro } = new Function('location', bloqueUrl + '\nreturn { urlDeFiltro };')({ origin: 'https://www.amazon.es' });

  const unAnio = pasosDeFiltro({ modoFecha: 'anios', anioDesde: 2025, anioHasta: 2025 });
  assert.equal(unAnio.length, 1);
  assert.equal(unAnio[0].etiqueta, '2025');
  assert.equal(unAnio[0].ruta, '/photos/search/all/2025');
  assert.deepEqual(unAnio[0].params, { timeYear: 2025, lcf: 'time' });

  const tresAnios = pasosDeFiltro({ modoFecha: 'anios', anioDesde: 2024, anioHasta: 2026 });
  assert.deepEqual(tresAnios.map((p) => p.params.timeYear), [2024, 2025, 2026]);

  const mesesCompletos = pasosDeFiltro({ modoFecha: 'fechas', fechaDesde: '2025-03-01', fechaHasta: '2025-04-30' });
  assert.equal(mesesCompletos.length, 2);
  assert.deepEqual(mesesCompletos[0].params, { timeYear: 2025, timeMonth: 3, lcf: 'time' });
  assert.deepEqual(mesesCompletos[1].params, { timeYear: 2025, timeMonth: 4, lcf: 'time' });

  const dias = pasosDeFiltro({ modoFecha: 'fechas', fechaDesde: '2025-03-10', fechaHasta: '2025-03-12' });
  assert.equal(dias.length, 3);
  assert.deepEqual(dias.map((p) => p.params.timeDay), [10, 11, 12]);
  assert.equal(dias[0].etiqueta, '2025-03-10');

  assert.equal(urlDeFiltro({ params: { timeYear: 2025, lcf: 'time' } }), 'https://www.amazon.es/photos/all?timeYear=2025&lcf=time');
  assert.equal(urlDeFiltro({ ruta: '/photos/search/all/2025' }), 'https://www.amazon.es/photos/search/all/2025');
});

test('filtros DSL de la API de Amazon', () => {
  const bloque = extraer('  function filtrosApi', '  function filtroApiEnc');
  const { filtrosApi } = new Function(bloque + '\nreturn { filtrosApi };')();
  const anios = filtrosApi({ modoFecha: 'anios', tipoContenido: 'todo', anioDesde: 2024, anioHasta: 2025 });
  assert.deepEqual(anios, ['type:(PHOTOS OR VIDEOS) AND timeYear:(2024)', 'type:(PHOTOS OR VIDEOS) AND timeYear:(2025)']);
  const fotos = filtrosApi({ modoFecha: 'anios', tipoContenido: 'fotos', anioDesde: 2025, anioHasta: 2025 });
  assert.deepEqual(fotos, ['type:(PHOTOS) AND timeYear:(2025)']);
  const meses = filtrosApi({ modoFecha: 'fechas', tipoContenido: 'videos', fechaDesde: '2025-03-01', fechaHasta: '2025-04-30' });
  assert.deepEqual(meses, ['type:(VIDEOS) AND timeYear:(2025) AND timeMonth:(3)', 'type:(VIDEOS) AND timeYear:(2025) AND timeMonth:(4)']);
  const dias = filtrosApi({ modoFecha: 'fechas', tipoContenido: 'todo', fechaDesde: '2025-03-10', fechaHasta: '2025-03-12' });
  assert.equal(dias.length, 3);
  assert.ok(dias[0].includes('AND timeDay:(10)'));
  assert.ok(dias[2].includes('AND timeDay:(12)'));
});

test('patrones de botones descargar y eliminar', () => {
  assert.ok(RE_DESCARGAR.test('Descargar'));
  assert.ok(RE_DESCARGAR.test('Download'));
  assert.ok(RE_ELIMINAR.test('Eliminar'));
  assert.ok(RE_ELIMINAR.test('Move to trash'));
  assert.equal(RE_ELIMINAR.test('Compartir'), false);
});
