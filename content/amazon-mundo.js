// content/amazon-mundo.js — se ejecuta en el MUNDO DE LA PÁGINA (world: MAIN) al
// arrancar, antes de los scripts de Amazon. Envuelve fetch y XMLHttpRequest para
// anotar las URLs y cabeceras de las peticiones de datos (/drive/...), y las deja
// en atributos data-* del <html> para que las lea el content script aislado
// (content/amazon.js). Este archivo NO imprime tokens ni cookies por consola.
(() => {
  if (window.__gpMundoAmazon) return;
  window.__gpMundoAmazon = true;

  const MAX_URLS = 14;
  let urls = [];

  function ponerAtributo(nombre, valor) {
    try {
      const trozo = String(valor || '');
      document.documentElement.setAttribute(nombre, trozo.length > 12000 ? trozo.slice(0, 12000) : trozo);
    } catch (_) {}
  }

  function anotarUrl(url) {
    try {
      urls = [...urls.filter((u) => u !== url), url].slice(-MAX_URLS);
      ponerAtributo('data-gp-urls', JSON.stringify(urls));
    } catch (_) {}
  }

  function normalizarCabeceras(cabeceras) {
    const salida = {};
    if (!cabeceras) return salida;
    try {
      if (typeof cabeceras.forEach === 'function') {
        cabeceras.forEach((valor, clave) => { salida[String(clave)] = String(valor); });
      } else if (typeof cabeceras === 'object') {
        for (const [clave, valor] of Object.entries(cabeceras)) {
          if (valor != null) salida[String(clave)] = String(valor);
        }
      }
    } catch (_) {}
    return salida;
  }

  function esDeDatos(url) {
    return /\/drive\/v1\//i.test(url) || /\/cdrs\/drive\//i.test(url);
  }

  function anotarPeticion(url, cabeceras) {
    if (!url || !esDeDatos(url)) return;
    anotarUrl(url.replace(/([?&]_|_=)\d+/g, '$1_'));
    if (/\/drive\/v1\/search\?/i.test(url) && /asset=ALL/i.test(url)) {
      const cab = normalizarCabeceras(cabeceras);
      // Solo nombres de cabeceras y su longitud en consola; los valores van en
      // el atributo para que el content script los use al reproducir la llamada.
      try {
        console.log('[gp] petición de búsqueda de Amazon capturada · cabeceras:', Object.keys(cab).join(', '));
      } catch (_) {}
      ponerAtributo('data-gp-req', JSON.stringify({ url, cabeceras: cab, cuando: Date.now() }));
    }
  }

  // --- fetch ---
  const fetchOriginal = window.fetch;
  if (typeof fetchOriginal === 'function') {
    window.fetch = function (entrada, init) {
      try {
        const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
        let cab = init && init.headers;
        if (!cab && entrada && entrada.headers) cab = entrada.headers;
        anotarPeticion(url, cab);
      } catch (_) {}
      return fetchOriginal.apply(this, arguments);
    };
  }

  // --- XMLHttpRequest ---
  try {
    const abrir = XMLHttpRequest.prototype.open;
    const enviar = XMLHttpRequest.prototype.send;
    const ponerCabecera = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function (metodo, url) {
      try {
        this.__gpUrl = String(url || '');
        this.__gpCabeceras = {};
      } catch (_) {}
      return abrir.apply(this, arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (clave, valor) {
      try {
        if (this.__gpCabeceras) this.__gpCabeceras[String(clave)] = String(valor);
      } catch (_) {}
      return ponerCabecera.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      try { anotarPeticion(this.__gpUrl || '', this.__gpCabeceras || {}); } catch (_) {}
      return enviar.apply(this, arguments);
    };
  } catch (_) {}
})();
