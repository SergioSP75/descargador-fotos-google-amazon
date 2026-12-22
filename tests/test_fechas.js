// Pruebas del intérprete de fechas y de la decisión de qué entra en el filtro.
// Ejecutar: node --test tests/test_fechas.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'content');
const codigoComun = fs.readFileSync(path.join(dir, 'comun.js'), 'utf8');
const codigoFotos = fs.readFileSync(path.join(dir, 'fotos.js'), 'utf8');

// Evaluamos comun.js con un chrome mínimo simulado para obtener las funciones puras
global.window = global;
global.chrome = {
  runtime: { sendMessage: () => Promise.resolve({}) },
  storage: {
    session: { set: async () => {} },
    local: { get: async () => ({}), set: async () => {} },
  },
};
new Function(codigoComun)();
const { parsearFechaTexto, rangoDeFiltro, solapa, dentro, normalizar } = global.GPComun;

// Del adaptador de Google extraemos solo la sección de decisión
const ini = codigoFotos.indexOf('// ============================ decisión');
const fin = codigoFotos.indexOf('// ====================== botones y selección');
if (ini < 0 || fin < 0) throw new Error('No encuentro la sección de decisión en content/fotos.js');
const bloque = codigoFotos.slice(ini, fin);
if (!bloque.includes('function decidir') || !bloque.includes('function tipoDeItem')) {
  throw new Error('El recorte no contiene decidir/tipoDeItem');
}
const { decidir, tipoDeItem } = new Function(
  'parsearFechaTexto', 'solapa', 'dentro', 'normalizar', 'C',
  bloque + '\nreturn { decidir, tipoDeItem };'
)(parsearFechaTexto, solapa, dentro, normalizar, { normalizar });

test('encabezado de mes en castellano', () => {
  const f = parsearFechaTexto('enero de 2020');
  assert.ok(f);
  assert.equal(f.grano, 'mes');
  const d = new Date(f.desdeMs);
  const h = new Date(f.hastaMs);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [2020, 0, 1]);
  assert.deepEqual([h.getFullYear(), h.getMonth(), h.getDate()], [2020, 0, 31]);
});

test('día completo en castellano', () => {
  const f = parsearFechaTexto('12 de enero de 2020');
  assert.ok(f);
  assert.equal(f.grano, 'dia');
  const d = new Date(f.desdeMs);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [2020, 0, 12]);
});

test('mayúsculas y abreviaturas', () => {
  for (const [txt, anio, mes] of [['ENE 2020', 2020, 0], ['dic. 2019', 2019, 11], ['Sept 2021', 2021, 8], ['12 ene 2020', 2020, 0]]) {
    const f = parsearFechaTexto(txt);
    assert.ok(f, txt);
    const d = new Date(f.desdeMs);
    assert.equal(d.getFullYear(), anio, txt);
    assert.equal(d.getMonth(), mes, txt);
  }
});

test('inglés', () => {
  const f = parsearFechaTexto('January 12, 2020');
  assert.ok(f);
  assert.equal(f.grano, 'dia');
  assert.equal(new Date(f.desdeMs).getDate(), 12);
  const g = parsearFechaTexto('Jan 5 2021');
  assert.ok(g);
  assert.equal(g.grano, 'dia');
  const m = parsearFechaTexto('September 2020');
  assert.ok(m);
  assert.equal(m.grano, 'mes');
});

test('relativos y solo año', () => {
  assert.equal(parsearFechaTexto('Hoy').grano, 'dia');
  assert.equal(parsearFechaTexto('Ayer').grano, 'dia');
  assert.equal(parsearFechaTexto('Esta semana').grano, 'semana');
  assert.equal(parsearFechaTexto('2020').grano, 'anio');
});

test('no confunde textos que no son fecha', () => {
  assert.equal(parsearFechaTexto('Seleccionar todo'), null);
  assert.equal(parsearFechaTexto('Compartir álbum'), null);
  assert.equal(parsearFechaTexto('Fotos'), null);
  assert.equal(parsearFechaTexto('Álbum 2020'), null);
  assert.equal(parsearFechaTexto('Carpeta 2021'), null);
  // Día y mes sin año no se da por bueno (podría ser el nombre de un álbum)
  assert.equal(parsearFechaTexto('12 de enero'), null);
  assert.equal(parsearFechaTexto('5 de mayo'), null);
});

test('rangoDeFiltro y solapamiento', () => {
  const r = rangoDeFiltro({ modoFecha: 'anios', anioDesde: 2020, anioHasta: 2020 });
  assert.equal(new Date(r.desdeMs).getFullYear(), 2020);
  assert.equal(new Date(r.desdeMs).getMonth(), 0);
  assert.equal(new Date(r.hastaMs).getMonth(), 11);
  const enero = parsearFechaTexto('enero de 2020');
  assert.ok(dentro(enero, r));
  assert.ok(solapa(enero, r));
  const dic2019 = parsearFechaTexto('diciembre de 2019');
  assert.ok(!solapa(dic2019, r));

  const rf = rangoDeFiltro({ modoFecha: 'fechas', fechaDesde: '2020-01-05', fechaHasta: '2020-01-10' });
  const dia8 = parsearFechaTexto('8 de enero de 2020');
  const dia12 = parsearFechaTexto('12 de enero de 2020');
  assert.ok(solapa(dia8, rf));
  assert.ok(!solapa(dia12, rf));
  // El mes de enero solapa pero no está dentro: es frontera
  assert.ok(solapa(enero, rf));
  assert.ok(!dentro(enero, rf));
});

test('consulta de búsqueda de Google Photos', () => {
  const ini = codigoFotos.indexOf('  function consultaDeBusqueda');
  const fin = codigoFotos.indexOf('  function urlDeBusqueda');
  if (ini < 0 || fin < 0) throw new Error('No encuentro consultaDeBusqueda en content/fotos.js');
  const { consultaDeBusqueda } = new Function(codigoFotos.slice(ini, fin) + '\nreturn { consultaDeBusqueda };')();
  assert.equal(consultaDeBusqueda({ modoFecha: 'anios', anioDesde: 2020, anioHasta: 2020 }), '2020');
  assert.equal(consultaDeBusqueda({ modoFecha: 'anios', anioDesde: 2019, anioHasta: 2021 }), '#date_range:20190101-20211231');
  assert.equal(consultaDeBusqueda({ modoFecha: 'fechas', fechaDesde: '2020-01-05', fechaHasta: '2020-01-10' }), '#date_range:20200105-20200110');
});

test('tipoDeItem reconoce fotos y vídeos por la etiqueta', () => {
  assert.equal(tipoDeItem({ etiqueta: 'Foto - 12 de enero de 2020' }), 'foto');
  assert.equal(tipoDeItem({ etiqueta: 'Vídeo - 0:15' }), 'video');
  assert.equal(tipoDeItem({ etiqueta: 'Photo' }), 'foto');
  assert.equal(tipoDeItem({ etiqueta: '' }), 'desconocido');
});

test('decidir: nada sin fecha (ni borrar ni descargar)', () => {
  const rango = rangoDeFiltro({ modoFecha: 'fechas', fechaDesde: '2020-01-05', fechaHasta: '2020-01-10' });
  const filtro = { modoFecha: 'fechas', tipoContenido: 'todo' };
  for (const accion of ['descargar', 'borrar', 'escanear']) {
    const d = decidir({ etiqueta: 'Foto', clave: 'a', fechaPropia: null, fechaGrupo: null }, rango, filtro, {
      ajustes: {}, descargados: new Set(), accion,
    });
    assert.equal(d.si, false, accion);
    assert.equal(d.motivo, 'sin-fecha');
  }
});

test('decidir: mes que solapa parcialmente queda en frontera', () => {
  const rango = rangoDeFiltro({ modoFecha: 'fechas', fechaDesde: '2020-01-05', fechaHasta: '2020-01-10' });
  const filtro = { modoFecha: 'fechas', tipoContenido: 'todo' };
  const enero = parsearFechaTexto('enero de 2020');
  const d = decidir({ etiqueta: 'Foto', clave: 'a', fechaPropia: null, fechaGrupo: enero }, rango, filtro, {
    ajustes: {}, descargados: new Set(), accion: 'borrar',
  });
  assert.equal(d.frontera, true);
});

test('decidir: sin fecha solo se acepta si lo dice la búsqueda', () => {
  const rango = rangoDeFiltro({ modoFecha: 'anios', anioDesde: 2020, anioHasta: 2020 });
  const filtro = { modoFecha: 'anios', tipoContenido: 'todo' };
  const item = { clave: 'a', etiqueta: 'Foto', fechaPropia: null, fechaGrupo: null };
  const sin = decidir(item, rango, filtro, { ajustes: {}, descargados: new Set(), accion: 'descargar', aceptarSinFecha: false });
  assert.equal(sin.si, false);
  assert.equal(sin.motivo, 'sin-fecha');
  const con = decidir(item, rango, filtro, { ajustes: {}, descargados: new Set(), accion: 'descargar', aceptarSinFecha: true });
  assert.equal(con.si, true);
  assert.equal(con.motivo, 'sin-fecha-aceptada');
});

test('decidir: día exacto dentro/fuera y tipo', () => {
  const rango = rangoDeFiltro({ modoFecha: 'anios', anioDesde: 2020, anioHasta: 2020 });
  const filtroTodo = { modoFecha: 'anios', tipoContenido: 'todo' };
  const filtroFotos = { modoFecha: 'anios', tipoContenido: 'fotos' };
  const base = { clave: 'a', fechaPropia: null, fechaGrupo: parsearFechaTexto('enero de 2020') };

  const item = (dia) => ({
    clave: 'a',
    etiqueta: `Foto - ${dia}`,
    fechaPropia: parsearFechaTexto(dia),
    fechaGrupo: parsearFechaTexto('enero de 2020'),
  });
  assert.equal(decidir(item('5 de enero de 2020'), rango, filtroTodo, { ajustes: {}, descargados: new Set(), accion: 'borrar' }).si, true);
  assert.equal(decidir(item('5 de enero de 2019'), rango, filtroTodo, { ajustes: {}, descargados: new Set(), accion: 'borrar' }).si, false);
  // "Solo fotos" descarta lo que no se sabe qué es
  assert.equal(decidir({ ...base, etiqueta: '' }, rango, filtroFotos, { ajustes: {}, descargados: new Set(), accion: 'borrar' }).si, false);
  assert.equal(decidir({ ...base, etiqueta: 'Vídeo - 0:15' }, rango, filtroFotos, { ajustes: {}, descargados: new Set(), accion: 'borrar' }).si, false);
  // ya descargada se salta solo al descargar
  const d1 = decidir({ ...base, etiqueta: 'Foto' }, rango, filtroTodo, { ajustes: { saltarHechas: true }, descargados: new Set(['a']), accion: 'descargar' });
  assert.equal(d1.si, false);
  assert.equal(d1.motivo, 'ya-descargada');
  const d2 = decidir({ ...base, etiqueta: 'Foto' }, rango, filtroTodo, { ajustes: { saltarHechas: true }, descargados: new Set(['a']), accion: 'borrar' });
  assert.equal(d2.si, true);
});
