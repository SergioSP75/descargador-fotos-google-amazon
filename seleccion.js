// seleccion.js — pantalla completa de la extensión para revisar la lista de
// archivos antes de descargar: casillas para desmarcar, filtro por nombre,
// y botón "Elegir carpeta y descargar" (File System Access: showDirectoryPicker)
// que escribe directamente en la carpeta elegida.
const $ = (id) => document.getElementById(id);

const ALTO_FILA = 34;
const DB_NOMBRE = 'gp_descargas_v1';

let datos = null;        // { sitio, rango, totalAmazon, yaDescargadas, nodos: [...] }
let items = [];          // [{ nodo, nombre, marcado, estado }]
let visibles = [];       // índices de items tras el filtro
let ejecutando = false;
let cancelado = false;
let abortado = false;
let pintarPendiente = false;
let confirmandoBorrado = false;
let temporizadorConfirmar = null;

// ---------------- utilidades ----------------
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sanear(n) {
  return (String(n || 'sin_nombre')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[. ]+$/, '')
    .slice(0, 170) || 'archivo');
}

function extname(nombre) {
  const i = nombre.lastIndexOf('.');
  return i > 0 ? nombre.slice(i) : '';
}

// Mismos nombres que el descargador de referencia: original y duplicados con " (2)"
function asignarNombres(nodos) {
  const usados = new Map();
  return nodos.map((n) => {
    let nombre = sanear(n.name || (n.id + '.' + (n.extension || 'bin')));
    const clave = nombre.toLowerCase();
    if (usados.has(clave)) {
      const c = usados.get(clave) + 1;
      usados.set(clave, c);
      const ext = extname(nombre);
      nombre = nombre.slice(0, nombre.length - ext.length) + ` (${c})` + ext;
    } else usados.set(clave, 1);
    return nombre;
  });
}

function formatoTam(bytes) {
  const b = Number(bytes) || 0;
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}

function formatoFecha(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function registrar(linea) {
  const l = $('log');
  l.textContent += (l.textContent ? '\n' : '') + new Date().toTimeString().slice(0, 8) + ' ' + linea;
  l.scrollTop = l.scrollHeight;
}

// ---------------- carpeta recordada (IndexedDB) ----------------
function abrirDB() {
  return new Promise((res, rej) => {
    const q = indexedDB.open(DB_NOMBRE, 1);
    q.onupgradeneeded = () => q.result.createObjectStore('handles');
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
async function guardarHandle(h) {
  try {
    const db = await abrirDB();
    await new Promise((res, rej) => {
      const tx = db.transaction('handles', 'readwrite');
      tx.objectStore('handles').put(h, 'dir');
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch (_) {}
}
async function leerHandle() {
  try {
    const db = await abrirDB();
    return await new Promise((res) => {
      const tx = db.transaction('handles', 'readonly');
      const q = tx.objectStore('handles').get('dir');
      q.onsuccess = () => res(q.result || null);
      q.onerror = () => res(null);
    });
  } catch (_) {
    return null;
  }
}

// ---------------- lista virtualizada ----------------
function aplicarFiltro() {
  const q = ($('filtroTexto').value || '').trim().toLowerCase();
  visibles = [];
  for (let i = 0; i < items.length; i++) {
    if (!q || items[i].nombre.toLowerCase().includes(q)) visibles.push(i);
  }
  $('lista').scrollTop = 0;
  redibujar();
}

function redibujar() {
  const c = $('lista');
  let capa = c.querySelector('.capa');
  if (!capa) {
    capa = document.createElement('div');
    capa.className = 'capa';
    c.appendChild(capa);
  }
  capa.style.height = (visibles.length * ALTO_FILA) + 'px';
  const inicio = Math.max(0, Math.floor(c.scrollTop / ALTO_FILA) - 6);
  const cuantos = Math.ceil(c.clientHeight / ALTO_FILA) + 14;
  const fin = Math.min(visibles.length, inicio + cuantos);
  const frag = document.createDocumentFragment();
  for (let k = inicio; k < fin; k++) {
    const idx = visibles[k];
    const it = items[idx];
    const fila = document.createElement('div');
    fila.className = 'fila';
    if (it.estado === 'Descargado') fila.classList.add('estado-ok');
    else if (it.estado === 'Error' || it.estado === 'Error sesión') fila.classList.add('estado-fallo');
    else if (it.estado === 'Descargando…') fila.classList.add('estado-descargando');
    fila.style.top = (k * ALTO_FILA) + 'px';
    fila.dataset.idx = String(idx);
    fila.innerHTML =
      `<input type="checkbox" ${it.marcado ? 'checked' : ''} ${ejecutando ? 'disabled' : ''}>` +
      `<span class="col-nombre" title="${esc(it.nombre)}">${esc(it.nombre)}</span>` +
      `<span class="col-fecha">${esc(formatoFecha(it.nodo.contentDate))}</span>` +
      `<span class="col-tam">${esc(formatoTam(it.nodo.size))}</span>` +
      `<span class="col-est">${esc(it.estado)}</span>`;
    frag.appendChild(fila);
  }
  capa.replaceChildren(frag);
}

function pedirRedibujo() {
  if (pintarPendiente) return;
  pintarPendiente = true;
  requestAnimationFrame(() => {
    pintarPendiente = false;
    redibujar();
  });
}

function actualizarContadores() {
  const total = items.length;
  let marcados = 0;
  let bytes = 0;
  for (const it of items) {
    if (it.marcado) {
      marcados++;
      bytes += Number(it.nodo.size) || 0;
    }
  }
  $('contadorSel').textContent = `Marcados: ${marcados} de ${total} · ${formatoTam(bytes)}`;
  const btn = $('btnDescargar');
  btn.disabled = ejecutando || marcados === 0;
  $('btnBorrar').disabled = ejecutando || marcados === 0;
  $('btnCopiarNombres').disabled = ejecutando || marcados === 0;
  $('btnTodo').disabled = ejecutando;
  $('btnNada').disabled = ejecutando;
  $('btnMarcarFiltrados').disabled = ejecutando;
}

function resetConfirmarBorrado() {
  confirmandoBorrado = false;
  if (temporizadorConfirmar) clearTimeout(temporizadorConfirmar);
  temporizadorConfirmar = null;
  $('btnBorrar').classList.remove('confirmar');
  $('btnBorrar').textContent = 'Mover selección a la papelera';
}

function pintarProgreso() {
  const t = $('textoProgreso');
  if (t.dataset.texto) t.textContent = t.dataset.texto;
}

// ---------------- descarga ----------------
async function descargar(dir, seleccion) {
  ejecutando = true;
  cancelado = false;
  abortado = false;
  $('btnDescargar').disabled = true;
  $('btnCancelar').disabled = false;
  $('btnRecordada').disabled = true;
  actualizarContadores();

  const total = seleccion.length;
  const bytesTotales = seleccion.reduce((a, it) => a + (Number(it.nodo.size) || 0), 0);
  let hechos = 0;
  let saltados = 0;
  let fallos = 0;
  let bytes = 0;
  let indice = 0;
  const t0 = Date.now();
  const pendientesDeMarcar = [];

  const guardarRegistro = async () => {
    if (!pendientesDeMarcar.length) return;
    try {
      const r = await chrome.storage.local.get('descargados');
      const d = r.descargados || {};
      const ahora = Date.now();
      for (const id of pendientesDeMarcar.splice(0)) d['azn:' + id] = ahora;
      await chrome.storage.local.set({ descargados: d });
    } catch (_) {}
  };

  const refrescarTexto = () => {
    const seg = Math.max(1, (Date.now() - t0) / 1000);
    const terminados = hechos + saltados + fallos;
    const pct = total ? Math.round((terminados / total) * 100) : 0;
    $('barraRelleno').style.width = pct + '%';
    const mb = (bytes / 1e6 / seg).toFixed(1);
    const partes = [`${terminados}/${total} (${pct}%)`, `${formatoTam(bytes)}`, `${mb} MB/s`];
    if (saltados) partes.push(`saltados ${saltados}`);
    if (fallos) partes.push(`fallos ${fallos}`);
    if (cancelado) partes.push('cancelando…');
    const texto = partes.join(' · ');
    $('textoProgreso').textContent = texto;
  };

  const bajarUno = async (it) => {
    if (cancelado || abortado) return;
    const n = it.nodo;
    const nombre = it.nombre;
    // ¿ya existe con el mismo tamaño?
    try {
      const fh = await dir.getFileHandle(nombre);
      const f = await fh.getFile();
      if (!n.size || f.size === Number(n.size)) {
        saltados++;
        bytes += f.size;
        it.estado = 'Ya estaba';
        pendientesDeMarcar.push(n.id);
        pedirRedibujo();
        return;
      }
    } catch (_) {}
    it.estado = 'Descargando…';
    pedirRedibujo();
    const url = `https://download-photos.amazon.es/v2/download/signed/${encodeURIComponent(n.id)}?ownerId=${encodeURIComponent(n.ownerId || '')}`;
    let ultimo = '';
    for (let intento = 1; intento <= 3; intento++) {
      if (cancelado || abortado) break;
      try {
        const r = await fetch(url, { credentials: 'include' });
        if (r.status === 401 || r.status === 403) {
          abortado = true;
          ultimo = 'sesión no autorizada (' + r.status + ')';
          break;
        }
        if (!r.ok) {
          ultimo = 'HTTP ' + r.status;
          if (intento === 3) break;
          await esperar(700 * intento);
          continue;
        }
        if (!r.body) throw new Error('respuesta sin cuerpo');
        const fh = await dir.getFileHandle(nombre, { create: true });
        const w = await fh.createWritable();
        await r.body.pipeTo(w);
        const f = await fh.getFile();
        if (n.size && f.size !== Number(n.size)) throw new Error(`tamaño ${f.size} ≠ ${n.size}`);
        hechos++;
        bytes += f.size;
        it.estado = 'Descargado';
        pendientesDeMarcar.push(n.id);
        pedirRedibujo();
        return;
      } catch (e) {
        ultimo = (e && e.message) || String(e);
        if (!abortado && intento < 3) await esperar(700 * intento);
      }
    }
    if (abortado) it.estado = 'Error sesión';
    else if (cancelado) it.estado = 'Cancelado';
    else { fallos++; it.estado = 'Error'; }
    pedirRedibujo();
    if (!cancelado && ultimo) registrar(`Fallo ${nombre}: ${ultimo}`);
  };

  const currar = async () => {
    while (true) {
      const i = indice++;
      if (i >= seleccion.length) return;
      await bajarUno(seleccion[i]);
      if ((hechos + saltados + fallos) % 20 === 0) await guardarRegistro();
      refrescarTexto();
    }
  };

  registrar(`Empezando: ${total} archivos seleccionados · ${formatoTam(bytesTotales)} → carpeta "${dir.name || 'elegida'}"`);
  const refresco = setInterval(refrescarTexto, 500);
  try {
    // 4 descargas a la vez
    await Promise.all([currar(), currar(), currar(), currar()]);
  } finally {
    clearInterval(refresco);
    await guardarRegistro();
  }
  refrescarTexto();
  ejecutando = false;
  $('btnCancelar').disabled = true;
  $('btnRecordada').disabled = false;
  actualizarContadores();
  if (abortado) {
    registrar('DETENIDO: la sesión de Amazon no es válida. Abre Amazon Photos, inicia sesión y vuelve a lanzar la lista desde el popup.');
    $('textoProgreso').textContent = 'Sesión de Amazon caducada — inicia sesión y relanza la lista';
  } else if (cancelado) {
    registrar(`Cancelado. Descargados ${hechos}, ya estaban ${saltados}, fallos ${fallos}.`);
  } else {
    registrar(`Terminado: ${hechos} descargados${saltados ? `, ${saltados} ya estaban` : ''}${fallos ? `, ${fallos} fallos` : ''}.`);
  }
}

async function elegirYComenzar() {
  if (ejecutando) return;
  const sel = items.filter((it) => it.marcado);
  if (!sel.length) {
    registrar('No hay ningún archivo marcado.');
    return;
  }
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'gp-descargas', mode: 'readwrite' });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    registrar('No se pudo abrir el selector de carpeta: ' + ((e && e.message) || e));
    return;
  }
  await guardarHandle(dir);
  $('btnRecordada').classList.add('oculto');
  await descargar(dir, sel);
}

// ---------------- borrar (papelera de Amazon) y copiar nombres ----------------
async function borrarSeleccion() {
  const sel = items.filter((it) => it.marcado && it.estado !== 'En papelera');
  if (!sel.length) {
    registrar('No hay archivos marcados para borrar.');
    return;
  }
  if (ejecutando) return;
  let pestanas = [];
  try {
    pestanas = await chrome.tabs.query({ url: 'https://www.amazon.es/photos/*' });
  } catch (_) {}
  if (!pestanas.length) {
    registrar('Abre una pestaña de Amazon Photos (con la sesión iniciada) para poder mover a la papelera.');
    return;
  }
  ejecutando = true;
  $('btnDescargar').disabled = true;
  $('btnBorrar').disabled = true;
  $('btnCancelar').disabled = true;
  $('btnRecordada').disabled = true;
  actualizarContadores();
  const total = sel.length;
  const ids = sel.map((it) => it.nodo.id);
  let movidos = 0;
  let error = '';
  $('textoProgreso').textContent = `Moviendo a la papelera 0/${total}…`;
  for (let i = 0; i < ids.length; i += 50) {
    const trozo = ids.slice(i, i + 50);
    let resp = null;
    try {
      resp = await chrome.tabs.sendMessage(pestanas[0].id, { tipo: 'borrar_nodos', ids: trozo });
    } catch (e) {
      resp = { ok: false, error: (e && e.message) || String(e) };
    }
    if (!resp || !resp.ok) {
      error = (resp && resp.error) || 'error al borrar';
      break;
    }
    movidos += trozo.length;
    $('textoProgreso').textContent = `Moviendo a la papelera ${movidos}/${total}…`;
  }
  const setIds = new Set(ids.slice(0, movidos));
  for (const it of items) {
    if (setIds.has(it.nodo.id)) {
      it.estado = 'En papelera';
      it.marcado = false;
    }
  }
  redibujar();
  ejecutando = false;
  $('btnCancelar').disabled = true;
  $('btnRecordada').disabled = false;
  actualizarContadores();
  if (error) {
    registrar(`Borrado incompleto: ${movidos} movidos a la papelera; ${error}`);
    $('textoProgreso').textContent = `Papelera: ${movidos}/${total} · error: ${error}`;
  } else {
    registrar(`Movidos a la papelera: ${movidos} de ${total}. (Amazon Photos guarda la papelera 90 días y se pueden restaurar desde allí.)`);
    $('textoProgreso').textContent = `Movidos a la papelera: ${movidos} de ${total}`;
  }
}

async function copiarNombres() {
  const sel = items.filter((it) => it.marcado);
  if (!sel.length) return;
  const texto = sel.map((it) => it.nombre).join('\n');
  try {
    await navigator.clipboard.writeText(texto);
    registrar(`Copiados ${sel.length} nombres al portapapeles.`);
  } catch (e) {
    registrar('No se pudo copiar al portapapeles: ' + ((e && e.message) || e));
  }
}

async function usarRecordada() {
  if (ejecutando) return;
  const h = await leerHandle();
  if (!h) return;
  try {
    const estado = await h.queryPermission({ mode: 'readwrite' });
    if (estado !== 'granted') {
      const p = await h.requestPermission({ mode: 'readwrite' });
      if (p !== 'granted') {
        registrar('Sin permiso para escribir en la carpeta recordada.');
        return;
      }
    }
    await descargar(h, items.filter((it) => it.marcado));
  } catch (e) {
    registrar('No se pudo usar la carpeta recordada: ' + ((e && e.message) || e));
  }
}

// ---------------- arranque ----------------
async function iniciar() {
  $('filtroTexto').addEventListener('input', aplicarFiltro);
  $('btnMarcarFiltrados').addEventListener('click', () => {
    if (ejecutando) return;
    for (const idx of visibles) items[idx].marcado = true;
    actualizarContadores();
    redibujar();
  });
  $('btnTodo').addEventListener('click', () => {
    if (ejecutando) return;
    for (const it of items) it.marcado = true;
    actualizarContadores();
    redibujar();
  });
  $('btnNada').addEventListener('click', () => {
    if (ejecutando) return;
    for (const it of items) it.marcado = false;
    actualizarContadores();
    redibujar();
  });
  $('btnDescargar').addEventListener('click', elegirYComenzar);
  $('btnBorrar').addEventListener('click', () => {
    if (ejecutando) return;
    const sel = items.filter((it) => it.marcado && it.estado !== 'En papelera');
    if (!sel.length) {
      registrar('No hay archivos marcados para borrar.');
      return;
    }
    if (!confirmandoBorrado) {
      confirmandoBorrado = true;
      $('btnBorrar').classList.add('confirmar');
      $('btnBorrar').textContent = `¿Seguro? Mover ${sel.length} a la papelera (pulsa otra vez)`;
      temporizadorConfirmar = setTimeout(resetConfirmarBorrado, 6000);
      return;
    }
    resetConfirmarBorrado();
    borrarSeleccion();
  });
  $('btnCopiarNombres').addEventListener('click', copiarNombres);
  $('btnRecordada').addEventListener('click', usarRecordada);
  $('btnCancelar').addEventListener('click', () => {
    cancelado = true;
    registrar('Cancelación solicitada…');
  });
  $('btnCerrar').addEventListener('click', () => window.close());
  $('lista').addEventListener('scroll', redibujar);
  window.addEventListener('resize', redibujar);
  $('lista').addEventListener('change', (e) => {
    if (ejecutando) return;
    const t = e.target;
    if (!t || !t.matches || !t.matches('input[type="checkbox"]')) return;
    const fila = t.closest('.fila');
    if (!fila) return;
    const idx = Number(fila.dataset.idx);
    if (items[idx]) {
      items[idx].marcado = !!t.checked;
      actualizarContadores();
    }
  });

  let bruto = null;
  try {
    bruto = await chrome.storage.session.get('descarga_pendiente');
  } catch (_) {}
  datos = bruto && bruto.descarga_pendiente ? bruto.descarga_pendiente : null;
  if (!datos || !Array.isArray(datos.nodos) || !datos.nodos.length) {
    $('resumen').textContent = '';
    $('btnDescargar').disabled = true;
    const vacio = document.createElement('div');
    vacio.className = 'vacio';
    vacio.textContent = 'No hay ninguna lista pendiente. Abre Amazon Photos, pulsa el icono de la extensión y elige «Descargar» para preparar la lista.';
    $('lista').appendChild(vacio);
    return;
  }

  $('titulo').textContent = datos.sitio === 'amazon'
    ? 'Amazon Photos — elige los archivos (copiar o borrar)'
    : 'Google Photos — elige los archivos';
  const nombres = asignarNombres(datos.nodos);
  items = datos.nodos.map((n, i) => ({ nodo: n, nombre: nombres[i], marcado: true, estado: 'En cola' }));
  const totalBytes = datos.nodos.reduce((a, n) => a + (Number(n.size) || 0), 0);
  $('resumen').textContent = [
    datos.rango || '',
    `Amazon dice ${datos.totalAmazon != null ? datos.totalAmazon : datos.nodos.length}`,
    `en la lista ${datos.nodos.length}`,
    formatoTam(totalBytes),
    datos.yaDescargadas ? `(${datos.yaDescargadas} ya descargadas al preparar la lista)` : '',
  ].filter(Boolean).join(' · ');

  aplicarFiltro();
  actualizarContadores();

  const h = await leerHandle();
  if (h) {
    try {
      const estado = await h.queryPermission({ mode: 'readwrite' });
      if (estado === 'granted') {
        $('btnRecordada').textContent = `Usar carpeta recordada: ${h.name}`;
        $('btnRecordada').classList.remove('oculto');
      }
    } catch (_) {}
  }
}

document.addEventListener('DOMContentLoaded', iniciar);
