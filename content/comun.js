// content/comun.js — utilidades compartidas por los content scripts de los sitios
// (Google Photos y Amazon Photos): estado y registro, eventos de descarga,
// intérprete de fechas, desplazamiento y búsqueda de botones por texto/aria-label.
(() => {
  if (window.GPComun) return;

  const CLAVE_ESTADO = 'estado_tarea';
  const MAX_LOG = 200;

  // Estado vivo: se muta siempre con Object.assign para que todos vean los cambios.
  const estado = { enMarcha: false, fase: '', total: 0, hechas: 0, fallos: 0, texto: '', log: [] };

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  function hora() {
    return new Date().toTimeString().slice(0, 8);
  }

  // Despierta al service worker para que deje chrome.storage.session accesible
  // desde el content script (si el navegador acaba de arrancar aún no se ha ejecutado).
  // 'listo' resuelve cuando el worker ha contestado (o ha fallado).
  let tabIdCache = null;
  const listo = (async () => {
    try {
      await chrome.runtime.sendMessage({ tipo: 'despertar' });
    } catch (_) {}
  })();

  async function tabId() {
    if (tabIdCache !== null) return tabIdCache;
    try {
      const r = await chrome.runtime.sendMessage({ tipo: 'quien_soy' });
      tabIdCache = r && r.tabId != null ? r.tabId : null;
    } catch (_) {
      tabIdCache = null;
    }
    return tabIdCache;
  }

  // Además del estado en memoria (storage.session), dejamos el diario en
  // storage.local para poder analizarlo después desde el perfil de Chrome.
  async function persistirDiario() {
    try {
      await chrome.storage.local.set({
        diario: (estado.log || []).slice(-150),
        diario_estado: {
          enMarcha: !!estado.enMarcha,
          fase: estado.fase,
          total: estado.total,
          hechas: estado.hechas,
          fallos: estado.fallos,
          texto: estado.texto,
          cuando: Date.now(),
          url: location.href,
        },
      });
    } catch (_) {}
  }

  async function guardarEstado(parcial = {}) {
    Object.assign(estado, parcial);
    await listo;
    try {
      await chrome.storage.session.set({ [CLAVE_ESTADO]: { ...estado } });
    } catch (_) {}
    await persistirDiario();
  }

  async function log(linea) {
    estado.log = [...(estado.log || []), `${hora()} ${linea}`].slice(-MAX_LOG);
    try {
      await listo;
      await chrome.storage.session.set({ [CLAVE_ESTADO]: { ...estado } });
    } catch (_) {}
    await persistirDiario();
  }

  function comprobarCancelada(ctl) {
    if (ctl && ctl.cancelado) {
      const e = new Error('cancelada');
      e.cancelada = true;
      throw e;
    }
  }

  async function pausa(ctl, ms) {
    const hasta = Date.now() + Math.max(0, ms || 0);
    while (Date.now() < hasta) {
      comprobarCancelada(ctl);
      await dormir(Math.min(100, Math.max(0, hasta - Date.now())));
    }
  }

  function nombreCorto(ruta) {
    const s = String(ruta || '');
    const partes = s.split(/[\\/]/).filter(Boolean);
    return partes.length ? partes[partes.length - 1] : s;
  }

  // ====================== eventos de descarga (background) ======================
  const eventosDescarga = [];
  const oyentesDescarga = new Set();

  function avisarDescarga(ev) {
    const evento = { ...ev, cuando: ev.cuando || Date.now() };
    eventosDescarga.push(evento);
    if (eventosDescarga.length > 200) eventosDescarga.shift();
    for (const oy of [...oyentesDescarga]) {
      try { oy(evento); } catch (_) {}
    }
  }

  function vaciarDescargas() {
    eventosDescarga.length = 0;
  }

  function esperarDescarga(ctl, predicado, timeoutMs) {
    return new Promise((resolver) => {
      let terminado = false;
      let temporizador = null;
      let vigia = null;
      const acabar = (valor) => {
        if (terminado) return;
        terminado = true;
        oyentesDescarga.delete(oy);
        clearTimeout(temporizador);
        clearInterval(vigia);
        resolver(valor);
      };
      const oy = (ev) => { if (predicado(ev)) acabar(ev); };
      const ya = [...eventosDescarga].reverse().find(predicado);
      if (ya) return acabar(ya);
      oyentesDescarga.add(oy);
      temporizador = setTimeout(() => acabar(null), timeoutMs);
      vigia = setInterval(() => { if (ctl && ctl.cancelado) acabar(null); }, 200);
    });
  }

  // =============================== fechas ===============================
  const MESES = (() => {
    const m = {};
    const poner = (nombres, num) => nombres.forEach((n) => { m[n] = num; });
    poner(['enero', 'ene', 'january', 'jan'], 1);
    poner(['febrero', 'feb', 'february'], 2);
    poner(['marzo', 'mar', 'march'], 3);
    poner(['abril', 'abr', 'april', 'apr'], 4);
    poner(['mayo', 'may', 'may'], 5);
    poner(['junio', 'jun', 'june'], 6);
    poner(['julio', 'jul', 'july'], 7);
    poner(['agosto', 'ago', 'august', 'aug'], 8);
    poner(['septiembre', 'setiembre', 'sep', 'sept', 'september'], 9);
    poner(['octubre', 'oct', 'october'], 10);
    poner(['noviembre', 'nov', 'november'], 11);
    poner(['diciembre', 'dic', 'december', 'dec'], 12);
    return m;
  })();

  function normalizar(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  const inicioDiaMs = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const finDiaMs = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();

  function rangoDia(dia, mes, anio, texto) {
    return {
      desdeMs: new Date(anio, mes - 1, dia).getTime(),
      hastaMs: new Date(anio, mes - 1, dia, 23, 59, 59, 999).getTime(),
      grano: 'dia',
      texto,
    };
  }

  // Interpreta textos de encabezado de cronología: "enero de 2020", "ene 2020",
  // "12 de enero de 2020", "January 12, 2020", "Hoy", "Ayer", "2020"...
  // Devuelve {desdeMs, hastaMs, grano, texto} o null.
  function parsearFechaTexto(txt) {
    if (!txt) return null;
    const original = String(txt).trim();
    const t = normalizar(original);
    if (!t) return null;
    const ahora = new Date();

    if (t.length < 24 && /\b(hoy|today)\b/.test(t)) {
      return { desdeMs: inicioDiaMs(ahora), hastaMs: ahora.getTime(), grano: 'dia', texto: original };
    }
    if (t.length < 24 && /\b(ayer|yesterday)\b/.test(t)) {
      const d = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 1);
      return { desdeMs: inicioDiaMs(d), hastaMs: finDiaMs(d), grano: 'dia', texto: original };
    }
    if (/(esta semana|this week)/.test(t)) {
      const d = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 6);
      return { desdeMs: inicioDiaMs(d), hastaMs: ahora.getTime(), grano: 'semana', texto: original };
    }
    if (/(este mes|this month)/.test(t)) {
      return { desdeMs: new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime(), hastaMs: ahora.getTime(), grano: 'mes', texto: original };
    }

    let m;
    // "12 de enero de 2020" / "12 ene 2020" (exige año: "5 de mayo" a secas
    // podría ser un álbum o una etiqueta y no una fecha fiable)
    m = t.match(/(\d{1,2})\s*(?:de\s+)?([a-z]+)\.?\s*(?:de\s+)?(\d{4})\b/);
    if (m && MESES[m[2]]) {
      const dia = Number(m[1]);
      const anio = Number(m[3]);
      if (dia >= 1 && dia <= 31) return rangoDia(dia, MESES[m[2]], anio, original);
    }
    // "January 12, 2020" / "Jan 12 2020"
    m = t.match(/([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/);
    if (m && MESES[m[1]]) {
      const dia = Number(m[2]);
      if (dia >= 1 && dia <= 31) return rangoDia(dia, MESES[m[1]], Number(m[3]), original);
    }
    // "enero de 2020" / "ene 2020"
    m = t.match(/([a-z]+)\.?\s*(?:de\s+)?(\d{4})\b/);
    if (m && MESES[m[1]]) {
      const mes = MESES[m[1]];
      const anio = Number(m[2]);
      return { desdeMs: new Date(anio, mes - 1, 1).getTime(), hastaMs: new Date(anio, mes, 1).getTime() - 1, grano: 'mes', texto: original };
    }
    // Solo año (el texto debe ser exactamente el año, no "Álbum 2020")
    m = t.match(/^(?:ano\s*|year\s*)?((?:19|20)\d{2})$/);
    if (m) {
      const anio = Number(m[1]);
      return { desdeMs: new Date(anio, 0, 1).getTime(), hastaMs: new Date(anio, 11, 31, 23, 59, 59, 999).getTime(), grano: 'anio', texto: original };
    }
    return null;
  }

  function solapa(a, b) {
    return a.desdeMs <= b.hastaMs && a.hastaMs >= b.desdeMs;
  }

  function dentro(f, rango) {
    return f.desdeMs >= rango.desdeMs && f.hastaMs <= rango.hastaMs;
  }

  function rangoDeFiltro(filtro) {
    if (filtro.modoFecha === 'fechas') {
      const [a1, m1, d1] = String(filtro.fechaDesde).split('-').map(Number);
      const [a2, m2, d2] = String(filtro.fechaHasta).split('-').map(Number);
      return {
        desdeMs: new Date(a1, m1 - 1, d1, 0, 0, 0, 0).getTime(),
        hastaMs: new Date(a2, m2 - 1, d2, 23, 59, 59, 999).getTime(),
        etiqueta: `${filtro.fechaDesde} → ${filtro.fechaHasta}`,
      };
    }
    return {
      desdeMs: new Date(filtro.anioDesde, 0, 1).getTime(),
      hastaMs: new Date(filtro.anioHasta, 11, 31, 23, 59, 59, 999).getTime(),
      etiqueta: filtro.anioDesde === filtro.anioHasta ? `${filtro.anioDesde}` : `${filtro.anioDesde}–${filtro.anioHasta}`,
    };
  }

  // ============================= DOM: utilidades =============================
  function esVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  }

  function ariaLabelDe(el) {
    if (!el) return '';
    return (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
  }

  function buscarScroller() {
    const altoVentana = window.innerHeight || 800;
    let mejor = document.scrollingElement || document.documentElement;
    let mejorAlto = mejor ? mejor.scrollHeight - mejor.clientHeight : 0;
    const candidatos = document.querySelectorAll('div, main, [role="main"], section');
    for (const el of candidatos) {
      let st;
      try { st = getComputedStyle(el); } catch (_) { continue; }
      if (!/(auto|scroll|overlay)/.test(st.overflowY)) continue;
      // Una caja desplazable de verdad cabe en la ventana; si "ocupa" miles de
      // píxeles es un contenedor estirado y no el que se desplaza.
      if (el.clientHeight < 200 || el.clientHeight > altoVentana * 1.6) continue;
      const alto = el.scrollHeight - el.clientHeight;
      if (alto > mejorAlto) {
        mejor = el;
        mejorAlto = alto;
      }
    }
    return mejor;
  }

  // =========================== desplazamiento ===========================
  async function irAlInicio(scroller, ctl) {
    let estable = 0;
    for (let i = 0; i < 40; i++) {
      comprobarCancelada(ctl);
      scroller.scrollTop = 0;
      await dormir(220);
      if (scroller.scrollTop === 0) {
        estable++;
        if (estable >= 2) break;
      } else estable = 0;
    }
    await dormir(450);
  }

  async function avanzarUnaPantalla(scroller, ctl, fraccion = 0.8) {
    const antes = scroller.scrollTop;
    scroller.scrollBy(0, Math.max(200, Math.round(scroller.clientHeight * fraccion)));
    await dormir(350);
    const limite = Date.now() + 4000;
    // OJO: se compara con la posición ANTES del scroll (el scroll es síncrono).
    let visto = antes;
    while (Date.now() < limite) {
      comprobarCancelada(ctl);
      await dormir(200);
      const ahora = scroller.scrollTop;
      if (ahora !== visto) {
        visto = ahora;
        await dormir(450);
        break;
      }
    }
    const alFinal = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
    const noSeMueve = scroller.scrollTop === antes;
    return { alFinal, noSeMueve };
  }

  // Cuenta de elementos seleccionados según la barra superior (probando el texto
  // de los elementos que hay en la franja de arriba, sin recorrer todo el DOM).
  function contadorBarra() {
    const trozos = [];
    const alto = Math.min(window.innerHeight, 220);
    for (const fy of [0.02, 0.05, 0.09]) {
      for (const fx of [0.12, 0.3, 0.5, 0.7, 0.88]) {
        const el = document.elementFromPoint(Math.round(window.innerWidth * fx), Math.round(alto * fy));
        if (!el) continue;
        const raiz = el.closest('[role="banner"], header, nav, [role="toolbar"]') || el;
        const t = (raiz.innerText || '').trim();
        if (t && t.length < 250) trozos.push(t);
      }
    }
    const m = trozos.join(' ').match(/(\d+)\s*(?:elementos?\s+)?(?:seleccionad[oa]s?|selected)/i);
    return m ? Number(m[1]) : null;
  }

  // ====================== botones por texto / aria-label ======================
  function botonesDeTexto(regex) {
    const out = [];
    for (const el of document.querySelectorAll('button, [role="button"], a[role="button"], input[type="button"]')) {
      if (!esVisible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const t = [el.getAttribute('aria-label'), el.getAttribute('title'), el.innerText || el.value || ''].filter(Boolean).join(' ').trim();
      if (!t) continue;
      if (regex.test(t)) out.push({ el, t, top: el.getBoundingClientRect().top });
    }
    return out;
  }

  function buscarBoton(regex, opciones = {}) {
    const lista = botonesDeTexto(regex).sort((a, b) => a.top - b.top);
    if (opciones.soloCercaArriba) {
      return lista.find((b) => b.top < 280) || null;
    }
    return lista[0] || null;
  }

  window.GPComun = {
    estado,
    guardarEstado,
    log,
    dormir,
    hora,
    listo,
    tabId,
    comprobarCancelada,
    pausa,
    nombreCorto,
    avisarDescarga,
    vaciarDescargas,
    esperarDescarga,
    parsearFechaTexto,
    rangoDeFiltro,
    solapa,
    dentro,
    normalizar,
    esVisible,
    ariaLabelDe,
    buscarScroller,
    irAlInicio,
    avanzarUnaPantalla,
    botonesDeTexto,
    buscarBoton,
    contadorBarra,
  };
})();
