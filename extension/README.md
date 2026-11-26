# Extensión de Navegador — Asistente Visual de Cuestionarios (Manifest V3)

Extensión en JavaScript puro que muestra un indicador de **6×6 píxeles** en `(0, 0)` y analiza la opción señalada por el cursor mediante la API REST de **Gemini 3.8 Flash**.

## Archivos

- `manifest.json`: configuración Manifest V3 (`storage`, `content_scripts`, `background.js`, `popup.html`).
- `content.js`: inyecta el indicador de 6×6 px, detecta quietud del ratón (`700 ms`) o `Alt + Q`, extrae el texto de la opción y sube por el DOM hasta `~2500` caracteres para obtener el contexto.
- `background.js`: Service Worker con caché en memoria (`Map`) y consultas `fetch` a `gemini-3.8-flash`.
- `popup.html` / `popup.js`: interfaz para guardar `GEMINI_API_KEY` en `chrome.storage.local`, activar/pausar el asistente y limpiar la caché.

## Instalación y uso

1. Abre `brave://extensions` (o `chrome://extensions` / `edge://extensions`) en tu navegador.
2. Activa el **Modo de desarrollador** (interruptor en la esquina superior derecha).
3. Pulsa **Cargar descomprimida** y selecciona la carpeta `extension/`.
4. Haz clic en el icono de la extensión, introduce tu `GEMINI_API_KEY` y pulsa **Guardar**.
5. Abre cualquier cuestionario web y deja el cursor quieto `700 ms` sobre una opción (o pulsa `Alt + Q`).
