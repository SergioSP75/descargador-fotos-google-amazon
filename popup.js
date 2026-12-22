// Popup: pide los datos al usuario, habla con el content script de la pestaña
// (Google Photos o Amazon Photos) y pinta el progreso que este deja en
// chrome.storage.session (clave estado_tarea).

const $ = (id) => document.getElementById(id);

let pestanaActual = null;
let sitioActual = null; // 'google' | 'amazon' | null
let lineasLocales = [];

const RE_GOOGLE = /^https:\/\/photos\.google\.com\//;
const RE_AMAZON = /^https:\/\/www\.amazon\.[a-z.]+\/photos(\/|$|\?)/;

// ---------- arranque ----------
document.addEventListener('DOMContentLoaded', async () => {
  $('versionApp').textContent = 'v' + chrome.runtime.getManifest().version;
  rellenarAnios();
  await cargarPreferencias();
  engancharEventos();
  await conectar();
  await pintarEstadoGuardado();
  chrome.storage.onChanged.addListener((cambios, zona) => {
    if (zona === 'session' && cambios.estado_tarea) {
      pintarEstado(cambios.estado_tarea.newValue);
    }
  });
});

function rellenarAnios() {
  const anioActual = new Date().getFullYear();
  const desde = $('anioDesde');
  const hasta = $('anioHasta');
  for (let a = anioActual; a >= 2000; a--) {
    desde.add(new Option(a, a));
    hasta.add(new Option(a, a));
  }
  desde.value = '2000';
  hasta.value = String(anioActual);
}

async function cargarPreferencias() {
  const { preferencias = {} } = await chrome.storage.local.get('preferencias');
  const p = preferencias;
  if (p.modoFecha) {
    const radio = document.querySelector(`input[name="modoFecha"][value="${p.modoFecha}"]`);
    if (radio) radio.checked = true;
  }
  if (p.anioDesde) $('anioDesde').value = p.anioDesde;
  if (p.anioHasta) $('anioHasta').value = p.anioHasta;
  if (p.fechaDesde) $('fechaDesde').value = p.fechaDesde;
  if (p.fechaHasta) $('fechaHasta').value = p.fechaHasta;
  if (p.tipoContenido) {
    const radio = document.querySelector(`input[name="tipoContenido"][value="${p.tipoContenido}"]`);
    if (radio) radio.checked = true;
  }
  if (p.modoDescarga) $('modoDescarga').value = p.modoDescarga;
  if (p.tamanoLote) $('tamanoLote').value = p.tamanoLote;
  if (p.pausaMs) $('pausaMs').value = p.pausaMs;
  if (p.saltarHechas === false) $('saltarHechas').checked = false;
  if (p.precisarFrontera === false) $('precisarFrontera').checked = false;
  if (p.usarBusqueda === false) $('usarBusqueda').checked = false;
  if (p.usarFiltroAmazon === false) $('usarFiltroAmazon').checked = false;
  actualizarVisibilidadFechas();
  actualizarVisibilidadLote();
}

function guardarPreferencias() {
  const preferencias = {
    ...leerFiltro(),
    modoDescarga: $('modoDescarga').value,
    tamanoLote: Number($('tamanoLote').value) || 400,
    pausaMs: limitarPausa(Number($('pausaMs').value)),
    saltarHechas: $('saltarHechas').checked,
    precisarFrontera: $('precisarFrontera').checked,
    usarBusqueda: $('usarBusqueda').checked,
    usarFiltroAmazon: $('usarFiltroAmazon').checked,
  };
  chrome.storage.local.set({ preferencias });
}

function limitarPausa(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return 700;
  return Math.min(10000, Math.max(100, Math.round(n)));
}

// ---------- filtro ----------
function leerFiltro() {
  const modoFecha = document.querySelector('input[name="modoFecha"]:checked').value;
  const tipoContenido = document.querySelector('input[name="tipoContenido"]:checked').value;
  const filtro = { modoFecha, tipoContenido };
  if (modoFecha === 'anios') {
    filtro.anioDesde = Number($('anioDesde').value);
    filtro.anioHasta = Number($('anioHasta').value);
  } else {
    filtro.fechaDesde = $('fechaDesde').value;
    filtro.fechaHasta = $('fechaHasta').value;
  }
  return filtro;
}

function validarFiltro(filtro) {
  if (filtro.modoFecha === 'anios') {
    if (filtro.anioDesde > filtro.anioHasta) return 'El año "desde" es posterior al "hasta".';
  } else {
    if (!filtro.fechaDesde || !filtro.fechaHasta) return 'Escribe las dos fechas del rango.';
    if (filtro.fechaDesde > filtro.fechaHasta) return 'La fecha "desde" es posterior a la "hasta".';
  }
  return '';
}

function actualizarVisibilidadFechas() {
  const modo = document.querySelector('input[name="modoFecha"]:checked').value;
  $('filaAnios').classList.toggle('oculto', modo !== 'anios');
  $('filaFechas').classList.toggle('oculto', modo !== 'fechas');
}

function actualizarVisibilidadLote() {
  $('filaLote').classList.toggle('oculto', $('modoDescarga').value !== 'lotes');
}

// ---------- conexión con la pestaña ----------
function preguntarPestana(mensaje) {
  return new Promise((resolver) => {
    if (!pestanaActual) return resolver({ ok: false, error: 'sin pestaña' });
    chrome.tabs.sendMessage(pestanaActual.id, mensaje, (resp) => {
      if (chrome.runtime.lastError) return resolver({ ok: false, error: chrome.runtime.lastError.message });
      resolver(resp || { ok: false, error: 'sin respuesta' });
    });
  });
}

async function conectar() {
  pestanaActual = await new Promise((resolver) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (pestanas) => resolver(pestanas[0] || null));
  });
  const url = (pestanaActual && pestanaActual.url) || '';
  const esGoogle = RE_GOOGLE.test(url);
  const esAmazon = RE_AMAZON.test(url);
  const conectado = esGoogle || esAmazon;

  if (!conectado) {
    $('estadoConexion').textContent = 'sin conexión';
    $('estadoConexion').className = 'pastilla mal';
    $('sinConexion').classList.remove('oculto');
    $('panel').classList.add('oculto');
    return;
  }
  sitioActual = esGoogle ? 'google' : 'amazon';
  $('tituloSitio').textContent = esGoogle ? 'Google Photos' : 'Amazon Photos';
  $('filaBusqueda').classList.toggle('oculto', !esGoogle);
  $('filaFiltroAmazon').classList.toggle('oculto', esGoogle);

  const resp = await preguntarPestana({ tipo: 'ping' });
  if (!resp.ok) {
    $('estadoConexion').textContent = 'recarga la pestaña';
    $('estadoConexion').className = 'pastilla mal';
    $('sinConexion').classList.remove('oculto');
    $('sinConexion').querySelector('p').textContent =
      'La extensión se instaló después de abrir la página. Recarga la pestaña (F5) y vuelve a abrir este panel.';
    $('panel').classList.add('oculto');
    return;
  }
  $('estadoConexion').textContent = 'conectado';
  $('estadoConexion').className = 'pastilla ok';
  $('sinConexion').classList.add('oculto');
  $('panel').classList.remove('oculto');

  const versionExt = chrome.runtime.getManifest().version;
  if (resp.version && resp.version !== versionExt) {
    $('estadoConexion').textContent = 'recarga la pestaña';
    $('estadoConexion').className = 'pastilla mal';
    anadirLineaLocal(`⚠ La pestaña ejecuta la versión ${resp.version} de la extensión y la instalada es ${versionExt}: pulsa F5 en la pestaña de Photos.`);
  }

  // Si el estado guardado dice que hay tarea pero esta pestaña ya no la tiene
  // (se recargó a mitad), lo saneamos para no dejar los botones bloqueados.
  if (resp.ocupada === false) {
    const { estado_tarea } = await chrome.storage.session.get('estado_tarea');
    const deEstaPestana = !estado_tarea || estado_tarea.tabId == null || resp.tabId == null || estado_tarea.tabId === resp.tabId;
    if (estado_tarea && estado_tarea.enMarcha && deEstaPestana) {
      await chrome.storage.session.set({
        estado_tarea: { ...estado_tarea, enMarcha: false, fase: '', texto: 'Tarea interrumpida (la pestaña se recargó)' },
      });
    }
  }
}

// ---------- acciones ----------
function engancharEventos() {
  $('btnAbrir').addEventListener('click', () => chrome.tabs.create({ url: 'https://photos.google.com/' }));
  $('btnAbrirAmazon').addEventListener('click', () => chrome.tabs.create({ url: 'https://www.amazon.es/photos/all' }));

  document.querySelectorAll('input[name="modoFecha"]').forEach((r) =>
    r.addEventListener('change', () => { actualizarVisibilidadFechas(); guardarPreferencias(); })
  );
  document.querySelectorAll('input[name="tipoContenido"]').forEach((r) =>
    r.addEventListener('change', guardarPreferencias)
  );
  $('modoDescarga').addEventListener('change', () => { actualizarVisibilidadLote(); guardarPreferencias(); });
  ['anioDesde', 'anioHasta', 'fechaDesde', 'fechaHasta', 'tamanoLote', 'pausaMs', 'saltarHechas', 'precisarFrontera', 'usarBusqueda', 'usarFiltroAmazon'].forEach((id) => {
    $(id).addEventListener('change', guardarPreferencias);
  });

  $('btnEscanear').addEventListener('click', () => lanzar('escanear'));
  $('btnDescargar').addEventListener('click', () => lanzar('descargar'));
  $('btnBorrar').addEventListener('click', () => lanzar('borrar'));
  $('btnParar').addEventListener('click', async () => {
    await preguntarPestana({ tipo: 'parar' });
    anadirLineaLocal('⏹ Parada solicitada...');
  });
  $('btnDiagnostico').addEventListener('click', async () => {
    await preguntarPestana({ tipo: 'diagnostico' });
  });
  $('btnCopiar').addEventListener('click', async () => {
    const texto = $('registro').textContent || '';
    try {
      await navigator.clipboard.writeText(texto);
      anadirLineaLocal('📋 Registro copiado al portapapeles.');
    } catch (_) {
      anadirLineaLocal('No se pudo copiar automáticamente; selecciona el texto del registro a mano.');
    }
  });
  $('btnOlvidar').addEventListener('click', async () => {
    await chrome.storage.local.remove('descargados');
    anadirLineaLocal('Registro de descargas olvidado.');
  });
}

async function lanzar(accion) {
  const filtro = leerFiltro();
  const error = validarFiltro(filtro);
  if (error) {
    anadirLineaLocal('⚠ ' + error);
    return;
  }
  guardarPreferencias();
  const ajustes = {
    modoDescarga: $('modoDescarga').value,
    tamanoLote: Math.min(1000, Math.max(20, Number($('tamanoLote').value) || 400)),
    pausaMs: limitarPausa($('pausaMs').value),
    saltarHechas: $('saltarHechas').checked,
    precisarFrontera: $('precisarFrontera').checked,
    usarBusqueda: $('usarBusqueda').checked,
    usarFiltroAmazon: $('usarFiltroAmazon').checked,
  };
  const resp = await preguntarPestana({ tipo: accion, filtro, ajustes });
  if (!resp || !resp.ok) {
    anadirLineaLocal('✖ ' + ((resp && resp.error) || 'no se pudo iniciar la tarea'));
  } else {
    $('textoProgreso').textContent = 'Tarea enviada a la página…';
  }
}

// ---------- pintado del estado ----------
async function pintarEstadoGuardado() {
  const { estado_tarea } = await chrome.storage.session.get('estado_tarea');
  if (estado_tarea) pintarEstado(estado_tarea);
}

function pintarEstado(e) {
  if (!e) return;
  const activa = !!e.enMarcha;
  fijarBotones(activa);

  const etiquetas = { escaneando: 'Escaneando', descargando: 'Descargando', borrando: 'Borrando' };
  const total = Number(e.total) || 0;
  const hechas = Number(e.hechas) || 0;
  const fallos = Number(e.fallos) || 0;

  if (e.fase && etiquetas[e.fase]) {
    const escaneando = e.fase === 'escaneando';
    const pct = (!escaneando && total > 0) ? Math.min(100, Math.round((hechas / total) * 100)) : 100;
    $('barraRelleno').style.width = pct + '%';
    $('barraRelleno').style.opacity = escaneando ? '0.45' : '1';
    $('textoProgreso').textContent = escaneando
      ? `Escaneando · en el rango: ${total}`
      : `${etiquetas[e.fase]} · en el rango: ${total} · hechas: ${hechas}${fallos ? ` · fallos: ${fallos}` : ''}${e.texto ? ' · ' + e.texto : ''}`;
  } else {
    $('barraRelleno').style.opacity = '1';
    $('barraRelleno').style.width = '100%';
    $('textoProgreso').textContent = e.texto || 'Sin tarea en marcha';
  }

  $('cuentas').classList.remove('oculto');
  $('nEncontradas').textContent = total;
  $('nHechas').textContent = hechas;
  $('nFallos').textContent = fallos;

  const lineas = Array.isArray(e.log) ? e.log.slice(-120) : [];
  const todo = [...lineas, ...lineasLocales].join('\n');
  $('registro').textContent = todo;
  $('registro').scrollTop = $('registro').scrollHeight;
}

function fijarBotones(enMarcha) {
  $('btnEscanear').disabled = enMarcha;
  $('btnDescargar').disabled = enMarcha;
  $('btnBorrar').disabled = enMarcha;
  $('btnParar').classList.toggle('oculto', !enMarcha);
}

// Las líneas que genera el propio popup se guardan y se añaden al final del registro.
function anadirLineaLocal(texto) {
  lineasLocales.push(texto);
  $('registro').textContent += ($('registro').textContent ? '\n' : '') + texto;
  $('registro').scrollTop = $('registro').scrollHeight;
}
