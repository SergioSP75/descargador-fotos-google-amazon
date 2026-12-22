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
    tabId, contadorBarra,
  } = C;

  let tareaActiva = null;

  const RE_GRUPO = /(select all|seleccionar (todas|todos|todo)|todas las (fotos|imágenes|imagenes)|all (photos|items)|seleccionar todo)/i;
  const RE_DESCARGAR = /\b(descargar|download)\b/i;
  const RE_ELIMINAR = /\b(eliminar|borrar|delete|papelera|trash|move to trash)\b/i;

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
    '[class*="date" i]', '[class*="header" i]', '[class*="title" i]',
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
    await dormir(120);
    // Solo el propio control (y su <label>, si es un checkbox): no subimos a
    // ancestros porque pulsar la baldosa abriría el visor.
    const intentos = [control];
    if (control.tagName === 'INPUT' && control.closest('label')) intentos.push(control.closest('label'));
    for (const el of intentos) {
      if (!el) continue;
      try { el.click(); } catch (_) {}
      for (let i = 0; i < 6; i++) {
        await dormir(120);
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

  // ============================ tarea principal ============================
  async function procesar(ctl, accion, filtro, ajustes) {
    const rango = rangoDeFiltro(filtro);
    const guardado = await chrome.storage.local.get('descargados');
    const descargados = new Set(Object.keys(guardado.descargados || {}));
    const scroller = buscarScroller();
    if (!scroller) throw new Error('no encuentro la lista desplazable de Amazon Photos (¿estás en Fotos → Todo?)');

    await log(`Tarea ${accion}: ${rango.etiqueta} · ${filtro.tipoContenido}${accion === 'descargar' ? ' · ' + (ajustes.modoDescarga || 'lotes') : ''}`);

    // Si había elementos marcados a mano, no los mezclamos con nuestro lote.
    if (!(await limpiarSeleccion())) {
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
    const cuenta = { yaDescargadas: 0, porTipo: 0, sinFecha: 0, frontera: 0 };

    const enviarLote = async () => {
      if (!lote.length) return;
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
    };

    for (let vuelta = 0; vuelta < 8000; vuelta++) {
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

      for (;;) {
        comprobarCancelada(ctl);
        const pendiente = visibles().find((it) => !decididos.has(it.clave) && !ctx.aplazados.has(it.clave));
        if (!pendiente) break;
        const it = pendiente;

        // Sin fecha visible: se aplaza para poder reconsiderarlo si la cabecera
        // aparece en otra lectura (no se marca como decidido).
        if (!(it.fechaPropia || it.fechaGrupo)) {
          if (!contadasSinFecha.has(it.clave)) {
            contadasSinFecha.add(it.clave);
            cuenta.sinFecha++;
          }
          ctx.aplazados.add(it.clave);
          continue;
        }
        decididos.add(it.clave);

        const d = decidir(it, rango, filtro, { ajustes, descargados, accion });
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
        await guardarEstado({ total, hechas, fallos });
        if (lote.length >= tam) await enviarLote();
      }
      await guardarEstado({ total, hechas, fallos });

      const vs = visibles();
      const todasAntiguas = vs.length > 0 && vs.every((it) => {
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

    if (accion !== 'escanear' && lote.length) await enviarLote();

    if (accion === 'escanear') {
      await log(`Resultado: ${total} elementos en el rango.`);
    } else {
      await log(`${accion === 'descargar' ? 'Descargados' : 'Enviados a la papelera'}: ${hechas}. Fallos: ${fallos}.`);
    }
    if (cuenta.yaDescargadas) await log(`Saltadas por estar ya descargadas: ${cuenta.yaDescargadas}`);
    if (cuenta.porTipo) await log(`Descartadas por tipo: ${cuenta.porTipo}`);
    if (cuenta.sinFecha) await log(`Sin fecha reconocible (descartadas): ${cuenta.sinFecha}`);
    if (cuenta.frontera) await log(`En grupos frontera: ${cuenta.frontera}`);
    if (ctx.cabecerasRaras.size) await log(`Textos con letras no reconocidos como fecha: ${[...ctx.cabecerasRaras].slice(0, 6).join(' | ')}`);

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
    await log('--- Fin diagnóstico ---');
    return { ok: true };
  }

  // ============================ mensajería ============================
  async function iniciarTarea(accion, filtro, ajustes) {
    if (tareaActiva) return { ok: false, error: 'ya hay una tarea en marcha' };
    if (!filtro || !filtro.modoFecha) return { ok: false, error: 'filtro no válido' };
    const ctl = { cancelado: false };
    tareaActiva = ctl;
    ejecutarTarea(ctl, accion, filtro, ajustes || {});
    return { ok: true };
  }

  async function ejecutarTarea(ctl, accion, filtro, ajustes) {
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
      await procesar(ctl, accion, filtro, ajustes);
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
      if (tareaActiva) tareaActiva.cancelado = true;
      responder({ ok: true });
      return;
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
