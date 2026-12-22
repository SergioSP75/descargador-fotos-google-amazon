// Service worker: avisa a los content scripts (Google Photos / Amazon Photos) de
// las descargas que pasan por Chrome, deja chrome.storage.session accesible desde
// los content scripts, responde con el id de pestaña y hace de "despertador".

function permitirSessionEnContentScripts() {
  try {
    return chrome.storage.session
      .setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
      .catch(() => {});
  } catch (_) {
    return Promise.resolve();
  }
}
permitirSessionEnContentScripts();

chrome.runtime.onInstalled.addListener(() => { permitirSessionEnContentScripts(); });
chrome.runtime.onStartup.addListener(() => { permitirSessionEnContentScripts(); });

const PAGINAS_DE_INTERES = [
  'https://photos.google.com/*',
  'https://www.amazon.com/photos/*',
  'https://www.amazon.es/photos/*',
  'https://www.amazon.co.uk/photos/*',
  'https://www.amazon.de/photos/*',
  'https://www.amazon.fr/photos/*',
  'https://www.amazon.it/photos/*',
  'https://www.amazon.ca/photos/*',
  'https://www.amazon.com.mx/photos/*',
];

function avisarPestanas(mensaje) {
  chrome.tabs.query({ url: PAGINAS_DE_INTERES }, (pestanas) => {
    for (const p of pestanas) {
      chrome.tabs.sendMessage(p.id, mensaje).catch(() => {});
    }
  });
}

// Nombres de descarga en storage.session para no perderlos si el worker se duerme.
function guardarNombreDescarga(id, nombre) {
  const clave = `descarga_${id}`;
  const datos = { [clave]: nombre };
  try { chrome.storage.session.set(datos).catch(() => {}); } catch (_) {}
}

function leerNombreDescarga(id, alTener) {
  const clave = `descarga_${id}`;
  try {
    chrome.storage.session.get(clave).then((datos) => {
      chrome.storage.session.remove(clave).catch(() => {});
      alTener(datos && datos[clave] ? datos[clave] : '');
    }).catch(() => alTener(''));
  } catch (_) {
    alTener('');
  }
}

chrome.runtime.onMessage.addListener((msg, emisor, responder) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.tipo === 'despertar') {
    permitirSessionEnContentScripts().then(() => responder({ ok: true }));
    return true;
  }
  if (msg.tipo === 'quien_soy') {
    responder({ ok: true, tabId: emisor && emisor.tab ? emisor.tab.id : null });
    return true;
  }
  if (msg.tipo === 'abrir_seleccion') {
    const url = chrome.runtime.getURL('seleccion.html');
    (async () => {
      try {
        const todas = await chrome.tabs.query({});
        const existente = todas.find((t) => String(t.url || '').startsWith(url));
        if (existente) {
          await chrome.tabs.update(existente.id, { active: true });
          await chrome.tabs.reload(existente.id);
          responder({ ok: true, tabId: existente.id, reutilizada: true });
        } else {
          const t = await chrome.tabs.create({ url, active: true });
          responder({ ok: true, tabId: t.id });
        }
      } catch (e) {
        responder({ ok: false, error: (e && e.message) || String(e) });
      }
    })();
    return true;
  }
  if (msg.tipo === 'descargar_url') {
    const { url, nombre } = msg;
    if (!url) {
      responder({ ok: false, error: 'sin url' });
      return true;
    }
    const opciones = { url, conflictAction: 'uniquify', saveAs: false };
    if (nombre) opciones.filename = String(nombre).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 180);
    chrome.downloads.download(opciones, (id) => {
      if (chrome.runtime.lastError || !id) {
        responder({ ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'no se pudo descargar' });
      } else {
        responder({ ok: true, id });
      }
    });
    return true;
  }
});

chrome.downloads.onCreated.addListener((item) => {
  guardarNombreDescarga(item.id, item.filename || item.url || '');
  avisarPestanas({
    tipo: 'descarga_iniciada',
    id: item.id,
    url: item.url,
    nombre: item.filename || '',
    cuando: Date.now(),
  });
});

// Ojo: este listener NO puede ser async (Chrome no espera la promesa).
chrome.downloads.onChanged.addListener((delta) => {
  // El nombre definitivo del archivo suele llegar en onChanged.
  if (delta.filename && delta.filename.current) {
    guardarNombreDescarga(delta.id, delta.filename.current);
  }
  if (!delta.state) return;
  const st = delta.state.current;
  if (st !== 'complete' && st !== 'interrupted') return;
  const id = delta.id;
  leerNombreDescarga(id, (nombre) => {
    avisarPestanas({
      tipo: 'descarga_terminada',
      id,
      nombre,
      correcta: st === 'complete',
      cuando: Date.now(),
    });
  });
});
