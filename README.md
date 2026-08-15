# Registro de Zampoña por Micrófono

Página independiente y sin base de datos. El audio se analiza localmente en el navegador.

## Calibración

- Permite editar manualmente la frecuencia mínima y máxima de cada tubo.
- Puede capturar automáticamente el rango mientras se sopla de débil a fuerte.
- Descarta los extremos anómalos antes de proponer el rango.
- Migra automáticamente las calibraciones antiguas de una sola frecuencia.
- Guarda un tubo o toda la tabla de calibración en el dispositivo.
- Permite restablecer un tubo o toda la afinación teórica.

## Respuesta rápida

- El modo Rápido confirma cambios de tubo y silencios breves en pocos milisegundos.
- Los modos Equilibrado y Preciso ofrecen más estabilidad cuando hay ruido.
- El detector YIN limitado al rango de la zampoña reduce el trabajo del celular.
- Una mediana corta suaviza lecturas erráticas sin retrasar demasiado la interpretación.

## Publicar en GitHub Pages

1. Crea un repositorio público nuevo.
2. Sube `index.html`, `style.css`, `app.js`, `.nojekyll` y este archivo a la raíz.
3. Ve a **Settings → Pages**.
4. Selecciona **Deploy from a branch**, rama `main`, carpeta `/ (root)`.
5. Abre la dirección HTTPS generada y concede permiso de micrófono.

El micrófono normalmente no funciona abriendo `index.html` directamente desde el explorador de archivos; úsalo desde GitHub Pages (HTTPS).
