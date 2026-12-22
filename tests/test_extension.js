// Pruebas estructurales de la extensión: manifest, ficheros citados, sintaxis
// de todos los scripts y coherencia de los ids del popup con su HTML.
// Ejecutar: node --test tests/test_extension.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const raiz = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(raiz, 'manifest.json'), 'utf8'));

test('manifest MV3 con permisos, iconos y acción', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'Descargador Google Photos y Amazon Photos');
  for (const p of ['downloads', 'storage', 'tabs']) {
    assert.ok(manifest.permissions.includes(p), 'falta el permiso ' + p);
  }
  assert.ok(manifest.background && manifest.background.service_worker, 'falta el service worker');
  assert.ok(manifest.action && manifest.action.default_popup, 'falta el popup');
  assert.ok(manifest.action.default_icon, 'faltan los iconos de la acción');
  assert.ok(manifest.icons, 'faltan los iconos');
  assert.ok(manifest.host_permissions.includes('https://photos.google.com/*'));
  assert.ok(manifest.host_permissions.some((h) => /www\.amazon\.es\/photos\/\*/.test(h)));
});

test('todos los ficheros que cita el manifest existen', () => {
  const ficheros = new Set();
  ficheros.add(manifest.background.service_worker);
  ficheros.add(manifest.action.default_popup);
  for (const v of Object.values(manifest.icons || {})) ficheros.add(v);
  for (const v of Object.values((manifest.action && manifest.action.default_icon) || {})) ficheros.add(v);
  for (const cs of manifest.content_scripts) {
    for (const j of cs.js) ficheros.add(j);
    for (const c of cs.css || []) ficheros.add(c);
  }
  for (const f of ficheros) {
    assert.ok(fs.existsSync(path.join(raiz, f)), 'no existe ' + f);
  }
});

test('comun.js se inyecta antes que cada adaptador y hay uno de Google y otro de Amazon', () => {
  const adaptadores = [];
  for (const cs of manifest.content_scripts) {
    if (cs.world === 'MAIN') continue; // script del mundo de la página (captura de red)
    assert.equal(cs.js[0], 'content/comun.js', 'comun.js debe ir primero');
    const adaptador = cs.js[cs.js.length - 1];
    adaptadores.push(adaptador);
    assert.ok(fs.existsSync(path.join(raiz, adaptador)), 'no existe ' + adaptador);
  }
  assert.ok(adaptadores.includes('content/fotos.js'));
  assert.ok(adaptadores.includes('content/amazon.js'));
});

test('sintaxis correcta de todos los scripts de la extensión', () => {
  const js = ['background.js', 'popup.js', 'content/comun.js', 'content/fotos.js', 'content/amazon.js'];
  for (const f of js) {
    execFileSync(process.execPath, ['--check', path.join(raiz, f)]);
  }
});

test('pantalla de selección: existe y sus ids/scripts son coherentes', () => {
  const html = fs.readFileSync(path.join(raiz, 'seleccion.html'), 'utf8');
  assert.ok(fs.existsSync(path.join(raiz, 'seleccion.css')));
  assert.ok(fs.existsSync(path.join(raiz, 'seleccion.js')));
  const codigo = fs.readFileSync(path.join(raiz, 'seleccion.js'), 'utf8');
  const ids = new Set();
  for (const m of codigo.matchAll(/\$\('([A-Za-z0-9_]+)'\)/g)) ids.add(m[1]);
  assert.ok(ids.size > 8, 'se esperaban ids en seleccion.js');
  for (const id of ids) {
    assert.ok(new RegExp(`id="${id}"`).test(html), `seleccion.html no tiene id="${id}"`);
  }
  assert.ok(manifest.host_permissions.includes('https://download-photos.amazon.es/*'), 'falta el permiso de descarga de Amazon');
});

test('los ids que usa popup.js existen en popup.html', () => {
  const html = fs.readFileSync(path.join(raiz, 'popup.html'), 'utf8');
  const codigo = fs.readFileSync(path.join(raiz, 'popup.js'), 'utf8');
  const ids = new Set();
  for (const m of codigo.matchAll(/\$\('([A-Za-z0-9_]+)'\)/g)) ids.add(m[1]);
  for (const m of codigo.matchAll(/\[([^\]]+)\]\.forEach\(\(id\)/g)) {
    for (const q of m[1].matchAll(/'([A-Za-z0-9_]+)'/g)) ids.add(q[1]);
  }
  assert.ok(ids.size > 15, 'se esperaban más ids en popup.js, salieron ' + ids.size);
  for (const id of ids) {
    assert.ok(new RegExp(`id="${id}"`).test(html), `popup.html no tiene id="${id}"`);
  }
});
