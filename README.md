# Descargador Google Photos y Amazon Photos

Extensión de Chrome (Manifest V3) para **descargar** y **mandar a la papelera** fotos y vídeos
de **Google Photos** y de **Amazon Photos**, filtrando por **años** o por un **rango exacto de
fechas**.

> Uso personal. No es una app oficial de Google ni de Amazon: automatiza la interfaz web que
> tienes abierta con tu propia sesión. Los selectores pueden cambiar si las webs se renuevan
> (para eso está el botón **Diagnóstico** del popup).

## Qué hace

- **Filtro por años** (desde–hasta) o **rango exacto de fechas**.
- Filtro por tipo: todo, solo fotos o solo vídeos.
- **Pantalla de selección (Amazon, modo datos)**: al pulsar Descargar (o Mover a papelera) se abre una
  pestaña de la extensión a pantalla completa con **todos los archivos por nombre, fecha y tamaño**,
  casillas para desmarcar, filtro por nombre (vale también para **buscar vídeos**: usa el tipo
  «Solo vídeos» en el popup), «Marcar filtrados / Marcar todos / Nada», y los botones:
  - **«Elegir carpeta y descargar»** (pregunta dónde guardar con `showDirectoryPicker` y escribe ahí
    directamente, 4 a la vez, salta los que ya están con el mismo tamaño y recuerda la carpeta).
  - **«Mover selección a la papelera»** (doble pulsación de confirmación; `PATCH /drive/v1/trash`
    por lotes de 50; Amazon guarda la papelera 90 días y se puede restaurar desde la web).
  - **«Copiar nombres»** (copia al portapapeles los nombres marcados).
- **Escanear**: cuenta lo que hay en el rango sin tocar nada.
- **Descargar**: por lotes en ZIP (hasta 500 por lote, límite observado de Google Photos) o
  foto a foto. Los archivos van a la carpeta de Descargas de Chrome.
- **Mover a papelera** (Google Photos) / **Eliminar** (Amazon Photos, va a su papelera de 90
  días): sin diálogo en el popup, pero se confirma automáticamente el diálogo de la web y se
  verifica que la selección desaparece antes de seguir.
- **No repetir lo ya descargado**: registro local de lo descargado (`chrome.storage.local`).
- **Parar** en cualquier momento (también durante la navegación a la búsqueda).
- **Diagnóstico**: vuelca al registro contadores, etiquetas y botones visibles para ajustar
  selectores si la web cambia.
- Progreso y registro en vivo en el popup (se conserva al cerrarlo y reabrirlo).

### Cómo acota cada sitio

- **Google Photos**: navega a `/search/#date_range:AAAAMMDD-AAAAMMDD` (o `/search/2020` para un
  solo año), reanudando la tarea tras la recarga. Antes de fiarse del filtro de la búsqueda,
  comprueba que los primeros elementos con fecha caen dentro del rango; si no, aplica el filtro
  normal recorriendo la cronología.
- **Amazon Photos**: usa primero el **modo datos** (la misma API que la web): lista la biblioteca con
  `/drive/v1/search` filtrando por fecha (`timeYear`, `timeMonth`, `timeDay`), obtiene id, nombre y
  fecha de cada elemento, y descarga cada original por nombre con el enlace firmado
  (`download-photos.amazon.es/v2/download/signed/<id>`) mediante `chrome.downloads`. No necesita
  recorrer la rejilla. Si la API no responde (sesión no reconocida, cambios), cae al modo interfaz:
  abre la vista filtrada por fecha de Amazon
  (`/photos/search/all/AAAA`; para rangos exactos añade `timeMonth`/`timeDay`, y va
  año a año o mes/día a mes/día con reanudación tras la recarga). Antes de actuar comprueba que
  Amazon ha mantenido los parámetros en la URL y que la lista cargada es bastante más pequeña
  que sin filtro (si no, omite el paso y lo avisa en el registro). Después recorre la vista y
  detecta las miniaturas por sus controles de selección (`.count-select`, checkboxes,
  `role="checkbox"`). El filtro se puede desactivar en Ajustes.

## Instalación (desempaquetada)

1. Abre `chrome://extensions`.
2. Activa **Modo de desarrollador**.
3. **Cargar descomprimida** y elige esta carpeta.
4. Abre (o recarga) una pestaña de `https://photos.google.com/` o `https://www.amazon.es/photos/all`.
5. Pulsa el icono de la extensión.

Si la extensión se instala con la pestaña ya abierta, hay que recargarla (F5); el popup lo
indica.

## Uso recomendado

1. Elige modo **Por años** o **Rango exacto** y el tipo.
2. Pulsa **Escanear** para ver cuántos elementos entran en el rango.
3. Pulsa **Descargar** y espera (la barra muestra encontrados/hechas/fallos).
4. Para borrar, deja la comprobación de día exacto activada (Google) y pulsa **Mover a
   papelera**. En Google Photos va a la papelera (recuperable ~60 días); en Amazon Photos a su
   papelera (90 días).

Ajustes:

- **Forma de descarga**: lotes ZIP o foto a foto.
- **Elementos por lote ZIP**: Google Photos admite de forma observada ~500 por ZIP (no es
  un límite publicado oficialmente; sigue siendo ~500 en 2026), así que en Google se recorta a
  500. En Amazon Photos se admite hasta 1.000 (ayuda heredada de Amazon: 1.000 archivos o 5 GB).
- **Pausa entre acciones** (ms).
- **Comprobar el día exacto en los meses frontera** (Google): si un grupo de mes solo solapa en
  parte con el rango, se abre la foto para leer el día; si no se puede, se omite (nunca se
  incluye de más).
- **Usar la búsqueda de Google Photos para acotar** (Google): recomendado.
- **No repetir las ya descargadas**.

## Avisos y limitaciones

- Nada de esto usa la API oficial de Google Photos (desde 2025 solo accede a lo creado por una
  app y no permite borrar) ni la de Amazon; se automatiza la web con tu sesión.
- Un elemento sin fecha fiable **no se incluye** (salvo que la búsqueda de Google haya
  demostrado filtrar y lo acepte).
- Si la web cambia el DOM, usa **Diagnóstico** y se actualizan los selectores.
- No hace comprobaciones de concurrencia agresivas: respeta las pausas y los límites de la web.
- La extensión no envía datos a ningún servidor; todo ocurre en tu navegador.

## Estructura

```
manifest.json          MV3, permisos (downloads, storage, tabs), hosts de Google y Amazon
background.js          avisa de descargas (onCreated/onChanged), storage.session, quien_soy
popup.html/css/js      interfaz, filtros, ajustes, progreso y registro
content/comun.js       utilidades comunes: estado, fechas, scroll, botones, descargas
content/fotos.js       adaptador Google Photos
content/amazon.js      adaptador Amazon Photos
icons/                 iconos 16/48/128
tests/                 pruebas con node:test
```

## Pruebas

Requiere Node 18+ (probado con Node 24):

```
npm test
```

(equivale a `node --test tests/test_fechas.js tests/test_amazon.js tests/test_extension.js`;
si PowerShell bloquea `npm.ps1`, usa `npm.cmd test` o directamente ese comando con `node`)

- `tests/test_fechas.js`: intérprete de fechas, búsqueda y decisión de qué entra en el rango.
- `tests/test_amazon.js`: controles de selección, marcado y claves de Amazon Photos.
- `tests/test_extension.js`: manifest, ficheros, sintaxis de todos los scripts e ids del popup.

## Licencia

MIT (ver `LICENSE`).
