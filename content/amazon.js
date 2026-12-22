// content/amazon.js — adaptador para Amazon Photos (www.amazon.*/photos/...).
// Amazon cambia a menudo el DOM y no hay documentación de sus clases, así que
// aquí se usan varias estrategias a la vez:
//   - controles de selección: .count-select, input[type=checkbox], [role=checkbox],
//     botones con aria-label de "seleccionar";
//   - miniaturas: a.node-link, .mosaic-item o el ancestro del control con un <img>;
//   - fechas: encabezados / elementos con "date" o "header" en la clase, y también
//     el texto accesible (aria-label/alt) de cada miniatura;
//   - descarga y borrado: botones de la barra superior (o .download-link) y, para
//     borrar, el diálogo de confirmación (aside.TrashConfirm / role=dialog).
// El Diagnóstico del popup vuelca los contadores y muestras para poder ajustar.
(() => {
  if (window.__gpAmazonCargado) return;
  window.__gpAmazonCargado = true;

  const C = window.GPComun;
  const {
    estado, guardarEstado, log, dormir, hora, comprobarCancelada, pausa, nombreCorto,
    avisarDescarga, vaciarDescargas, esperarDescarga,
    parsearFechaTexto, rangoDeFiltro, solapa, dentro, normalizar,
    esVisible, ariaLabelDe, buscarScroller, irAlInicio, avanzarUnaPantalla, buscarBoton,
    tabId, listo, contadorBarra,
  } = C;

  let tareaActiva = null;

  const RE_GRUPO = /(select all|seleccionar (todas|todos|todo)|todas las (fotos|imágenes|imagenes)|all (photos|items)|seleccionar todo)/i;
  const RE_DESCARGAR = /\b(descargar|download)\b/i;
  const RE_ELIMINAR = /\b(eliminar|borrar|delete|papelera|trash|move to trash)\b/i;

  // ===================== filtro de fechas de Amazon =====================
  // Amazon usa la vista /photos/all?timeYear=2025&lcf=time (y, por lo que
  // parece, timeMonth=1..12 y timeDay=1..31; verificado solo para "sin fecha"
  // con timeYear=1000). Cada paso es una navegación que recarga la página y
  // la tarea se reanuda (tarea_pendiente en storage.session).
  const CLAVE_PENDIENTE = 'tarea_pendiente';

  function pasosDeFiltro(filtro) {
    const pasos = [];
    if (filtro.modoFecha === 'anios') {
      // La web de Amazon usa la ruta nativa /photos/search/all/<año> al filtrar por año
      for (let anio = Number(filtro.anioDesde); anio <= Number(filtro.anioHasta); anio++) {
        pasos.push({
          etiqueta: String(anio),
          ruta: `/photos/search/all/${anio}`,
          params: { timeYear: anio, lcf: 'time' },
        });
      }
      return pasos;
    }
    const [a1, m1, d1] = String(filtro.fechaDesde).split('-').map(Number);
    const [a2, m2, d2] = String(filtro.fechaHasta).split('-').map(Number);
    const desde = new Date(a1, m1 - 1, d1);
    const hasta = new Date(a2, m2 - 1, d2);
    let cursor = new Date(desde.getFullYear(), desde.getMonth(), 1);
    let guardia = 0;
    while (cursor <= hasta && guardia++ < 600) {
      const anio = cursor.getFullYear();
      const mes = cursor.getMonth() + 1;
      const inicioMes = new Date(anio, mes - 1, 1);
      const finMes = new Date(anio, mes, 0);
      if (inicioMes >= desde && finMes <= hasta) {
        pasos.push({ etiqueta: `${mes}/${anio}`, params: { timeYear: anio, timeMonth: mes, lcf: 'time' } });
      } else {
        const ini = inicioMes < desde ? desde : inicioMes;
        const fin = finMes > hasta ? hasta : finMes;
        for (let d = new Date(ini); d <= fin; d.setDate(d.getDate() + 1)) {
          pasos.push({
            etiqueta: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
            params: { timeYear: d.getFullYear(), timeMonth: d.getMonth() + 1, timeDay: d.getDate(), lcf: 'time' },
          });
        }
      }
      cursor = new Date(anio, mes, 1);
    }
    return pasos;
  }

  function urlDeFiltro(paso) {
    if (paso && paso.ruta) return location.origin + paso.ruta;
    const params = (paso && paso.params) || {};
    const q = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return `${location.origin}/photos/all?${q}`;
  }

  function esControl(el) {
    if (!el || !el.matches) return false;
    if (/count-select/i.test(String(el.className || ''))) return true;
    if (el.tagName === 'INPUT' && el.type === 'checkbox') return true;
    if (el.getAttribute('role') === 'checkbox') return true;
    if (/^(button|a)$/i.test(el.tagName) && /(select|selecc)/i.test(ariaLabelDe(el))) return true;
    return false;
  }

  function esControlDeGrupo(el) {
    return RE_GRUPO.test(ariaLabelDe(el)) || /select-all|selectall/i.test(String(el.className || ''));
  }

  function estadoMarcado(el) {
    if (!el) return false;
    if (el.tagName === 'INPUT') return !!el.checked;
    if (el.getAttribute('aria-checked') === 'true') return true;
    if (el.getAttribute('aria-pressed') === 'true') return true;
    // La clase 'active' solo vale en los controles de selección de Amazon
    // (.count-select), no en cualquier elemento con clase genérica.
    const cls = String(el.className || '');
    if (/count-select/i.test(cls) && /\b(active|selected|checked)\b/i.test(cls)) return true;
    return false;
  }

  function tipoDeItem(item) {
    const e = normalizar(item.etiqueta || '');
    if (/(video|reproducir|play)/.test(e)) return 'video';
    if (/(foto|photo|imagen|image)/.test(e)) return 'foto';
    if (/\b\d{1,2}:\d{2}\b/.test(e)) return 'video';
    return 'desconocido';
  }

  // ========================== lectura de la rejilla ==========================
  const SEL_NODOS = [
    'h1', 'h2', 'h3', 'h4', '[role="heading"]',
    '[class*="date" i]',
    '[class*="count-select" i]', 'input[type="checkbox"]', '[role="checkbox"]',
    'button[aria-label*="select" i]', 'button[aria-label*="selecc" i]',
  ].join(', ');

  function subirABaldosa(control, scroller) {
    let raiz = control;
    for (let i = 0; i < 12 && raiz && raiz !== scroller && raiz !== document.body; i++) {
      const img = raiz.querySelector('img');
      if (img) {
        // Si dentro hay más de un control, aún no estamos en la baldosa.
        const controles = [...raiz.querySelectorAll('.count-select, input[type="checkbox"], [role="checkbox"]')]
          .filter((c) => !esControlDeGrupo(c));
        if (controles.length <= 1) return { raiz, img };
      }
      raiz = raiz.parentElement;
    }
    return { raiz: control.parentElement, img: null };
  }

  function claveDeAmazon(raiz, control, img, indice) {
    // 1) enlace a la foto de la baldosa (sin el host, pero con la query: la
    //    identidad puede ir ahí)
    const enlace = (raiz && raiz.querySelector('a[href]')) || (control && control.closest('a[href]')) || (img && img.closest('a[href]'));
    if (enlace) {
      const href = enlace.getAttribute('href') || '';
      if (href && !/^javascript:/i.test(href)) {
        return 'az:' + href.replace(/^https?:\/\/[^/]+/i, '').slice(0, 180);
      }
    }
    // 2) algún atributo con pinta de identificador
    for (const el of [control, raiz]) {
      if (!el || !el.attributes) continue;
      for (const a of [...el.attributes]) {
        if (/(node|asset|photo|image|item)[-_]?(id|_id)?$/i.test(a.name) && a.value && a.value.length > 3) {
          return 'az:id:' + a.value.slice(0, 80);
        }
      }
    }
    // 3) la URL de la miniatura
    if (img && img.getAttribute('src')) {
      const src = img.getAttribute('src').replace(/[?#].*$/, '');
      const trozo = src.split('/').filter(Boolean).slice(-3).join('/');
      if (trozo) return 'az:img:' + trozo.slice(-140);
    }
    // 4) último recurso: texto accesible + posición (para que no colisionen)
    const etq = [ariaLabelDe(control), raiz ? ariaLabelDe(raiz) : '', img ? img.getAttribute('alt') || '' : ''].join(' ').trim();
    return 'az:txt:' + etq.slice(0, 80) + '#' + indice;
  }

  function leerRejillaAmazon(scroller, ctx) {
    const items = [];
    let ultimaFecha = null;
    const nodos = scroller.querySelectorAll(SEL_NODOS);

    for (const n of nodos) {
      const esCtrl = esControl(n);
      if (esCtrl) {
        if (esControlDeGrupo(n)) continue;
        if (!esVisible(n) && !n.isConnected) continue;
        const { raiz, img } = subirABaldosa(n, scroller);
        const etiqueta = [
          ariaLabelDe(n),
          raiz ? ariaLabelDe(raiz) : '',
          img ? img.getAttribute('alt') || '' : '',
        ].filter(Boolean).join(' ').trim();
        const fechaPropia = parsearFechaTexto(etiqueta);
        let clave = claveDeAmazon(raiz, n, img, items.length);
        // Si se repite la clave en esta misma lectura, se desempata con un sufijo
        if (items.some((x) => x.clave === clave)) clave += '#' + items.length;
        items.push({
          control: n,
          raiz,
          img,
          clave,
          etiqueta,
          fechaPropia,
          fechaGrupo: ultimaFecha,
          visible: esVisible(n),
        });
        continue;
      }
      // Candidato a encabezado de fecha (o a cualquier texto con fecha)
      const t = (n.innerText || n.textContent || '').trim();
      if (!t || t.length > 80) continue;
      const f = parsearFechaTexto(t);
      if (f) ultimaFecha = f;
      else if (ctx && ctx.cabecerasRaras && /[a-záéíóúñ]{3}/i.test(t) && t.length < 50) {
        if (ctx.cabecerasRaras.size < 12) ctx.cabecerasRaras.add(t);
      }
    }
    return { items, ultimaFecha };
  }

  // Espera a que la rejilla virtualizada se estabilice antes de leerla.
  async function esperarRejillaEstableAmazon(scroller, ctx, ctl) {
    let firmaAnterior = '';
    let estable = 0;
    const limite = Date.now() + 4000;
    while (Date.now() < limite) {
      comprobarCancelada(ctl);
      await dormir(250);
      const { items } = leerRejillaAmazon(scroller, ctx);
      const firma = items.length + '|' + (items.length ? items[0].clave + '|' + items[items.length - 1].clave : '');
      if (firma === firmaAnterior && items.length) estable++;
      else estable = 0;
      firmaAnterior = firma;
      if (estable >= 2) return items;
    }
    return leerRejillaAmazon(scroller, ctx).items;
  }

  // ============================ decisión ============================
  function decidir(item, rango, filtro, datos) {
    const { ajustes, descargados, accion } = datos;
    const tipo = tipoDeItem(item);
    if (filtro.tipoContenido === 'videos' && tipo !== 'video') return { si: false, motivo: 'tipo', frontera: false };
    if (filtro.tipoContenido === 'fotos' && tipo !== 'foto') return { si: false, motivo: 'tipo', frontera: false };
    if (accion === 'descargar' && ajustes.saltarHechas && item.clave && descargados.has(item.clave)) {
      return { si: false, motivo: 'ya-descargada', frontera: false };
    }
    // Vista ya filtrada por Amazon: todo lo que muestra entra (salvo tipo/registro)
    if (datos.aceptarTodo) return { si: true, frontera: false };
    const opciones = [item.fechaPropia, item.fechaGrupo].filter(Boolean);
    if (!opciones.length) return { si: false, motivo: 'sin-fecha', frontera: false };
    const peso = { dia: 4, semana: 3, mes: 2, anio: 1 };
    opciones.sort((x, y) => peso[y.grano] - peso[x.grano]);
    const f = opciones[0];
    if (f.grano === 'dia' || f.grano === 'semana') return { si: solapa(f, rango), frontera: false };
    if (dentro(f, rango)) return { si: true, frontera: false };
    if (!solapa(f, rango)) return { si: false, frontera: false };
    // Grupo que solo solapa en parte: sin día exacto no se toca (evita borrar de más).
    return { si: true, frontera: true };
  }

  // ====================== selección y botones ======================
  async function pulsarControl(control, raiz, ctl) {
    if (!control || !control.isConnected) return false;
    if (estadoMarcado(control)) return true;
    // Por si el control solo se muestra al pasar el ratón por la baldosa.
    if (raiz) {
      for (const tipo of ['mouseover', 'mouseenter', 'mousemove']) {
        try { raiz.dispatchEvent(new MouseEvent(tipo, { bubbles: true })); } catch (_) {}
      }
    }
    await dormir(60);
    // Solo el propio control (y su <label>, si es un checkbox): no subimos a
    // ancestros porque pulsar la baldosa abriría el visor.
    const intentos = [control];
    if (control.tagName === 'INPUT' && control.closest('label')) intentos.push(control.closest('label'));
    for (const el of intentos) {
      if (!el) continue;
      try { el.click(); } catch (_) {}
      for (let i = 0; i < 9; i++) {
        await dormir(60);
        if (!control.isConnected) return false;
        if (estadoMarcado(control)) return true;
      }
    }
    return false;
  }

  function controlesMarcadosVisibles() {
    const out = [];
    for (const el of document.querySelectorAll('.count-select, input[type="checkbox"], [role="checkbox"]')) {
      if (esControlDeGrupo(el)) continue;
      if (estadoMarcado(el) && esVisible(el)) out.push(el);
    }
    return out;
  }

  function haySeleccion() {
    if (controlesMarcadosVisibles().length > 0) return true;
    const cont = contadorBarra();
    return cont !== null && cont > 0;
  }

  function botonDescargar() {
    const principal = buscarBoton(RE_DESCARGAR, { soloCercaArriba: true });
    if (principal) return principal;
    const enlaces = document.querySelectorAll('a.download, .download-link .download, .download-link a, a[download]');
    for (const el of enlaces) {
      if (esVisible(el)) return { el, t: 'download', top: el.getBoundingClientRect().top };
    }
    return null;
  }

  async function limpiarSeleccion() {
    if (!haySeleccion()) return true;
    try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch (_) {}
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    await dormir(300);
    if (!haySeleccion()) return true;
    const b = buscarBoton(/(deseleccionar|cancelar selecci[oó]n|quitar selecci[oó]n|limpiar selecci[oó]n|clear selection|deselect|cerrar|close)/i, { soloCercaArriba: true });
    if (b) {
      try { b.el.click(); } catch (_) {}
      await dormir(350);
    }
    if (!haySeleccion()) return true;
    for (let ronda = 0; ronda < 2; ronda++) {
      const marcados = controlesMarcadosVisibles();
      if (!marcados.length) break;
      for (const el of marcados) {
        try { el.click(); } catch (_) {}
        await dormir(80);
      }
    }
    await dormir(250);
    return !haySeleccion();
  }

  function buscarDialogo() {
    const selectores = '[role="dialog"], [role="alertdialog"], aside[class*="TrashConfirm" i], aside[class*="confirm" i], [class*="modal" i]';
    for (const el of document.querySelectorAll(selectores)) {
      if (esVisible(el)) return el;
    }
    return null;
  }

  async function mandarAEliminar(ctl, ajustes) {
    const boton = buscarBoton(RE_ELIMINAR, { soloCercaArriba: true });
    if (!boton) throw new Error('no veo el botón de eliminar/papelera en la barra superior');
    boton.el.click();
    await dormir(500);
    let dlg = null;
    for (let i = 0; i < 14 && !dlg; i++) {
      dlg = buscarDialogo();
      if (!dlg) await dormir(150);
    }
    if (dlg) {
      const botones = [...dlg.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')].filter(esVisible);
      const sinCancelar = botones.filter((b) => !/cancel|cerrar|close|no,?\s|volver/i.test(ariaLabelDe(b)));
      const conf = sinCancelar.find((b) => RE_ELIMINAR.test(ariaLabelDe(b)))
        || sinCancelar.find((b) => /(confirmar|aceptar|ok|borrar|eliminar|delete|move)/i.test(ariaLabelDe(b)))
        || sinCancelar.find((b) => /^\s*(s[ií]|yes|aceptar|ok)\s*$/i.test(ariaLabelDe(b)));
      if (!conf) throw new Error('salió un diálogo de confirmación pero no encuentro el botón de confirmar');
      conf.click();
      await dormir(700);
      for (let i = 0; i < 30 && dlg.isConnected && esVisible(dlg); i++) await dormir(150);
      if (dlg.isConnected && esVisible(dlg)) throw new Error('el diálogo de confirmación no se ha cerrado');
    }
    let limpio = false;
    for (let i = 0; i < 60; i++) {
      comprobarCancelada(ctl);
      if (!haySeleccion()) { limpio = true; break; }
      await dormir(200);
    }
    if (!limpio) throw new Error('no se ha podido confirmar el borrado (sigue la selección activa)');
    await pausa(ctl, ajustes.pausaMs);
  }

  // ==================== modo datos (API de Amazon Photos) ====================
  // Usa la misma API que la propia web (/drive/v1/search y la descarga firmada)
  // con la cookie de sesión de la pestaña: lista por fecha sin ver la rejilla y
  // descarga cada original por id con su nombre real.
  const APPID_AMAZON = 'YW16bjEuYXBwbGljYXRpb24uMjllMmU2YjgxZDE3NDhjYWIxZjM4MDQwZGZmMjJkYmY';

  function sesionAmazon() {
    const c = document.cookie.split(';').map((x) => x.trim()).find((x) => x.startsWith('session-id='));
    return c ? decodeURIComponent(c.split('=').slice(1).join('=')) : '';
  }

  function cabecerasApiAmazon() {
    const ses = sesionAmazon();
    if (!ses) throw new Error('no veo la cookie session-id de Amazon');
    return {
      'x-amzn-SessionId': ses,
      'x-amz-clouddrive-appid': APPID_AMAZON,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/json',
    };
  }

  // Filtros DSL de fecha: un filtro por año (o por mes completo / día en rangos exactos)
  function filtrosApi(filtro) {
    const tipo = filtro.tipoContenido === 'videos' ? 'type:(VIDEOS)' : filtro.tipoContenido === 'fotos' ? 'type:(PHOTOS)' : 'type:(PHOTOS OR VIDEOS)';
    const lista = [];
    if (filtro.modoFecha === 'anios') {
      for (let anio = Number(filtro.anioDesde); anio <= Number(filtro.anioHasta); anio++) {
        lista.push(`${tipo} AND timeYear:(${anio})`);
      }
      return lista;
    }
    const [a1, m1, d1] = String(filtro.fechaDesde).split('-').map(Number);
    const [a2, m2, d2] = String(filtro.fechaHasta).split('-').map(Number);
    const desde = new Date(a1, m1 - 1, d1);
    const hasta = new Date(a2, m2 - 1, d2);
    let cursor = new Date(desde.getFullYear(), desde.getMonth(), 1);
    let guardia = 0;
    while (cursor <= hasta && guardia++ < 400) {
      const anio = cursor.getFullYear();
      const mes = cursor.getMonth() + 1;
      const inicioMes = new Date(anio, mes - 1, 1);
      const finMes = new Date(anio, mes, 0);
      if (inicioMes >= desde && finMes <= hasta) {
        lista.push(`${tipo} AND timeYear:(${anio}) AND timeMonth:(${mes})`);
      } else {
        const ini = inicioMes < desde ? desde : inicioMes;
        const fin = finMes > hasta ? hasta : finMes;
        for (let d = new Date(ini); d <= fin; d.setDate(d.getDate() + 1)) {
          lista.push(`${tipo} AND timeYear:(${d.getFullYear()}) AND timeMonth:(${d.getMonth() + 1}) AND timeDay:(${d.getDate()})`);
        }
      }
      cursor = new Date(anio, mes, 1);
    }
    return lista;
  }

  function filtroApiEnc(dsl) {
    return encodeURIComponent(dsl).replace(/%20/g, '+');
  }

  async function apiListar(ctl, dsl) {
    const H = cabecerasApiAmazon();
    const orden = encodeURIComponent("['contentProperties.contentDate DESC']");
    const fe = filtroApiEnc(dsl);
    const nodos = new Map();
    let total = 0;
    let offset = 0;
    for (let vuelta = 0; vuelta < 80; vuelta++) {
      comprobarCancelada(ctl);
      const url = `/drive/v1/search?asset=ALL&limit=200&offset=${offset}&searchContext=customer&resourceVersion=V2&ContentType=JSON&sort=${orden}&filters=${fe}`;
      const r = await fetch(url, { credentials: 'include', headers: H });
      if (!r.ok) throw new Error(`búsqueda API HTTP ${r.status}`);
      const j = await r.json();
      if (vuelta === 0) total = Number(j.count) || 0;
      for (const n of j.data || []) {
        nodos.set(n.id, {
          id: n.id,
          name: n.name,
          ownerId: n.ownerId,
          size: n.contentProperties && n.contentProperties.size,
          contentType: n.contentProperties && n.contentProperties.contentType,
          contentDate: n.contentProperties && n.contentProperties.contentDate,
        });
      }
      offset += 200;
      if (offset >= total || (j.data || []).length < 200) break;
    }
    return { total, nodos: [...nodos.values()] };
  }

  async function apiListarFiltro(ctl, filtro) {
    const lista = filtrosApi(filtro);
    const todos = new Map();
    let totalAmazon = 0;
    for (const dsl of lista) {
      comprobarCancelada(ctl);
      const { total, nodos } = await apiListar(ctl, dsl);
      totalAmazon += total;
      for (const n of nodos) todos.set(n.id, n);
      await log(`API "${dsl.slice(0, 78)}": Amazon dice ${total} · recogidos ${nodos.length}`);
    }
    return { totalAmazon, nodos: [...todos.values()] };
  }

  // Mover a la papelera de Amazon (op:"add") por lotes de 50 nodeIds.
  async function borrarNodosPorApi(ids) {
    const H = cabecerasApiAmazon();
    const out = { ok: true, hechos: 0, fallos: 0, error: '' };
    for (let i = 0; i < ids.length; i += 50) {
      const trozo = ids.slice(i, i + 50);
      try {
        const r = await fetch('/drive/v1/trash?resourceVersion=V2&ContentType=JSON', {
          method: 'PATCH',
          credentials: 'include',
          headers: H,
          body: JSON.stringify({ recurse: 'true', op: 'add', conflictResolution: 'RENAME', value: trozo }),
        });
        if (r.status === 401 || r.status === 403) {
          out.ok = false;
          out.error = 'sesión no autorizada (' + r.status + ')';
          out.fallos += trozo.length;
          break;
        }
        if (!r.ok) {
          out.ok = false;
          out.error = 'HTTP ' + r.status;
          out.fallos += trozo.length;
          break;
        }
        out.hechos += trozo.length;
      } catch (e) {
        out.ok = false;
        out.error = (e && e.message) || String(e);
        out.fallos += trozo.length;
        break;
      }
    }
    return out;
  }

  async function procesarPorDatos(ctl, accion, filtro, ajustes, listaApi) {
    const nodos = listaApi.nodos;
    const esBorrar = accion === 'borrar';
    if (accion === 'escanear') {
      await log(`Resultado (datos): ${nodos.length} elementos en el rango.`);
      await guardarEstado({ total: nodos.length, hechas: 0, fallos: 0, texto: `Encontrados ${nodos.length}` });
      return;
    }
    const estadoReg = await chrome.storage.local.get('descargados');
    const descargados = new Set(Object.keys(estadoReg.descargados || {}));
    const pendientes = esBorrar ? nodos.slice() : nodos.filter((n) => !(ajustes.saltarHechas && descargados.has('azn:' + n.id)));
    const total = pendientes.length;
    const yaTenia = esBorrar ? 0 : nodos.length - pendientes.length;
    await log(esBorrar
      ? `Borrar por datos: ${total} de ${nodos.length} en el rango.`
      : `Descarga por datos: ${total} por bajar${yaTenia ? ` (${yaTenia} ya descargadas)` : ''} de ${nodos.length} en el rango.`);
    if (!pendientes.length) {
      await log(esBorrar ? 'No hay nada que borrar.' : 'No queda nada por descargar.');
      await guardarEstado({ total: 0, hechas: 0, fallos: 0, texto: esBorrar ? 'Nada que borrar' : 'Nada por descargar' });
      return;
    }

    // Pantalla completa de selección: lista por nombre con casillas; desde ella se
    // elige carpeta para copiar/descargar o se manda lo marcado a la papelera.
    try {
      await chrome.storage.session.set({
        descarga_pendiente: {
          sitio: 'amazon',
          accion: esBorrar ? 'borrar' : 'descargar',
          rango: rangoDeFiltro(filtro).etiqueta,
          totalAmazon: listaApi.totalAmazon,
          yaDescargadas: yaTenia,
          nodos: pendientes.map((n) => ({
            id: n.id, name: n.name, ownerId: n.ownerId,
            size: n.size, contentDate: n.contentDate, contentType: n.contentType,
          })),
          cuando: Date.now(),
        },
      });
      const abierta = await new Promise((resolver) => {
        chrome.runtime.sendMessage({ tipo: 'abrir_seleccion' }, (r) => {
          if (chrome.runtime.lastError) resolver({ ok: false, error: chrome.runtime.lastError.message });
          else resolver(r || { ok: false, error: 'sin respuesta' });
        });
      });
      if (abierta && abierta.ok) {
        const suma = pendientes.reduce((a, n) => a + (Number(n.size) || 0), 0);
        await log(esBorrar
          ? `Abierta la pantalla de selección para borrar: ${pendientes.length} archivos. Revisa, desmarca lo que quieras y pulsa «Mover selección a la papelera».`
          : `Abierta la pantalla de selección: ${pendientes.length} archivos (${(suma / 1e9).toFixed(2)} GB). Revisa, desmarca lo que quieras y pulsa «Elegir carpeta y descargar».`);
        await guardarEstado({ total: pendientes.length, hechas: 0, fallos: 0, texto: `En pantalla de selección: ${pendientes.length} archivos` });
        return;
      }
      await log('No se pudo abrir la pantalla de selección (' + ((abierta && abierta.error) || '?') + ')' + (esBorrar ? '; no borro sin revisar.' : '; descargo directamente.'));
      if (esBorrar) return;
    } catch (e) {
      await log('Fallo preparando la pantalla de selección: ' + ((e && e.message) || e) + (esBorrar ? '; no borro sin revisar.' : '; descargo directamente.'));
      if (esBorrar) return;
    }

    const nombreSeguro = (n) => (String(n.name || (n.id + '.bin')).replace(/[\\/:*?"<>|]+/g, '_').replace(/[\u0000-\u001f]/g, '').replace(/[. ]+$/, '').slice(0, 170) || 'archivo');

    let hechas = 0;
    let fallos = 0;
    let siguiente = 0;
    let ultimoGuardado = 0;
    const nuevos = [];
    const guardarRegistro = async () => {
      if (!nuevos.length) return;
      const r = await chrome.storage.local.get('descargados');
      const d = r.descargados || {};
      const ahora = Date.now();
      for (const id of nuevos.splice(0)) d['azn:' + id] = ahora;
      await chrome.storage.local.set({ descargados: d });
    };
    const progreso = async (forzar = false) => {
      if (!forzar && Date.now() - ultimoGuardado < 700) return;
      ultimoGuardado = Date.now();
      await guardarEstado({ total, hechas, fallos });
    };

    const bajarUno = async (n) => {
      const url = `https://download-photos.amazon.es/v2/download/signed/${encodeURIComponent(n.id)}?ownerId=${encodeURIComponent(n.ownerId || '')}`;
      const nombre = nombreSeguro(n);
      for (let intento = 1; intento <= 2; intento++) {
        comprobarCancelada(ctl);
        const resp = await new Promise((resolver) => {
          chrome.runtime.sendMessage({ tipo: 'descargar_url', url, nombre }, (r) => {
            if (chrome.runtime.lastError) resolver({ ok: false, error: chrome.runtime.lastError.message });
            else resolver(r || { ok: false, error: 'sin respuesta' });
          });
        });
        if (!resp.ok) return { ok: false, error: resp.error || 'error al pedir descarga' };
        const fin = await esperarDescarga(ctl, (e) => e.tipo === 'descarga_terminada' && e.id === resp.id, 40 * 60 * 1000);
        if (fin && fin.correcta) return { ok: true };
        if (ctl.cancelado) return { ok: false, cancelado: true, error: 'cancelada' };
        await log(`Reintento (${intento}): ${nombre}`);
      }
      return { ok: false, error: 'descarga sin confirmar' };
    };

    const trabajadores = Math.max(1, Math.min(4, Number(ajustes.simultaneas) || 3));
    const currar = async () => {
      while (true) {
        const i = siguiente++;
        if (i >= pendientes.length) return;
        const n = pendientes[i];
        const r = await bajarUno(n);
        if (r.cancelado) return;
        if (r.ok) {
          hechas++;
          nuevos.push(n.id);
          if (hechas % 25 === 0) {
            await guardarRegistro();
            await log(`Descargadas ${hechas}/${total}…`);
          }
        } else {
          fallos++;
          if (fallos <= 25) await log(`Fallo ${nombreSeguro(n)}: ${r.error}`);
        }
        await progreso();
      }
    };
    await Promise.all(Array.from({ length: trabajadores }, () => currar()));
    await guardarRegistro();
    await progreso(true);
    await log(`Descarga por datos terminada: ${hechas} hechas, ${fallos} fallos${yaTenia ? `, ${yaTenia} ya estaban` : ''}.`);
  }

  // ============================ tarea principal ============================
  async function procesar(ctl, accion, filtro, ajustes, opciones = {}) {
    const rango = rangoDeFiltro(filtro);
    const guardado = await chrome.storage.local.get('descargados');
    const descargados = new Set(Object.keys(guardado.descargados || {}));

    await log(`Tarea ${accion}: ${rango.etiqueta} · ${filtro.tipoContenido}${accion === 'descargar' ? ' · ' + (ajustes.modoDescarga || 'lotes') : ''}`);

    // 0) Camino por datos: API de búsqueda y descarga firmada de Amazon (sin rejilla).
    if (!opciones.enFiltro && (accion === 'escanear' || accion === 'descargar' || accion === 'borrar') && ajustes.usarApiAmazon !== false) {
      try {
        await log('Consultando la API de datos de Amazon (por fecha)…');
        const listaApi = await apiListarFiltro(ctl, filtro);
        await log(`API: Amazon dice ${listaApi.totalAmazon} · elementos distintos: ${listaApi.nodos.length}`);
        if (listaApi.nodos.length > 0 || listaApi.totalAmazon === 0) {
          await procesarPorDatos(ctl, accion, filtro, ajustes, listaApi);
          return;
        }
        await log('La API no devolvió elementos; sigo por la interfaz.');
      } catch (e) {
        if (e && e.cancelada) throw e;
        await log('API de datos no disponible (' + (e && e.message ? e.message : String(e)) + '); sigo por la interfaz.');
      }
    }

    const faseTarea = accion === 'escanear' ? 'escaneando' : accion === 'descargar' ? 'descargando' : 'borrando';
    const pasos = Array.isArray(opciones.pasos) ? opciones.pasos : null;
    let indicePaso = typeof opciones.indice === 'number' ? opciones.indice : 0;
    let altoReferencia = Number(opciones.altoReferencia) || 0;
    let enFiltro = !!opciones.enFiltro;
    let aceptarTodo = false;

    // 1) Abrir la vista de Amazon filtrada por fecha (/photos/all?timeYear=...&lcf=time).
    //    La página se recarga y la tarea se reanuda con opciones.enFiltro = true.
    if (!enFiltro && ajustes.usarFiltroAmazon !== false) {
      const lista = pasosDeFiltro(filtro);
      if (lista.length) {
        const sc0 = buscarScroller();
        altoReferencia = sc0 ? sc0.scrollHeight : 0;
        const miTab = await tabId();
        await log(`Abriendo el filtro de fechas de Amazon: paso 1/${lista.length} (${lista[0].etiqueta}) · ${JSON.stringify(lista[0].ruta || lista[0].params)}`);
        await chrome.storage.session.set({
          [CLAVE_PENDIENTE]: { accion, filtro, ajustes, pasos: lista, indice: 0, tabId: miTab, creada: Date.now(), altoReferencia },
        });
        await guardarEstado({ enMarcha: true, fase: faseTarea, texto: `abriendo filtro ${lista[0].etiqueta}...` });
        location.assign(urlDeFiltro(lista[0]));
        await new Promise(() => {});
      }
    }

    // 2) Si venimos de esa navegación, comprobar que el filtro se ha aplicado
    if (enFiltro && pasos && pasos.length) {
      const paso = pasos[indicePaso];
      const paramsEnUrl = new URLSearchParams(location.search);
      const conserva = !!paso && (paso.ruta
        ? location.pathname === paso.ruta
        : Object.entries(paso.params).every(([k, v]) => String(paramsEnUrl.get(k)) === String(v)));
      await log(`Reanudada en vista filtrada de Amazon: paso ${indicePaso + 1}/${pasos.length} (${paso ? paso.etiqueta : '?'}) · ${location.pathname}${location.search}`);
      if (!conserva) {
        await log('Amazon no mantiene el filtro en la URL: no puedo confirmar que la vista esté filtrada; no actúo en este paso.');
      } else {
        // Esperar a que carguen las miniaturas (no vale el logo de la cabecera)
        for (let i = 0; i < 60; i++) {
          comprobarCancelada(ctl);
          await dormir(250);
          if (document.querySelector('a.node-link, .thumbnail-selection-link, [role="checkbox"]')) break;
        }
        const sc1 = buscarScroller();
        const altoAhora = sc1 ? sc1.scrollHeight : 0;
        const proporcion = altoReferencia > 0 ? altoAhora / altoReferencia : 0;
        const esRutaNativa = /^\/photos\/search\//.test(location.pathname);
        const pareceFiltrada = esRutaNativa || altoReferencia === 0 || proporcion <= 0.7;
        await log(`Vista filtrada: ${Math.round(altoAhora)} px cargados (sin filtro: ${Math.round(altoReferencia)} px, ${Math.round(proporcion * 100)}%) → ${pareceFiltrada ? 'la doy por filtrada' : 'NO parece filtrada'}`);
        if (pareceFiltrada) aceptarTodo = true;
        else await log('Amazon parece haber ignorado el filtro de fechas (la lista ocupa casi lo mismo): no actúo para no salirme del rango. Puedes desmarcar el filtro de Amazon en Ajustes.');
      }
    }
    const saltarPaso = enFiltro && pasos && pasos.length && !aceptarTodo;

    const scroller = buscarScroller();
    if (!scroller) throw new Error('no encuentro la lista desplazable de Amazon Photos (¿estás en Fotos → Todo?)');

    // Si había elementos marcados a mano, no los mezclamos con nuestro lote.
    if (!saltarPaso && !(await limpiarSeleccion())) {
      throw new Error('no pude limpiar la selección que había en la página; desmarca a mano y vuelve a intentarlo');
    }

    await irAlInicio(scroller, ctl);
    await log(`Lista: ${Math.round(scroller.clientHeight)} px visibles, ${Math.round(scroller.scrollHeight)} px cargados`);

    const ctx = { cabecerasRaras: new Set(), avisadoFrontera: false, aplazados: new Set() };
    const decididos = new Set();
    const contadasSinFecha = new Set();
    const tam = accion === 'descargar'
      ? (ajustes.modoDescarga === 'individual' ? 1 : Math.max(1, Math.min(1000, Number(ajustes.tamanoLote) || 400)))
      : 300;
    let total = 0;
    let hechas = 0;
    let fallos = 0;
    let lote = [];
    let vueltasSinMovimiento = 0;
    let enviandoLote = false;
    let ultimoEstado = 0;
    const cuenta = { yaDescargadas: 0, porTipo: 0, sinFecha: 0, frontera: 0 };
    const estadoSiToca = async (forzar = false) => {
      if (forzar || Date.now() - ultimoEstado > 800) {
        ultimoEstado = Date.now();
        await guardarEstado({ total, hechas, fallos });
      }
    };

    const enviarLote = async () => {
      if (!lote.length) return;
      enviandoLote = true;
      try {
      comprobarCancelada(ctl);
      const cont = contadorBarra();
      if (cont !== null && cont !== lote.length) {
        throw new Error(`selección inesperada (la barra dice ${cont} y el lote tiene ${lote.length}); se detiene por seguridad`);
      }
      if (accion === 'descargar') {
        const boton = botonDescargar();
        if (!boton) throw new Error('no veo el botón Descargar tras seleccionar');
        vaciarDescargas();
        const t0 = Date.now();
        boton.el.click();
        const ev = await esperarDescarga(ctl, (e) => e.tipo === 'descarga_iniciada' && (e.cuando || 0) >= t0, lote.length > 1 ? 15 * 60 * 1000 : 3 * 60 * 1000);
        comprobarCancelada(ctl);
        if (!ev) throw new Error('Amazon Photos no ha iniciado la descarga a tiempo');
        await log(`Descarga iniciada (${lote.length} elemento${lote.length > 1 ? 's' : ''}): ${nombreCorto(ev.nombre || ev.url || 'archivo')}`);
        const evFin = await esperarDescarga(ctl, (e) => e.tipo === 'descarga_terminada' && e.id === ev.id, 3 * 60 * 60 * 1000);
        comprobarCancelada(ctl);
        if (evFin && evFin.correcta) {
          hechas += lote.length;
          const reg = await chrome.storage.local.get('descargados');
          const d = reg.descargados || {};
          const ahora = Date.now();
          for (const it of lote) if (it.clave) d[it.clave] = ahora;
          await chrome.storage.local.set({ descargados: d });
          await log(`Descarga terminada: ${nombreCorto(evFin.nombre || ev.nombre || '')}`);
        } else {
          fallos += lote.length;
          await log(`Descarga interrumpida o sin confirmar (${nombreCorto(ev.nombre || '')}): no se apunta como hecha.`);
        }
      } else if (accion === 'borrar') {
        await mandarAEliminar(ctl, ajustes);
        hechas += lote.length;
        await log(`Lote de ${lote.length} enviado a la papelera`);
      }
      lote = [];
      await guardarEstado({ total, hechas, fallos });
      const limpia = await limpiarSeleccion();
      if (!limpia) throw new Error('no se pudo limpiar la selección; paro para no mezclar lotes');
      await pausa(ctl, ajustes.pausaMs);
      } finally {
        enviandoLote = false;
      }
    };

    try {
    for (let vuelta = 0; vuelta < 8000 && !saltarPaso; vuelta++) {
      comprobarCancelada(ctl);
      ctx.aplazados.clear();

      let items = await esperarRejillaEstableAmazon(scroller, ctx, ctl);
      if (!items.length) {
        let intentos = 0;
        while (!items.length && intentos < 3) {
          comprobarCancelada(ctl);
          await dormir(700);
          items = await esperarRejillaEstableAmazon(scroller, ctx, ctl);
          intentos++;
        }
        if (!items.length) {
          await log('La rejilla está vacía; hago diagnóstico automático de la página.');
          await diagnostico();
          throw new Error('la rejilla está vacía: espera a que carguen las fotos y vuelve a intentarlo');
        }
      }
      const visibles = () => items.filter((it) => it.visible);

      const vs0 = visibles();
      const conFecha = vs0.filter((it) => it.fechaPropia || it.fechaGrupo);
      if (!aceptarTodo && vs0.length && conFecha.length === vs0.length &&
          conFecha.every((it) => (it.fechaPropia || it.fechaGrupo).desdeMs > rango.hastaMs)) {
        const avRapido = await avanzarUnaPantalla(scroller, ctl, 1);
        if (avRapido.alFinal && avRapido.noSeMueve) {
          await log('Fin de la cronología.');
          break;
        }
        if (avRapido.noSeMueve) {
          vueltasSinMovimiento++;
          if (vueltasSinMovimiento >= 3) { await log('La lista no se mueve; fin.'); break; }
        } else vueltasSinMovimiento = 0;
        continue;
      }

      for (;;) {
        comprobarCancelada(ctl);
        const pendiente = visibles().find((it) => !decididos.has(it.clave) && !ctx.aplazados.has(it.clave));
        if (!pendiente) break;
        const it = pendiente;

        // Sin fecha visible: se aplaza para poder reconsiderarlo si la cabecera
        // aparece en otra lectura (no se marca como decidido). En la vista
        // filtrada de Amazon no hacen falta fechas.
        if (!aceptarTodo && !(it.fechaPropia || it.fechaGrupo)) {
          if (!contadasSinFecha.has(it.clave)) {
            contadasSinFecha.add(it.clave);
            cuenta.sinFecha++;
          }
          ctx.aplazados.add(it.clave);
          continue;
        }
        decididos.add(it.clave);

        const d = decidir(it, rango, filtro, { ajustes, descargados, accion, aceptarTodo });
        if (d.frontera) {
          cuenta.frontera++;
          // Amazon no tiene visor con día fiable desde aquí: se omite la frontera.
          if (!ctx.avisadoFrontera) {
            ctx.avisadoFrontera = true;
            await log('Hay grupos frontera que no puedo precisar al día: se omiten para no actuar fuera de rango. Usa el filtro por años, o un rango que coincida con meses completos.');
          }
          continue;
        }
        if (!d.si) {
          if (d.motivo === 'ya-descargada') cuenta.yaDescargadas++;
          else if (d.motivo === 'tipo') cuenta.porTipo++;
          continue;
        }
        if (accion === 'escanear') {
          total++;
          continue;
        }

        const actual = items.find((x) => x.clave === it.clave && x.control && x.visible) || it;
        if (!actual.control || !actual.control.isConnected) {
          fallos++;
          await log(`Ya no está en pantalla: ${it.clave.slice(0, 50)}`);
          continue;
        }
        const marcada = await pulsarControl(actual.control, actual.raiz, ctl);
        if (!marcada) {
          fallos++;
          await log(`No se pudo marcar: ${(it.etiqueta || it.clave).slice(0, 60)}`);
          continue;
        }
        total++;
        lote.push(it);
        if (total % 25 === 0) await log(`Marcados ${total} elementos…`);
        await estadoSiToca();
        if (lote.length >= tam) await enviarLote();
      }
      await guardarEstado({ total, hechas, fallos });

      const vs = visibles();
      const todasAntiguas = !aceptarTodo && vs.length > 0 && vs.every((it) => {
        const f = it.fechaPropia || it.fechaGrupo;
        return f && f.hastaMs < rango.desdeMs;
      });
      if (todasAntiguas) break;

      const av = await avanzarUnaPantalla(scroller, ctl);
      if (av.alFinal && av.noSeMueve) {
        await dormir(1200);
        const otra = leerRejillaAmazon(scroller, ctx);
        const clavesAntes = new Set(items.map((x) => x.clave));
        const hayNuevas = otra.items.some((x) => !clavesAntes.has(x.clave));
        if (!hayNuevas && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
          scroller.scrollBy(0, 600);
          await dormir(800);
          if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
            await log('Fin de la cronología.');
            break;
          }
        }
      } else if (av.noSeMueve) {
        vueltasSinMovimiento++;
        if (vueltasSinMovimiento >= 3) { await log('La lista no se mueve; fin.'); break; }
      } else vueltasSinMovimiento = 0;
    }
    } catch (e) {
      // Si el usuario pulsa Parar con elementos ya marcados, no se pierden:
      // se descargan o se mandan a la papelera antes de terminar.
      if (e && e.cancelada && !enviandoLote && accion !== 'escanear' && lote.length) {
        await log(`Parada solicitada: ${accion === 'descargar' ? 'descargo' : 'mando a la papelera'} los ${lote.length} elementos ya marcados antes de terminar…`);
        ctl.cancelado = false;
        try {
          await enviarLote();
        } catch (e2) {
          await log('No se pudo completar el lote pendiente: ' + (e2 && e2.message ? e2.message : String(e2)));
        } finally {
          ctl.cancelado = true;
        }
      }
      throw e;
    }

    if (!saltarPaso && accion !== 'escanear' && lote.length) await enviarLote();

    if (saltarPaso) {
      await log('Paso omitido sin tocar nada (no se pudo confirmar el filtro de fechas).');
    } else if (accion === 'escanear') {
      await log(`Resultado: ${total} elementos en el rango.`);
    } else {
      await log(`${accion === 'descargar' ? 'Descargados' : 'Enviados a la papelera'}: ${hechas}. Fallos: ${fallos}.`);
    }
    if (cuenta.yaDescargadas) await log(`Saltadas por estar ya descargadas: ${cuenta.yaDescargadas}`);
    if (cuenta.porTipo) await log(`Descartadas por tipo: ${cuenta.porTipo}`);
    if (cuenta.sinFecha && !aceptarTodo) await log(`Sin fecha reconocible (descartadas): ${cuenta.sinFecha}`);
    if (cuenta.frontera) await log(`En grupos frontera: ${cuenta.frontera}`);
    if (ctx.cabecerasRaras.size) await log(`Textos con letras no reconocidos como fecha: ${[...ctx.cabecerasRaras].slice(0, 6).join(' | ')}`);

    // ¿Quedan pasos del filtro (varios años / meses / días)? Abrir el siguiente.
    if (pasos && indicePaso + 1 < pasos.length) {
      const siguiente = pasos[indicePaso + 1];
      const miTab = await tabId();
      await chrome.storage.session.set({
        [CLAVE_PENDIENTE]: { accion, filtro, ajustes, pasos, indice: indicePaso + 1, tabId: miTab, creada: Date.now(), altoReferencia },
      });
      await log(`Siguiente paso (${indicePaso + 2}/${pasos.length}): abriendo filtro ${siguiente.etiqueta} · ${JSON.stringify(siguiente.ruta || siguiente.params)}`);
      await guardarEstado({ enMarcha: true, fase: faseTarea, texto: `abriendo filtro ${siguiente.etiqueta}...` });
      location.assign(urlDeFiltro(siguiente));
      await new Promise(() => {});
    }

    if (enFiltro && new URLSearchParams(location.search).has('timeYear')) {
      await log('Sigues en la vista filtrada de Amazon; pulsa «Todo» o «Fotos» para volver a verlas todas.');
    }

    await guardarEstado({
      total,
      hechas,
      fallos,
      texto: accion === 'escanear' ? `Encontrados ${total}` : `${hechas} hechas, ${fallos} fallos`,
    });
  }

  // ============================ diagnóstico ============================
  async function diagnostico() {
    const recortar = (s, n = 70) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
    await log('--- Diagnóstico (Amazon Photos) ---');
    const sc = buscarScroller();
    await log(`URL: ${location.pathname}${location.search} · lista: ${sc ? sc.tagName.toLowerCase() + ` (${Math.round(sc.clientHeight)} px visibles / ${Math.round(sc.scrollHeight)} px cargados)` : 'NO encontrada'}`);

    const cuenta = (sel) => document.querySelectorAll(sel).length;
    await log(`Cuentas: img=${cuenta('img')}, .mosaic-item=${cuenta('.mosaic-item')}, .count-select=${cuenta('.count-select')}, .count-select:not(.active)=${cuenta('.count-select:not(.active)')}, .thumbnail-selection-link=${cuenta('.thumbnail-selection-link')}, a.node-link=${cuenta('a.node-link')}, input[type=checkbox]=${cuenta('input[type=checkbox]')}, [role=checkbox]=${cuenta('[role="checkbox"]')}, a.download=${cuenta('a.download')}, .download-link=${cuenta('.download-link')}`);

    // Muestra de una miniatura: ancestros de la primera imagen grande
    const imagenes = [...document.querySelectorAll('img')].filter((i) => {
      const r = i.getBoundingClientRect();
      return r.width >= 40 && r.height >= 40 && i.isConnected;
    });
    if (imagenes.length) {
      let raiz = imagenes[0];
      const cadena = [];
      let cursor = imagenes[0];
      for (let i = 0; i < 7 && cursor; i++) {
        cadena.push(cursor.tagName.toLowerCase() + (cursor.className ? '.' + recortar(String(cursor.className).split(/\s+/).slice(0, 2).join('.'), 40) : ''));
        cursor = cursor.parentElement;
      }
      await log(`Ancestros de la 1ª imagen: ${cadena.join(' < ')}`);
      for (let i = 0; i < 5 && raiz.parentElement; i++) raiz = raiz.parentElement;
      await log(`Muestra HTML de miniatura (recortado): ${recortar(raiz.outerHTML, 500)}`);
    } else {
      await log('No veo imágenes grandes cargadas (¿está la rejilla visible?)');
    }

    const ctrl = [...document.querySelectorAll('.count-select, input[type="checkbox"], [role="checkbox"], button[aria-label*="select" i], button[aria-label*="selecc" i]')].filter((c) => !esControlDeGrupo(c));
    if (ctrl[0]) await log(`Control de selección: <${ctrl[0].tagName.toLowerCase()} class="${recortar(ctrl[0].className, 60)}" aria-label="${recortar(ariaLabelDe(ctrl[0]), 60)}" aria-checked="${ctrl[0].getAttribute('aria-checked')}" checked="${ctrl[0].checked}">`);
    else await log('No encuentro controles de selección en la rejilla.');

    const cabeceras = [...document.querySelectorAll('h1, h2, h3, h4, [role="heading"]')]
      .map((h) => (h.innerText || '').trim()).filter((t) => t && t.length < 60).slice(0, 16);
    await log(`Cabeceras: ${cabeceras.join(' | ') || 'ninguna'}`);

    const conFechaClase = [...document.querySelectorAll('[class*="date" i]')]
      .filter(esVisible).map((e) => recortar(e.innerText, 40)).filter(Boolean).slice(0, 8);
    await log(`Textos con clase *date*: ${conFechaClase.join(' | ') || 'ninguno'}`);

    const botones = [...document.querySelectorAll('button, [role="button"], a[role="button"]')]
      .filter(esVisible).map((b) => recortar(ariaLabelDe(b), 50)).filter(Boolean).slice(0, 22);
    await log(`Botones visibles: ${botones.join(' | ') || 'ninguno'}`);

    await log('Sugerencia: marca una foto a mano (para ver la barra de selección) y pulsa Diagnóstico otra vez; luego pulsa el número/menú de una foto para ver sus opciones.');

    // --- Sonda de datos: reproducir la búsqueda real de la página y buscar su autenticación ---
    let urlReal = '';
    try {
      const urls = performance.getEntriesByType('resource').map((e) => String(e.name || ''));
      urlReal = urls.find((u) => /\/drive\/v1\/search\?/.test(u) && /asset=ALL/.test(u)) || '';
    } catch (e) {
      await log('No pude leer performance.getEntriesByType: ' + (e && e.message));
    }
    await log(`URL real de búsqueda de la página: ${recortar(urlReal, 420) || 'no encontrada'}`);

    try {
      const nombres = document.cookie.split(';').map((c) => c.trim().split('=')[0]).filter(Boolean);
      await log(`Cookies visibles (${nombres.length}): ${nombres.slice(0, 30).join(', ') || 'ninguna'}`);
    } catch (_) {}

    const tokens = [];
    for (const [nom, almac] of [['localStorage', () => localStorage], ['sessionStorage', () => sessionStorage]]) {
      try {
        const a = almac();
        const claves = Object.keys(a).slice(0, 60);
        await log(`${nom} claves (${claves.length}): ${claves.slice(0, 30).join(', ') || 'ninguna'}`);
        for (const k of claves.filter((c) => /token|auth|bearer|cdrs|session|jwt/i.test(c)).slice(0, 6)) {
          const v = a.getItem(k) || '';
          await log(`${nom}[${k}]: ${v.length} caracteres`);
          if (v.length > 20 && v.length < 4000) tokens.push({ de: `${nom}[${k}]`, valor: v });
        }
      } catch (e) {
        await log(`${nom}: error ${e && e.message}`);
      }
    }

    if (urlReal) {
      const pruebas = [['tal cual', {}], ['con x-requested-with', { 'X-Requested-With': 'XMLHttpRequest' }]];
      for (const t of tokens) pruebas.push([`Bearer de ${t.de}`, { Authorization: 'Bearer ' + t.valor.replace(/^"|"$/g, '') }]);
      for (const [nombre, cabeceras] of pruebas) {
        try {
          const r = await fetch(urlReal, { credentials: 'include', headers: { Accept: 'application/json', ...cabeceras } });
          const texto = (await r.text()).replace(/\s+/g, ' ');
          await log(`Replay (${nombre}): HTTP ${r.status} · ${texto.slice(0, 600)}`);
        } catch (e) {
          await log(`Replay (${nombre}): error ${e && e.message}`);
        }
      }
    }

    // Captura del mundo de la página (content/amazon-mundo.js)
    let capturada = null;
    try {
      const bruto = document.documentElement.getAttribute('data-gp-req');
      if (bruto) capturada = JSON.parse(bruto);
      const urlsCap = document.documentElement.getAttribute('data-gp-urls');
      if (urlsCap) {
        const lista = JSON.parse(urlsCap);
        await log(`URLs capturadas del mundo de la página (${lista.length}): ${lista.slice(-8).join(' || ')}`);
      } else {
        await log('Sin capturas del mundo de la página (data-gp-urls vacío). ¿Recargaste la pestaña con la v0.4.4?');
      }
    } catch (e) {
      await log('Error leyendo la captura: ' + (e && e.message));
    }
    if (capturada && capturada.url) {
      const nombresCab = Object.keys(capturada.cabeceras || {});
      await log(`Petición de búsqueda capturada: ${recortar(capturada.url, 320)} · cabeceras: ${nombresCab.join(', ') || 'ninguna'}`);
      try {
        const r2 = await fetch(capturada.url, { credentials: 'include', headers: capturada.cabeceras || {} });
        const texto2 = (await r2.text()).replace(/\s+/g, ' ');
        await log(`Replay con cabeceras capturadas: HTTP ${r2.status} · ${texto2.slice(0, 900)}`);
      } catch (e) {
        await log('Replay con cabeceras capturadas: error ' + (e && e.message));
      }
    }

    await log('--- Fin diagnóstico ---');
    return { ok: true };
  }

  // ============================ mensajería ============================
  async function iniciarTarea(accion, filtro, ajustes) {
    if (tareaActiva) return { ok: false, error: 'ya hay una tarea en marcha' };
    if (!filtro || !filtro.modoFecha) return { ok: false, error: 'filtro no válido' };
    try { await chrome.storage.session.remove(CLAVE_PENDIENTE); } catch (_) {}
    const ctl = { cancelado: false };
    tareaActiva = ctl;
    ejecutarTarea(ctl, accion, filtro, ajustes || {});
    return { ok: true };
  }

  async function ejecutarTarea(ctl, accion, filtro, ajustes, opciones = {}) {
    const fase = accion === 'escanear' ? 'escaneando' : accion === 'descargar' ? 'descargando' : 'borrando';
    const miTab = await tabId();
    Object.assign(estado, {
      enMarcha: true,
      fase,
      tabId: miTab,
      total: 0,
      hechas: 0,
      fallos: 0,
      texto: '',
      log: [...(estado.log || []), `${hora()} ——— ${accion.toUpperCase()} ——— ${JSON.stringify({ filtro, ajustes, url: location.href })}`].slice(-200),
    });
    await guardarEstado({});
    try {
      await procesar(ctl, accion, filtro, ajustes, opciones);
    } catch (e) {
      if (e && e.cancelada) await log('Tarea detenida por el usuario.');
      else {
        await log('✖ ' + (e && e.message ? e.message : String(e)));
        await guardarEstado({ fallos: (estado.fallos || 0) + 1 });
      }
      try { await limpiarSeleccion(); } catch (_) {}
    } finally {
      tareaActiva = null;
      await guardarEstado({ enMarcha: false, fase: '', texto: estado.texto || 'Tarea terminada' });
    }
  }

  // Al cargar la página: si venimos de navegar al filtro de fechas de Amazon,
  // reanudamos la tarea (solo en la pestaña dueña).
  (async () => {
    await listo;
    const miTab = await tabId();
    let pendiente = null;
    try {
      pendiente = (await chrome.storage.session.get(CLAVE_PENDIENTE))[CLAVE_PENDIENTE] || null;
    } catch (_) {}
    if (!pendiente) return;
    if (pendiente.tabId != null && miTab != null && pendiente.tabId !== miTab) return;
    const fresca = Date.now() - (pendiente.creada || 0) < 4 * 60 * 1000;
    const enVistaPhotos = /^\/photos\//.test(location.pathname);
    if (fresca && enVistaPhotos) {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      if (tareaActiva) return;
      const ctl = { cancelado: false };
      tareaActiva = ctl;
      ejecutarTarea(ctl, pendiente.accion, pendiente.filtro, pendiente.ajustes || {}, {
        enFiltro: true,
        pasos: pendiente.pasos || [],
        indice: pendiente.indice || 0,
        altoReferencia: pendiente.altoReferencia || 0,
      });
    } else if (fresca) {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      await log('No se abrió la vista de filtro de Amazon; la tarea se cancela. Vuelve a lanzarla desde el popup.');
      await guardarEstado({ enMarcha: false, fase: '', texto: 'Cancelada: no se abrió el filtro de Amazon' });
    } else {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      await guardarEstado({ enMarcha: false, fase: '', texto: 'Tarea caducada (pasó demasiado tiempo)' });
    }
  })();

  chrome.runtime.onMessage.addListener((msg, _emisor, responder) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.tipo === 'ping') {
      tabId().then((id) => responder({ ok: true, sitio: 'amazon', version: chrome.runtime.getManifest().version, ocupada: !!tareaActiva, tabId: id }));
      return true;
    }
    if (msg.tipo === 'descarga_iniciada' || msg.tipo === 'descarga_terminada') {
      avisarDescarga(msg);
      if (msg.tipo === 'descarga_terminada' && estado.fase === 'descargando') {
        log(`Descarga ${msg.correcta ? 'terminada' : 'interrumpida'}: ${nombreCorto(msg.nombre || '')}`).catch(() => {});
      }
      return;
    }
    if (msg.tipo === 'parar') {
      if (tareaActiva) {
        tareaActiva.cancelado = true;
        responder({ ok: true });
        return;
      }
      // Puede que estemos justo navegando al filtro de fechas (tarea pendiente).
      chrome.storage.session.get(CLAVE_PENDIENTE).then(async (datos) => {
        if (datos && datos[CLAVE_PENDIENTE]) {
          await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
          await guardarEstado({ enMarcha: false, fase: '', texto: 'Detenida antes de reanudar' });
        }
        responder({ ok: true });
      }).catch(() => responder({ ok: true }));
      return true;
    }
    if (msg.tipo === 'diagnostico') {
      diagnostico().then((r) => responder(r)).catch((e) => responder({ ok: false, error: String(e) }));
      return true;
    }
    if (msg.tipo === 'borrar_nodos') {
      borrarNodosPorApi(Array.isArray(msg.ids) ? msg.ids : [])
        .then((r) => responder(r))
        .catch((e) => responder({ ok: false, error: String(e) }));
      return true;
    }
    if (msg.tipo === 'escanear' || msg.tipo === 'descargar' || msg.tipo === 'borrar') {
      iniciarTarea(msg.tipo, msg.filtro, msg.ajustes).then((r) => responder(r));
      return true;
    }
  });
})();
