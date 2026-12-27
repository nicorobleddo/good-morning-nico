# Guía de Puesta en Marcha — good morning Nico! (Sin programar, USD 0/mes)

Esta guía explica paso a paso cómo activar tu aplicación personal **good morning Nico!** en la nube gratuita para usarla todos los días desde el celular y la computadora, con actualización automática a las **07:30 y 18:30 (hora Argentina)** y disparo manual cuando quieras.

---

## 0. Probarla ahora mismo en tu computadora (sin cuentas ni servidores)

1. Abrí la carpeta `App noticias\public\`.
2. Hacé doble clic en `index.html` (se abre en Microsoft Edge o Google Chrome).
3. Vas a ver la primera edición real ya cargada: probá cambiar entre **Modo Papel / Modo Grafito**, filtrar temáticas, abrir una **Ficha Comparativa**, revisar **Puntos Ciegos**, recorrer el **Top 10 Fake News AR/BA** y ver cómo se actualiza **Mi Dieta Informativa** a medida que abrís notas.

---

## 1. Crear tu repositorio en GitHub (1 sola cuenta gratuita)

1. Entrá a `https://github.com` y creá una cuenta gratuita (o iniciá sesión si ya tenés una).
2. Hacé clic en **New** (Nuevo repositorio):
   - **Repository name:** `good-morning-nico` (o el nombre que prefieras).
   - **Visibility:** elegí **Public** (GitHub Pages es 100% gratuito en repositorios públicos; tus claves API nunca quedan visibles porque van cifradas en *Secrets* y tu historial de lectura queda únicamente en tu navegador).
   - *(Nota: si preferís un repositorio 100% **Private**, podés conectarlo gratis a Cloudflare Pages siguiendo el punto 6 al final de esta guía).*
3. Hacé clic en **Create repository**.
4. Para subir toda la carpeta `App noticias` sin usar consola:
   - La forma más cómoda en Windows es instalar **GitHub Desktop** (`https://desktop.github.com`), abrir tu repositorio local `App noticias` y tocar **Publish repository**.
   - Alternativamente, en la web de GitHub podés subir los archivos manteniendo exactamente las carpetas `config/`, `pipeline/`, `public/` y `.github/workflows/`.

---

## 2. Obtener tus 2 claves gratuitas de API (sin tarjeta de crédito)

### A. Clave gratuita de Google Gemini (para traducciones, resúmenes y lentes de sesgo)
1. Entrá a `https://aistudio.google.com/apikey` con tu cuenta de Google.
2. Tocá **Create API key** y copiá el texto que empieza con `AIza...`.
3. Guardalo momentáneamente: será tu secreto `GEMINI_API_KEY`.

### B. Clave gratuita de Google Fact Check API (opcional, mejora el Top 10 AR/BA)
> Incluso sin esta clave, el motor igual consulta automáticamente los feeds oficiales de Chequeado (`Falso` y `Engañoso`) y AFP Factual. Sumar esta clave amplía la cobertura al índice completo `ClaimReview` de Google.
1. Entrá a `https://console.cloud.google.com/` con tu cuenta de Google y creá un proyecto llamado `criterio-noticias` (no requiere habilitar facturación ni tarjeta).
2. En el buscador superior escribí **Fact Check Tools API** y hacé clic en **Habilitar (Enable)**.
3. En el menú izquierdo entrá a **APIs y servicios → Credenciales → Crear credenciales → Clave de API**.
4. Copiá esa clave: será tu secreto `FACTCHECK_API_KEY`.

---

## 3. Cargar las claves de forma segura en GitHub Secrets

1. En tu repositorio de GitHub entrá a **Settings** (arriba) → menú izquierdo **Secrets and variables → Actions**.
2. Tocá **New repository secret**:
   - Name: `GEMINI_API_KEY` → Secret: pegá tu clave de Google AI Studio → **Add secret**.
3. Repetí si creaste la segunda clave:
   - Name: `FACTCHECK_API_KEY` → Secret: pegá tu clave de Google Cloud → **Add secret**.

---

## 4. Activar GitHub Pages y lanzar la primera actualización automática

1. En tu repositorio entrá a **Settings → Pages**.
2. En **Build and deployment → Source**, seleccioná **GitHub Actions**.
3. Ahora andá a la pestaña superior **Actions** → seleccioná a la izquierda **Actualizar edición good morning Nico! y publicar PWA** → tocá **Run workflow** → **Run workflow**.
4. Esperá entre 1 y 2 minutos hasta que aparezca el tilde verde. Al finalizar, en el paso **Publicar PWA en GitHub Pages** vas a ver tu URL definitiva:
   `https://<tu-usuario>.github.io/good-morning-nico/`

A partir de ese momento, GitHub ejecutará el motor solo todos los días a las **07:30 y 18:30 (hora AR)** aunque tu computadora esté apagada.

---

## 5. Instalar good morning Nico! como App en tu celular y tu computadora

### En Android (Chrome / Edge)
1. Abrí tu URL `https://<tu-usuario>.github.io/good-morning-nico/` en Chrome.
2. Tocá el botón **Instalar** que aparece en la barra superior (o menú `⋮` → **Agregar a la pantalla principal / Instalar aplicación**).

### En iPhone (Safari)
1. Abrí tu URL en Safari.
2. Tocá el botón **Compartir** (abajo al centro) → **Agregar a inicio** → **Agregar**.
3. Quedará instalada con su ícono **gm** en pantalla completa, sin barra de navegador y con lectura offline de la última edición (útil en el subte).

### En tu computadora Windows (Edge o Chrome)
1. Abrí tu URL en Edge o Chrome.
2. Tocá el ícono de instalación al final de la barra de direcciones (o **Instalar** en la barra superior).
3. Podés anclarla a la barra de tareas de Windows como una aplicación de escritorio independiente.

### Activar el botón "Actualizar" dentro de la app
Entrá a la pestaña **Mi dieta**, pegá la URL de tu repositorio (`https://github.com/<tu-usuario>/good-morning-nico`) y tocá **Guardar**. Así, cada vez que toques **Actualizar** en la barra superior (desde celular o PC), abrirá directo el disparador manual de tu edición.

---

## 6. Cómo sumar o quitar medios y temas (sin programar)

1. En GitHub abrí el archivo `config/sources.json` y tocá el ícono del lápiz (**Edit this file**).
2. Podés copiar cualquiera de los bloques `{ ... }` de un medio existente, cambiar su `name`, `rss_url`, `topics` y `owner_detail`, y tocar **Commit changes**.
3. Ese mismo guardado dispara automáticamente una nueva edición con el medio incorporado.

### Alternativa 100% privada (Cloudflare Pages gratis)
Si preferís cambiar tu repositorio de GitHub a **Private**:
1. Creá una cuenta gratuita en `https://dash.cloudflare.com`.
2. Entrá a **Workers & Pages → Create → Pages → Connect to Git**.
3. Elegí tu repositorio privado `criterio-noticias`, dejá **Build command** vacío y poné **Build output directory:** `public`.
4. Cada actualización de GitHub Actions publicará tu PWA privada automáticamente en una URL `*.pages.dev`.
