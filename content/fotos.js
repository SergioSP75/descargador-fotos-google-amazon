// content/fotos.js — adaptador para photos.google.com. Recorre la cronología,
// lee la fecha de los encabezados, marca casillas [role="checkbox"], pulsa los
// botones de la barra superior (Descargar / Mover a la papelera) y confirma el
// diálogo si sale. Las utilidades comunes están en content/comun.js (window.GPComun).
(() => {
  if (window.__gpGoogleCargado) return;
  window.__gpGoogleCargado = true;

  const C = window.GPComun;
  const {
    estado, guardarEstado, log, dormir, hora, comprobarCancelada, pausa, nombreCorto,
    avisarDescarga, vaciarDescargas, esperarDescarga,
    parsearFechaTexto, rangoDeFiltro, solapa, dentro,
    esVisible, ariaLabelDe, buscarScroller, irAlInicio, avanzarUnaPantalla, buscarBoton,
    tabId, listo, contadorBarra,
  } = C;

  let tareaActiva = null;

  const RE_CABECERA_GRUPO = /(seleccionar (todas|todos|todo)|select all|todas las fotos|todos los (elementos|vídeos|videos|archivos)|all photos|all items|elementos de )/i;
  const RE_DESCARGAR = /\b(descargar|download)\b/i;
  const RE_PAPELERA = /(mover a la papelera|papelera|move to trash|trash|eliminar|delete)/i;

  function esCasillaGrupo(cb) {
    return RE_CABECERA_GRUPO.test(ariaLabelDe(cb));
  }

  function idDeElemento(raiz, cb) {
    const texto = [ariaLabelDe(cb), raiz ? ariaLabelDe(raiz) : '', raiz ? [...raiz.attributes].map((a) => a.value).join(' ') : ''].join(' ');
    const m = texto.match(/AF1Qip[A-Za-z0-9_-]+/);
    return m ? m[0] : '';
  }

  // ========================== lectura de la rejilla ==========================
  // No se hereda la fecha de una lectura a otra: si la cabecera de un grupo no
  // está en el DOM, esos ítems se quedan sin fecha y se descartan (nunca se
  // borran de más por arrastrar un mes vecino).
  function leerRejilla(scroller, ctx) {
    const items = [];
    let ultimaFecha = null;
    const nodos = scroller.querySelectorAll('h1, h2, h3, h4, [role="heading"], [role="checkbox"][aria-checked]');

    for (const n of nodos) {
      if (n.getAttribute('role') === 'checkbox') {
        if (esCasillaGrupo(n)) continue;
        let raiz = n;
        let enlace = null;
        for (let i = 0; i < 10 && raiz && raiz !== scroller && raiz !== document.body; i++) {
          const a = raiz.querySelector('a[href*="/photo/"]');
          if (a && raiz.querySelectorAll('[role="checkbox"][aria-checked]').length === 1) {
            enlace = a;
            break;
          }
          raiz = raiz.parentElement;
        }
        let clave = '';
        if (enlace) {
          const href = enlace.getAttribute('href') || '';
          const mm = href.match(/\/photo\/([^/?#]+)/);
          clave = mm ? mm[1] : href;
        }
        if (!clave) clave = idDeElemento(raiz, n);
        if (!clave) {
          const img = raiz ? raiz.querySelector('img[src]') : null;
          clave = 'x:' + (img ? img.getAttribute('src') : ariaLabelDe(n) + '#' + items.length).slice(-100);
        }
        const etiqueta = [ariaLabelDe(n), raiz ? ariaLabelDe(raiz) : ''].filter(Boolean).join(' ').trim();
        const fechaPropia = parsearFechaTexto(etiqueta);
        items.push({
          cb: n,
          raiz,
          enlace,
          clave,
          etiqueta,
          fechaPropia,
          fechaGrupo: ultimaFecha,
          visible: esVisible(n),
        });
      } else {
        const t = (n.textContent || '').trim();
        if (!t || t.length > 80) continue;
        const f = parsearFechaTexto(t);
        if (f) ultimaFecha = f;
        else if (ctx && ctx.cabecerasRaras && /[a-záéíóú]{3}/i.test(t) && t.length < 40) {
          if (ctx.cabecerasRaras.size < 10) ctx.cabecerasRaras.add(t);
        }
      }
    }
    return { items, ultimaFecha };
  }

  // ============================ decisión ============================
  function tipoDeItem(item) {
    const e = C.normalizar(item.etiqueta || '');
    if (/(video|reproducir|play)/.test(e)) return 'video';
    if (/(foto|photo|imagen|image)/.test(e)) return 'foto';
    if (/\b\d{1,2}:\d{2}\b/.test(e)) return 'video'; // duración del vídeo en la etiqueta
    return 'desconocido';
  }

  // Devuelve { si, motivo, frontera }. Si no hay fecha fiable NO se incluye:
  // con "Mover a papelera" un falso positivo sería irreversible en la práctica.
  function decidir(item, rango, filtro, datos) {
    const { ajustes, descargados, accion } = datos;

    // tipo de contenido (solo se incluye lo que se reconoce como el tipo pedido)
    const tipo = tipoDeItem(item);
    if (filtro.tipoContenido === 'videos' && tipo !== 'video') return { si: false, motivo: 'tipo', frontera: false };
    if (filtro.tipoContenido === 'fotos' && tipo !== 'foto') return { si: false, motivo: 'tipo', frontera: false };

    // ya descargada antes
    if (accion === 'descargar' && ajustes.saltarHechas && item.clave && descargados.has(item.clave)) {
      return { si: false, motivo: 'ya-descargada', frontera: false };
    }

    // fecha
    const opciones = [item.fechaPropia, item.fechaGrupo].filter(Boolean);
    if (!opciones.length) {
      // En modo búsqueda por fecha se confía en el filtro de Google
      if (datos.aceptarSinFecha) return { si: true, motivo: 'sin-fecha-aceptada', frontera: false };
      return { si: false, motivo: 'sin-fecha', frontera: false };
    }
    const peso = { dia: 4, semana: 3, mes: 2, anio: 1 };
    opciones.sort((x, y) => peso[y.grano] - peso[x.grano]);
    const f = opciones[0];
    if (f.grano === 'dia' || f.grano === 'semana') return { si: solapa(f, rango), frontera: false };
    if (dentro(f, rango)) return { si: true, frontera: false };
    if (!solapa(f, rango)) return { si: false, frontera: false };
    // Grupo que solo solapa en parte: hace falta saber el día exacto (visor).
    // Si no se consigue, se descarta (ver procesar()).
    return { si: true, frontera: true };
  }

  // Espera a que la rejilla virtualizada se estabilice (dos lecturas seguidas iguales)
  // antes de decidir sobre sus elementos.
  async function esperarRejillaEstable(scroller, ctx, ctl) {
    let firmaAnterior = '';
    let estable = 0;
    const limite = Date.now() + 4000;
    while (Date.now() < limite) {
      comprobarCancelada(ctl);
      await dormir(250);
      const { items } = leerRejilla(scroller, ctx);
      const firma = items.length + '|' + (items.length ? items[0].clave + '|' + items[items.length - 1].clave : '');
      if (firma === firmaAnterior && items.length) estable++;
      else estable = 0;
      firmaAnterior = firma;
      if (estable >= 2) return items;
    }
    return leerRejilla(scroller, ctx).items;
  }

  // ====================== búsqueda de Google Photos ======================
  // Acotamos la vista navegando a /search/<consulta>: por año ("2020") o por
  // rango ("#date_range:AAAAMMDD-AAAAMMDD", recomendado por la guía de 2025).
  // La navegación recarga la página, así que la tarea se guarda en
  // storage.session (tarea_pendiente) y el nuevo content script la reanuda.
  const CLAVE_PENDIENTE = 'tarea_pendiente';

  function consultaDeBusqueda(filtro) {
    const sinGuiones = (f) => String(f || '').replace(/-/g, '');
    if (filtro.modoFecha === 'fechas') {
      return `#date_range:${sinGuiones(filtro.fechaDesde)}-${sinGuiones(filtro.fechaHasta)}`;
    }
    if (Number(filtro.anioDesde) === Number(filtro.anioHasta)) return String(filtro.anioDesde);
    return `#date_range:${filtro.anioDesde}0101-${filtro.anioHasta}1231`;
  }

  function urlDeBusqueda(consulta) {
    return `${location.origin}/search/${encodeURIComponent(consulta)}`;
  }

  async function volverACronologia() {
    const enlaces = [...document.querySelectorAll('a[href="/"], a[href^="/?"], a[role="link"], [role="link"]')];
    const enlace = enlaces.find((a) => esVisible(a) && /^(fotos|photos|google photos|inicio|home|library)$/i.test((a.innerText || '').trim()));
    if (enlace) {
      try { enlace.click(); } catch (_) {}
      for (let i = 0; i < 20; i++) {
        await dormir(200);
        if (!/^\/search(\/|$)/.test(location.pathname)) return true;
      }
    }
    // Si no hay enlace "Fotos", volvemos atrás en el historial
    if (/^\/search(\/|$)/.test(location.pathname)) {
      try { history.back(); } catch (_) {}
      for (let i = 0; i < 30; i++) {
        await dormir(250);
        if (!/^\/search(\/|$)/.test(location.pathname)) return true;
      }
    }
    return !/^\/search(\/|$)/.test(location.pathname);
  }

  // ====================== botones y selección ======================
  async function pulsarCasilla(cb, ctl) {
    if (!cb || !cb.isConnected) return false;
    if (cb.getAttribute('aria-checked') === 'true') return true;
    try { cb.click(); } catch (_) {}
    for (let i = 0; i < 6; i++) {
      await dormir(120);
      if (!cb.isConnected) return false;
      if (cb.getAttribute('aria-checked') === 'true') return true;
    }
    // No probamos a pulsar el ancestro: podría abrir el visor en vez de marcar.
    return false;
  }

  function cuantasMarcadasVisibles() {
    let n = 0;
    for (const cb of document.querySelectorAll('[role="checkbox"][aria-checked="true"]')) {
      if (!esCasillaGrupo(cb) && esVisible(cb)) n++;
    }
    return n;
  }

  function haySeleccion() {
    if (cuantasMarcadasVisibles() > 0) return true;
    if (contadorBarra() !== null && contadorBarra() > 0) return true;
    return !!(buscarBoton(RE_PAPELERA, { soloCercaArriba: true }) || buscarBoton(RE_DESCARGAR, { soloCercaArriba: true }));
  }

  async function limpiarSeleccion() {
    if (!haySeleccion()) return true;
    try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch (_) {}
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    await dormir(300);
    if (!haySeleccion()) return true;
    const b = buscarBoton(/(deseleccionar|quitar selecci[oó]n|clear selection|deselect|cancelar selecci|salir de la selecci|cerrar|close)/i, { soloCercaArriba: true });
    if (b) {
      try { b.el.click(); } catch (_) {}
      await dormir(350);
    }
    if (!haySeleccion()) return true;
    for (const cb of [...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')]) {
      if (!esCasillaGrupo(cb) && esVisible(cb)) {
        try { cb.click(); } catch (_) {}
        await dormir(70);
      }
    }
    await dormir(250);
    return !haySeleccion();
  }

  async function mandarAPapelera(ctl, ajustes) {
    const boton = buscarBoton(RE_PAPELERA, { soloCercaArriba: true });
    if (!boton) throw new Error('no veo el botón de papelera en la barra superior');
    boton.el.click();
    await dormir(450);
    let dlg = null;
    for (let i = 0; i < 12 && !dlg; i++) {
      const candidato = document.querySelector('[role="dialog"], [role="alertdialog"]');
      if (candidato && esVisible(candidato)) dlg = candidato;
      else await dormir(150);
    }
    if (dlg) {
      const botones = [...dlg.querySelectorAll('button, [role="button"]')].filter(esVisible);
      const sinCancelar = botones.filter((b) => !/cancel|cerrar|close/i.test(ariaLabelDe(b)));
      const conf = sinCancelar.find((b) => RE_PAPELERA.test(ariaLabelDe(b)))
        || sinCancelar.find((b) => /(mover|aceptar|confirmar|ok|delete|eliminar|trash)/i.test(ariaLabelDe(b)));
      if (!conf) throw new Error('salió un diálogo de confirmación pero no encuentro el botón de confirmar');
      conf.click();
      await dormir(600);
      for (let i = 0; i < 25 && dlg.isConnected && esVisible(dlg); i++) await dormir(150);
      if (dlg.isConnected && esVisible(dlg)) throw new Error('el diálogo de confirmación no se ha cerrado');
    }
    // Verificar que la selección ha desaparecido (los elementos se han movido a la papelera)
    let limpio = false;
    for (let i = 0; i < 50; i++) {
      comprobarCancelada(ctl);
      if (!haySeleccion()) { limpio = true; break; }
      await dormir(200);
    }
    if (!limpio) throw new Error('no se ha podido confirmar el borrado (sigue la selección activa)');
    await pausa(ctl, ajustes.pausaMs);
  }

  // ============================ visor de foto ============================
  async function salirARejilla(ctl) {
    for (let i = 0; i < 30 && /\/photo\//.test(location.pathname); i++) {
      history.back();
      await dormir(200);
    }
    await dormir(300);
  }

  function extraerFechaVisor() {
    for (const el of document.querySelectorAll('[role="heading"], h1, h2, h3')) {
      if (el.children.length > 3) continue;
      const t = (el.innerText || '').trim();
      if (!t || t.length > 90) continue;
      const f = parsearFechaTexto(t);
      if (f && f.grano === 'dia') return f;
    }
    const texto = (document.body.innerText || '').slice(0, 4000);
    const m = C.normalizar(texto);
    const re = /\d{1,2}\s*(?:de\s+)?[a-z]+\.?\s*(?:de\s+)?\d{4}/;
    const encontrado = m.match(re);
    if (encontrado) {
      const f = parsearFechaTexto(encontrado[0]);
      if (f && f.grano === 'dia') return f;
    }
    return null;
  }

  async function fechaPorVisor(item, ctl) {
    if (!item.enlace) return null;
    const scroller = buscarScroller();
    const posicion = scroller ? scroller.scrollTop : 0;
    try { item.enlace.click(); } catch (_) { return null; }
    let abierto = false;
    for (let i = 0; i < 50; i++) {
      comprobarCancelada(ctl);
      await dormir(150);
      if (/\/photo\//.test(location.pathname)) { abierto = true; break; }
    }
    if (!abierto) {
      await salirARejilla(ctl);
      return null;
    }
    await dormir(800);
    const fecha = extraerFechaVisor();
    history.back();
    for (let i = 0; i < 50; i++) {
      comprobarCancelada(ctl);
      await dormir(150);
      if (!/\/photo\//.test(location.pathname)) break;
    }
    await dormir(600);
    const sc2 = buscarScroller();
    if (sc2 && Math.abs(sc2.scrollTop - posicion) > Math.max(300, sc2.clientHeight * 0.6)) {
      sc2.scrollTop = posicion;
      await dormir(500);
    }
    return fecha;
  }

  // ============================ tarea principal ============================
  async function procesar(ctl, accion, filtro, ajustes, opciones = {}) {
    const rango = rangoDeFiltro(filtro);
    const guardado = await chrome.storage.local.get('descargados');
    const descargados = new Set(Object.keys(guardado.descargados || {}));

    await log(`Tarea ${accion}: ${rango.etiqueta} · ${filtro.tipoContenido}${accion === 'descargar' ? ' · ' + (ajustes.modoDescarga || 'lotes') : ''}`);

    // 1) Acotar con la búsqueda de Google Photos navegando a /search/<consulta>.
    //    La página se recarga y la tarea se reanuda con opciones.enBusqueda = true.
    let enBusqueda = !!opciones.enBusqueda;
    if (!enBusqueda && ajustes.usarBusqueda !== false) {
      const consulta = consultaDeBusqueda(filtro);
      const fase = accion === 'escanear' ? 'escaneando' : accion === 'descargar' ? 'descargando' : 'borrando';
      await log(`Abriendo la búsqueda de Google Photos: ${consulta}`);
      const miTab = await tabId();
      await chrome.storage.session.set({
        [CLAVE_PENDIENTE]: { accion, filtro, ajustes, consulta, tabId: miTab, creada: Date.now() },
      });
      await guardarEstado({ enMarcha: true, fase, texto: 'abriendo la búsqueda...' });
      location.assign(urlDeBusqueda(consulta));
      // La página va a descargarse: dejamos la promesa colgada para que no se
      // ejecute el finally de la tarea y el estado siga "en marcha".
      await new Promise(() => {});
    }
    if (enBusqueda) {
      await log('Reanudada desde la búsqueda de Google Photos.');
      for (let i = 0; i < 60; i++) {
        comprobarCancelada(ctl);
        await dormir(250);
        if (document.querySelector('[role="checkbox"][aria-checked], a[href*="/photo/"]')) break;
      }
    }

    const scroller = buscarScroller();
    if (!scroller) throw new Error('no encuentro la lista desplazable de Google Photos (¿estás en la vista de Fotos?)');

    // Si había fotos marcadas a mano, no las mezclamos con nuestro lote.
    if (!(await limpiarSeleccion())) {
      throw new Error('no pude limpiar la selección que había en la página; desmarca a mano y vuelve a intentarlo');
    }

    await irAlInicio(scroller, ctl);
    await log(`Lista: ${Math.round(scroller.clientHeight)} px visibles, ${Math.round(scroller.scrollHeight)} px cargados`);

    const ctx = {
      cabecerasRaras: new Set(),
      confianzaDecidida: false,
      confiarBusqueda: false,
      aplazados: new Set(),
      avisadoFrontera: false,
    };
    const decididos = new Set();
    const contadasSinFecha = new Set();
    const tam = accion === 'descargar'
      ? (ajustes.modoDescarga === 'individual' ? 1 : Math.max(1, Math.min(500, Number(ajustes.tamanoLote) || 400)))
      : 300;
    let total = 0;
    let hechas = 0;
    let fallos = 0;
    let lote = [];
    let vueltasSinMovimiento = 0;
    let enviandoLote = false;
    let ultimoEstado = 0;
    const cuenta = { yaDescargadas: 0, porTipo: 0, sinFecha: 0, sinFechaAceptada: 0, frontera: 0 };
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
        const boton = buscarBoton(RE_DESCARGAR, { soloCercaArriba: true });
        if (!boton) throw new Error('no veo el botón Descargar en la barra superior');
        // Vaciamos los eventos viejos para no emparejar la descarga del lote anterior.
        vaciarDescargas();
        const t0 = Date.now();
        boton.el.click();
        const ev = await esperarDescarga(
          ctl,
          (e) => e.tipo === 'descarga_iniciada' && (e.cuando || 0) >= t0,
          lote.length > 1 ? 15 * 60 * 1000 : 3 * 60 * 1000
        );
        comprobarCancelada(ctl);
        if (!ev) throw new Error('Google Photos no ha iniciado la descarga a tiempo');
        await log(`Descarga iniciada (${lote.length} elemento${lote.length > 1 ? 's' : ''}): ${nombreCorto(ev.nombre || ev.url || 'archivo')}`);
        // Solo se apunta como descargado cuando Chrome confirma que ha terminado.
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
        await mandarAPapelera(ctl, ajustes);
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
    for (let vuelta = 0; vuelta < 8000; vuelta++) {
      comprobarCancelada(ctl);
      if (/\/photo\//.test(location.pathname)) {
        await salirARejilla(ctl);
        await dormir(500);
      }

      ctx.aplazados.clear();

      let items = await esperarRejillaEstable(scroller, ctx, ctl);
      if (!items.length) {
        let intentos = 0;
        while (!items.length && intentos < 3) {
          comprobarCancelada(ctl);
          await dormir(700);
          items = await esperarRejillaEstable(scroller, ctx, ctl);
          intentos++;
        }
        if (!items.length) {
          await log('No encuentro casillas en esta vista; hago diagnóstico automático de la página.');
          await diagnostico();
          if (enBusqueda) {
            await log('La búsqueda no devuelve elementos. Si crees que debería haber fotos, desactiva «Usar la búsqueda de Google Photos» en Ajustes y reintenta.');
            break;
          }
          throw new Error('la rejilla está vacía: espera a que carguen las fotos y vuelve a intentarlo');
        }
      }
      const visibles = () => items.filter((it) => it.visible);

      // Pantalla entera más reciente que el rango: bajar sin procesar
      const vs0 = visibles();
      const conFecha = vs0.filter((it) => it.fechaPropia || it.fechaGrupo);
      if (vs0.length && conFecha.length === vs0.length &&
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

      // Procesar visibles de esta pantalla
      for (;;) {
        comprobarCancelada(ctl);
        const pendiente = visibles().find((it) => !decididos.has(it.clave) && !ctx.aplazados.has(it.clave));
        if (!pendiente) break;
        const it = pendiente;

        const fItem = it.fechaPropia || it.fechaGrupo;
        // En modo búsqueda la confianza se decide con el primer elemento con
        // fecha: si solapa el rango, se confía en el filtro de Google; si no,
        // se aplica el filtro normal de fechas.
        if (enBusqueda && !ctx.confianzaDecidida) {
          if (!fItem) { ctx.aplazados.add(it.clave); continue; }
          ctx.confianzaDecidida = true;
          if (solapa(fItem, rango)) {
            ctx.confiarBusqueda = true;
            ctx.aplazados.clear();
          } else {
            ctx.confiarBusqueda = false;
            await log('La búsqueda parece no filtrar por fecha: aplico el filtro normal (solo elementos con fecha dentro del rango).');
          }
        }
        if (enBusqueda && ctx.confiarBusqueda && fItem && !solapa(fItem, rango)) {
          ctx.confiarBusqueda = false;
          await log('Veo elementos con fecha fuera del rango en la búsqueda: dejo de aceptar elementos sin fecha.');
        }
        if (!fItem && !(enBusqueda && ctx.confiarBusqueda)) {
          // Sin fecha visible: se aplaza (no se marca como decidido) para poder
          // reconsiderarlo si la cabecera aparece en otra lectura.
          if (!contadasSinFecha.has(it.clave)) {
            contadasSinFecha.add(it.clave);
            cuenta.sinFecha++;
          }
          ctx.aplazados.add(it.clave);
          continue;
        }
        decididos.add(it.clave);

        const d = decidir(it, rango, filtro, { ajustes, descargados, accion, aceptarSinFecha: enBusqueda && ctx.confiarBusqueda });
        if (!d.si && !d.frontera) {
          if (d.motivo === 'ya-descargada') cuenta.yaDescargadas++;
          else if (d.motivo === 'tipo') cuenta.porTipo++;
          else if (d.motivo === 'sin-fecha') cuenta.sinFecha++;
          continue;
        }
        if (d.motivo === 'sin-fecha-aceptada') cuenta.sinFechaAceptada++;

        let incluir = d.si;
        if (d.frontera) {
          cuenta.frontera++;
          if (enBusqueda && ctx.confiarBusqueda) {
            incluir = true;
          } else {
            let fExacta = null;
            if (ajustes.precisarFrontera && it.enlace) fExacta = await fechaPorVisor(it, ctl);
            if (fExacta) {
              incluir = solapa(fExacta, rango);
              await log(`Día exacto: ${new Date(fExacta.desdeMs).toLocaleDateString()} → ${incluir ? 'incluida' : 'descartada'}`);
              items = leerRejilla(scroller, ctx).items;
            } else {
              // Sin día exacto no se incluye: con borrado sería peligroso y con
              // descarga traería fotos de fuera del rango.
              incluir = false;
              if (!ctx.avisadoFrontera) {
                ctx.avisadoFrontera = true;
                await log('Hay meses frontera que no puedo precisar al día: se omiten para no actuar fuera de rango. Deja activado "Comprobar el día exacto en los meses frontera".');
              }
            }
          }
        }
        if (!incluir) continue;

        if (accion === 'escanear') {
          total++;
          continue;
        }

        const actual = items.find((x) => x.clave === it.clave && x.cb && x.visible) || it;
        if (!actual.cb || !actual.cb.isConnected) {
          fallos++;
          await log(`Ya no está en pantalla: ${it.clave.slice(0, 40)}`);
          continue;
        }
        const marcada = await pulsarCasilla(actual.cb, ctl);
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

      // ¿Hemos pasado ya el inicio del rango?
      const vs = visibles();
      const todasAntiguas = vs.length > 0 && vs.every((it) => {
        const f = it.fechaPropia || it.fechaGrupo;
        return f && f.hastaMs < rango.desdeMs;
      });
      if (todasAntiguas) break;

      const av = await avanzarUnaPantalla(scroller, ctl);
      if (av.alFinal && av.noSeMueve) {
        await dormir(1200);
        const otra = leerRejilla(scroller, ctx);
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

    if (accion !== 'escanear' && lote.length) await enviarLote();

    if (accion === 'escanear') {
      await log(`Resultado: ${total} elementos en el rango.`);
    } else {
      await log(`${accion === 'descargar' ? 'Descargados' : 'Enviados a la papelera'}: ${hechas}. Fallos: ${fallos}.`);
    }
    if (cuenta.yaDescargadas) await log(`Saltadas por estar ya descargadas: ${cuenta.yaDescargadas}`);
    if (cuenta.porTipo) await log(`Descartadas por tipo: ${cuenta.porTipo}`);
    if (cuenta.sinFecha) await log(`Sin fecha reconocible (descartadas): ${cuenta.sinFecha}`);
    if (cuenta.sinFechaAceptada) await log(`Sin fecha en pantalla, aceptadas por la búsqueda: ${cuenta.sinFechaAceptada}`);
    if (cuenta.frontera) await log(`En meses frontera: ${cuenta.frontera}`);
    if (ctx.cabecerasRaras.size) await log(`Cabeceras no reconocidas: ${[...ctx.cabecerasRaras].slice(0, 5).join(' | ')}`);

    if (enBusqueda) {
      const vuelto = await volverACronologia();
      if (!vuelto) await log('Estás en la vista de búsqueda; pulsa «Fotos» arriba para volver.');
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
    const recortar = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
    await log('--- Diagnóstico (Google Photos) ---');
    await log(`URL: ${recortar(location.href, 160)}`);
    const sc = buscarScroller();
    await log(`Lista: ${sc ? sc.tagName.toLowerCase() + '.' + recortar(String(sc.className || ''), 40) + ` (${Math.round(sc.clientHeight)} px visibles / ${Math.round(sc.scrollHeight)} px cargados)` : 'NO encontrada'}`);
    const casillas = [...document.querySelectorAll('[role="checkbox"]')];
    const conAria = casillas.filter((c) => c.hasAttribute('aria-checked'));
    await log(`role=checkbox: ${casillas.length} (con aria-checked: ${conAria.length}, marcadas: ${casillas.filter((c) => c.getAttribute('aria-checked') === 'true').length}, grupo: ${casillas.filter(esCasillaGrupo).length})`);
    const enlaces = document.querySelectorAll('a[href*="/photo/"]');
    await log(`Enlaces /photo/: ${enlaces.length}${enlaces[0] ? ' · ejemplo ' + recortar(enlaces[0].getAttribute('href'), 80) : ''}`);
    if (casillas[0]) await log(`Casilla 0 aria-label: ${recortar(ariaLabelDe(casillas[0]), 120) || '(vacío)'}`);

    const cabeceras = [...document.querySelectorAll('h1, h2, h3, h4, [role="heading"]')]
      .map((h) => (h.innerText || '').trim())
      .filter((t) => t && t.length < 60)
      .slice(0, 14);
    await log(`Cabeceras: ${cabeceras.join(' | ') || 'ninguna'}`);

    // Miniaturas: imágenes grandes visibles y su HTML alrededor
    const imagenes = [...document.querySelectorAll('img')].filter((i) => {
      const r = i.getBoundingClientRect();
      return r.width >= 40 && r.height >= 40;
    });
    await log(`Imágenes >=40px: ${imagenes.length}${imagenes[0] ? ' · alt="' + recortar(imagenes[0].getAttribute('alt'), 60) + '"' : ''}`);
    if (imagenes[0]) {
      const cadena = [];
      let cursor = imagenes[0];
      for (let i = 0; i < 7 && cursor; i++) {
        cadena.push(cursor.tagName.toLowerCase() + (cursor.className && typeof cursor.className === 'string' ? '.' + recortar(cursor.className.split(/\s+/).slice(0, 2).join('.'), 40) : ''));
        cursor = cursor.parentElement;
      }
      await log(`Ancestros de la 1ª imagen: ${cadena.join(' < ')}`);
      let raiz = imagenes[0];
      for (let i = 0; i < 4 && raiz.parentElement; i++) raiz = raiz.parentElement;
      await log(`Muestra HTML alrededor de la 1ª imagen: ${recortar(raiz.outerHTML, 450)}`);
    }
    const enlacesVisibles = [...document.querySelectorAll('a[href]')]
      .filter(esVisible)
      .map((a) => recortar(a.getAttribute('href'), 50))
      .filter((h) => h && !/^javascript:/i.test(h))
      .slice(0, 12);
    await log(`Enlaces visibles (href): ${enlacesVisibles.join(' | ') || 'ninguno'}`);

    const botones = [...document.querySelectorAll('button, [role="button"]')]
      .filter(esVisible)
      .map((b) => recortar(ariaLabelDe(b), 50))
      .filter(Boolean)
      .slice(0, 18);
    await log(`Botones visibles: ${botones.join(' | ') || 'ninguno'}`);

    const textoVisible = recortar(document.body.innerText, 350);
    await log(`Texto visible (inicio): ${textoVisible || '(vacío)'}`);
    if (!casillas.length) await log('Sugerencia: marca una foto a mano y vuelve a pulsar Diagnóstico para ver la barra de selección.');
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
      // Si algo falla a mitad de un lote, no dejamos la selección colgada.
      try { await limpiarSeleccion(); } catch (_) {}
      // Y si estábamos en la vista de búsqueda, intentamos volver a la cronología.
      if (/^\/search(\/|$)/.test(location.pathname)) {
        try { await volverACronologia(); } catch (_) {}
      }
    } finally {
      tareaActiva = null;
      await guardarEstado({ enMarcha: false, fase: '', texto: estado.texto || 'Tarea terminada' });
    }
  }

  // Al cargar la página: si venimos de navegar a la búsqueda con una tarea
  // pendiente (de esta misma pestaña), la reanudamos.
  (async () => {
    await listo;
    const miTab = await tabId();
    let pendiente = null;
    try {
      const datos = await chrome.storage.session.get(CLAVE_PENDIENTE);
      pendiente = datos[CLAVE_PENDIENTE] || null;
    } catch (_) {}
    if (!pendiente) return;
    // Solo la pestaña dueña de la tarea la toca (otras pestañas la ignoran).
    if (pendiente.tabId != null && miTab != null && pendiente.tabId !== miTab) return;
    const fresca = Date.now() - (pendiente.creada || 0) < 3 * 60 * 1000;
    const enPaginaBusqueda = /^\/search(\/|$)/.test(location.pathname);
    if (fresca && enPaginaBusqueda) {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      if (tareaActiva) return;
      const ctl = { cancelado: false };
      tareaActiva = ctl;
      ejecutarTarea(ctl, pendiente.accion, pendiente.filtro, pendiente.ajustes || {}, { enBusqueda: true });
    } else if (fresca) {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      if (tareaActiva) return;
      // La navegación a /search no nos dejó en la vista de búsqueda: si estamos
      // en la biblioteca normal, seguimos recorriendo la cronología sin búsqueda.
      if (/^\/($|u\/\d+\/?$)/.test(location.pathname)) {
        const ctl = { cancelado: false };
        tareaActiva = ctl;
        const ajustesSinBusqueda = { ...(pendiente.ajustes || {}), usarBusqueda: false };
        log('La búsqueda no se abrió (la web no nos llevó a /search); sigo recorriendo la cronología normal.').catch(() => {});
        ejecutarTarea(ctl, pendiente.accion, pendiente.filtro, ajustesSinBusqueda, { enBusqueda: false });
      } else {
        await log('No se pudo abrir la vista de búsqueda; la tarea se cancela. Vuelve a lanzarla desde el popup.');
        await guardarEstado({ enMarcha: false, fase: '', texto: 'Cancelada: no se abrió la búsqueda' });
      }
    } else {
      await chrome.storage.session.remove(CLAVE_PENDIENTE).catch(() => {});
      await guardarEstado({ enMarcha: false, fase: '', texto: 'Tarea caducada (pasó demasiado tiempo)' });
    }
  })();

  chrome.runtime.onMessage.addListener((msg, _emisor, responder) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.tipo === 'ping') {
      tabId().then((id) => responder({ ok: true, sitio: 'google', version: chrome.runtime.getManifest().version, ocupada: !!tareaActiva, tabId: id }));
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
      // Puede que estemos justo navegando a la búsqueda (tarea pendiente).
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
    if (msg.tipo === 'escanear' || msg.tipo === 'descargar' || msg.tipo === 'borrar') {
      iniciarTarea(msg.tipo, msg.filtro, msg.ajustes).then((r) => responder(r));
      return true;
    }
  });
})();
