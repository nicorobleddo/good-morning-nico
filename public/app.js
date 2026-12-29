/* ==========================================================================
   good morning Nico! — Cliente PWA editorial v2.1
   Incluye: Trata sobre, filtro 6 regiones, sesgo geográfico, Lectura larga
   y bucle de afinado ("No me interesa" -> copiar chat / preferences.json)
   ========================================================================== */

(function () {
  "use strict";

  const STORAGE_KEYS = {
    theme: "gmnico_theme_v2",
    saved: "gmnico_saved_v2",
    history: "gmnico_history_v2",
    hiddenTopics: "gmnico_hidden_topics_v2",
    repoUrl: "gmnico_repo_url_v2",
    dismissed: "gmnico_dismissed_v1",
    customBlocks: "gmnico_custom_blocks_v1",
  };

  const BIAS_LABELS = {
    left: "Izquierda",
    lean_left: "Centro-izquierda",
    center: "Centro",
    lean_right: "Centro-derecha",
    right: "Derecha",
  };

  const FACTUALITY_LABELS = {
    very_high: "Muy alta",
    high: "Alta",
    mixed_high: "Media-alta",
    mixed: "Mixta",
  };

  const OWNERSHIP_LABELS = {
    independiente: "Independiente / cooperativa",
    sin_fines_de_lucro: "Sin fines de lucro",
    estatal_publico: "Servicio público / estatal",
    conglomerado_corporativo: "Conglomerado mediático",
    financiero_privado: "Capital privado",
    editorial_especializada: "Editorial especializada",
  };

  const REGION_LABELS = {
    all: "Todo el mundo",
    america_sur: "América del Sur",
    america_norte: "América del Norte",
    europa: "Europa",
    asia_oriental: "Asia Oriental",
    asia_occidental: "Asia Occidental",
    africa: "África",
  };

  const state = {
    edition: null,
    factchecks: null,
    topicsConfig: null,
    sourcesConfig: null,
    preferencesConfig: null,
    activeView: "panorama",
    activeTopic: "all",
    activeRegion: "all",
    searchQuery: "",
    onlyMultiSource: false,
    blindspotFilter: "all",
    factcheckScope: "all",
    sourcesTopicFilter: "all",
    activeStoryId: null,
    savedIds: loadJSON(STORAGE_KEYS.saved, []),
    readHistory: loadJSON(STORAGE_KEYS.history, []),
    hiddenTopics: loadJSON(STORAGE_KEYS.hiddenTopics, []),
    dismissedStories: loadJSON(STORAGE_KEYS.dismissed, []),
    customBlocks: loadJSON(STORAGE_KEYS.customBlocks, []),
    repoUrl: localStorage.getItem(STORAGE_KEYS.repoUrl) || "",
    deferredInstallPrompt: null,
  };

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function escapeHTML(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatRelativeTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const diffHrs = Math.floor((Date.now() - date.getTime()) / 3600000);
    if (diffHrs < 1) return "Recién";
    if (diffHrs < 24) return `Hace ${diffHrs} h`;
    const diffDays = Math.floor(diffHrs / 24);
    if (diffDays === 1) return "Ayer";
    if (diffDays <= 14) return `Hace ${diffDays} días`;
    return date.toLocaleDateString("es-AR", { day: "numeric", month: "short" });
  }

  function formatShortDate(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("es-AR", { day: "numeric", month: "short", year: "numeric" });
  }

  function showToast(msg, undoCallback) {
    const el = document.getElementById("app-toast");
    if (!el) return;
    if (undoCallback) {
      el.innerHTML = `<span>${escapeHTML(msg)}</span><button type="button" class="toast-undo" id="toast-undo-btn">Deshacer</button>`;
      document.getElementById("toast-undo-btn")?.addEventListener("click", () => {
        undoCallback();
        el.hidden = true;
      });
    } else {
      el.textContent = msg;
    }
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.hidden = true;
    }, undoCallback ? 5200 : 3200);
  }

  function getTopicLabel(topicId) {
    const found = (state.topicsConfig?.topics || []).find((t) => t.id === topicId);
    return found ? found.label : topicId;
  }

  function getTopicDescription(topicId) {
    const found = (state.topicsConfig?.topics || []).find((t) => t.id === topicId);
    return found ? found.description : "";
  }

  function formatTopicKicker(story) {
    const base = getTopicLabel(story.topic);
    return story.subtopic ? `${base} · ${story.subtopic}` : base;
  }

  function getRegionLabel(regionId) {
    return REGION_LABELS[regionId] || regionId || "";
  }

  function buildTranslateUrl(url) {
    if (!url) return "";
    return `https://translate.google.com/translate?sl=auto&tl=es&u=${encodeURIComponent(url)}`;
  }

  function getPlainTldr(story) {
    if (story.plain_tldr) return story.plain_tldr;
    const raw = (story.summary_neutral || story.articles?.[0]?.snippet || "").trim();
    const firstSentence = raw.split(".")[0].slice(0, 115).trim();
    return firstSentence ? firstSentence.charAt(0).toLowerCase() + firstSentence.slice(1) + "." : "";
  }

  function getStoryImage(story) {
    if (story.lead_image) return story.lead_image;
    const art = (story.articles || []).find((a) => a.image_url);
    return art ? art.image_url : "";
  }

  function isStoryDismissed(story) {
    if (state.dismissedStories.some((d) => d.id === story.id)) return true;
    if (state.customBlocks.length) {
      const hay = `${story.headline_es} ${story.plain_tldr || ""} ${story.summary_neutral}`.toLowerCase();
      if (state.customBlocks.some((kw) => kw && hay.includes(kw.toLowerCase()))) return true;
    }
    return false;
  }

  function renderPhotoHTML(story, frameClass) {
    const imgUrl = getStoryImage(story);
    const label = escapeHTML(getRegionLabel(story.region) || getTopicLabel(story.topic));
    const alt = escapeHTML(story.headline_es || "");
    if (!imgUrl) {
      return `<div class="media-frame ${frameClass}"><div class="photo-fallback">${label}</div></div>`;
    }
    return `
      <div class="media-frame ${frameClass}">
        <img class="story-photo" src="${escapeHTML(imgUrl)}" alt="${alt}" loading="lazy"
             onerror="this.parentElement.innerHTML='<div class=&quot;photo-fallback&quot;>${label}</div>'" />
      </div>
    `;
  }

  function renderTldrHTML(story) {
    const tldr = getPlainTldr(story);
    if (!tldr) return "";
    return `<p class="tldr-line"><strong>Trata sobre:</strong> ${escapeHTML(tldr)}</p>`;
  }

  function renderSignalHTML(story, compact) {
    if (story.analysis_model === "political") {
      const b = story.bias_breakdown || { left: 33, center: 34, right: 33 };
      const topOwner = story.ownership_breakdown?.[0];
      const ownerStr = topOwner ? ` · ${OWNERSHIP_LABELS[topOwner.type] || topOwner.type}` : "";
      const parts = [];
      if (b.left > 0) parts.push(`Izq ${b.left}%`);
      if (b.center > 0) parts.push(`Cen ${b.center}%`);
      if (b.right > 0) parts.push(`Der ${b.right}%`);
      const geoFlag =
        !compact && story.geo_coverage && story.geo_coverage.includes("Solo prensa occidental")
          ? ` · ${story.geo_coverage}`
          : "";
      return `
        <div class="signal-row">
          <div class="bias-track" aria-label="Distribución de sesgo editorial">
            <span class="bias-l" style="width:${b.left}%"></span>
            <span class="bias-c" style="width:${b.center}%"></span>
            <span class="bias-r" style="width:${b.right}%"></span>
          </div>
          <div class="signal-caption">
            <span>${parts.join(" · ")}${compact ? "" : ` · Confiabilidad ${escapeHTML(story.factuality_summary || "Alta")}${escapeHTML(ownerStr)}${escapeHTML(geoFlag)}`}</span>
          </div>
        </div>
      `;
    }

    const l = story.disciplinary_lenses || {};
    const pr = l.pr_vs_critique || "Cobertura informativa";
    const hype = l.hype_vs_evidence || "Equilibrado";
    const primary = l.primary_source || "Mixto";
    const low = pr.toLowerCase();
    const dotCls = low.includes("crítica") ? "dot-good" : low.includes("pr") || low.includes("comunicado") ? "dot-warn" : "dot-neutral";
    return `
      <div class="signal-row">
        <div class="signal-caption">
          <span class="signal-dot ${dotCls}" aria-hidden="true"></span>
          <span class="signal-strong">${escapeHTML(pr)}</span>
          <span>· ${escapeHTML(compact ? hype : `${hype} · ${primary}`)}</span>
        </div>
      </div>
    `;
  }

  /* ---------------- Carga de datos ---------------- */

  async function loadData() {
    if (window.location.protocol !== "file:") {
      try {
        const [edRes, fcRes] = await Promise.all([
          fetch("./data/edition.json", { cache: "no-store" }),
          fetch("./data/factchecks.json", { cache: "no-store" }),
        ]);
        if (edRes.ok && fcRes.ok) {
          state.edition = await edRes.json();
          state.factchecks = await fcRes.json();
        }
      } catch (_) {}
    }

    if (window.CRITERIO_BOOTSTRAP) {
      if (!state.edition) state.edition = window.CRITERIO_BOOTSTRAP.edition;
      if (!state.factchecks) state.factchecks = window.CRITERIO_BOOTSTRAP.factchecks;
      state.topicsConfig = window.CRITERIO_BOOTSTRAP.topics;
      state.sourcesConfig = window.CRITERIO_BOOTSTRAP.sources;
      state.preferencesConfig = window.CRITERIO_BOOTSTRAP.preferences || null;
    }

    if (!state.topicsConfig) {
      state.topicsConfig = {
        topics: [
          { id: "arquitectura", label: "Arquitectura", model: "disciplinary" },
          { id: "diseno", label: "Diseño", model: "disciplinary" },
          { id: "ia", label: "Inteligencia Artificial", model: "disciplinary" },
          { id: "filosofia", label: "Filosofía", model: "disciplinary" },
          { id: "gobiernos", label: "Gobiernos", model: "political" },
          { id: "argentina", label: "Argentina / BA", model: "political" },
        ],
        regions: Object.entries(REGION_LABELS).map(([id, label]) => ({ id, label })),
      };
    }

    populateRegionSelect();
  }

  function populateRegionSelect() {
    const sel = document.getElementById("region-select");
    if (!sel || sel.options.length > 1) return;
    const regions = state.topicsConfig?.regions || Object.entries(REGION_LABELS).map(([id, label]) => ({ id, label }));
    regions
      .filter((r) => r.id !== "all")
      .forEach((r) => {
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.textContent = r.label;
        sel.appendChild(opt);
      });
  }

  /* ---------------- Tema Día / Noche ---------------- */

  function applyTheme(theme) {
    const normalized = theme === "night" || theme === "graphite" ? "night" : "day";
    document.documentElement.setAttribute("data-theme", normalized);
    localStorage.setItem(STORAGE_KEYS.theme, normalized);
    const btn = document.getElementById("btn-theme-toggle");
    if (btn) btn.textContent = normalized === "night" ? "Día" : "Noche";
    const meta = document.getElementById("meta-theme-color");
    if (meta) meta.setAttribute("content", normalized === "night" ? "#141413" : "#FCFBFA");
  }

  /* ---------------- Cabecera ---------------- */

  function renderHeader() {
    const ed = state.edition;
    if (!ed) return;
    const ts = document.getElementById("edition-timestamp");
    const footerInfo = document.getElementById("footer-edition-info");
    if (ts) {
      const datePretty = formatShortDate(ed.generated_at) || ed.edition_date_ar;
      ts.textContent = `${datePretty} · ${ed.edition_label || "Edición"}`;
    }
    if (footerInfo && ed.stats) {
      footerInfo.textContent = `${ed.stats.sources_active} fuentes en 6 regiones · Actualizado ${ed.edition_time_ar || ""} · RSS oficiales + Gemini + IFCN`;
    }
  }

  /* ---------------- Cambio de vistas ---------------- */

  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll(".view-section").forEach((sec) => {
      sec.classList.toggle("is-active", sec.id === `view-${viewName}`);
    });
    document.querySelectorAll(".nav-link, .dock-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-view") === viewName);
    });
    if (viewName === "diet") renderDietView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ---------------- Componentes editoriales ---------------- */

  function renderCardActionsHTML(story) {
    const isSaved = state.savedIds.includes(story.id);
    return `
      <div class="card-micro-actions">
        <button type="button" class="dismiss-link" data-dismiss-id="${escapeHTML(story.id)}">No me interesa</button>
        <button type="button" class="save-link ${isSaved ? "is-saved" : ""}" data-save-id="${escapeHTML(story.id)}">
          ${isSaved ? "Guardada" : "Guardar"}
        </button>
      </div>
    `;
  }

  function renderLeadStoryHTML(story) {
    const sources = (story.articles || []).map((a) => a.source_name).join(", ");
    const regionStr = story.region ? ` · ${getRegionLabel(story.region)}` : "";
    return `
      <article class="lead-story" data-open-id="${escapeHTML(story.id)}">
        ${renderPhotoHTML(story, "media-16x10")}
        <div class="story-meta-line">
          <div>
            <span class="kicker-topic">${escapeHTML(formatTopicKicker(story))}</span>
            <span class="meta-sep">·</span>
            <span>${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}${escapeHTML(regionStr)}</span>
          </div>
          ${renderCardActionsHTML(story)}
        </div>
        <h1 class="lead-headline">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h1>
        ${renderTldrHTML(story)}
        <p class="story-excerpt">${escapeHTML(story.summary_neutral || "")}</p>
        ${renderSignalHTML(story, false)}
        <div class="story-foot-actions">
          <span class="meta-muted">${escapeHTML(sources)}</span>
          <button type="button" class="text-action" data-open-id="${escapeHTML(story.id)}">Comparar cobertura</button>
        </div>
      </article>
    `;
  }

  function renderRailItemHTML(story) {
    const regionStr = story.region ? ` · ${getRegionLabel(story.region)}` : "";
    return `
      <article class="rail-item" data-open-id="${escapeHTML(story.id)}">
        <div class="rail-copy">
          <div class="rail-meta">
            <span class="${story.is_blindspot ? "kicker-blindspot" : "kicker-topic"}">${escapeHTML(formatTopicKicker(story))}</span>
            <span class="meta-sep">·</span>
            <span>${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}${escapeHTML(regionStr)}</span>
          </div>
          <h2 class="rail-headline">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h2>
          ${renderTldrHTML(story)}
          ${renderSignalHTML(story, true)}
          <div style="margin-top:8px;">
            <button type="button" class="dismiss-link" data-dismiss-id="${escapeHTML(story.id)}">No me interesa</button>
          </div>
        </div>
        ${renderPhotoHTML(story, "media-thumb")}
      </article>
    `;
  }

  function renderMagItemHTML(story, showBlindspotNote) {
    const regionStr = story.region ? ` · ${getRegionLabel(story.region)}` : "";
    return `
      <article class="mag-item" data-open-id="${escapeHTML(story.id)}">
        ${renderPhotoHTML(story, "media-4x3")}
        <div class="story-meta-line">
          <div>
            <span class="${story.is_blindspot ? "kicker-blindspot" : "kicker-topic"}">${escapeHTML(formatTopicKicker(story))}${story.is_blindspot ? " · Punto ciego" : ""}</span>
            <span class="meta-sep">·</span>
            <span>${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}${escapeHTML(regionStr)}</span>
          </div>
          ${renderCardActionsHTML(story)}
        </div>
        <h3 class="mag-headline">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h3>
        ${renderTldrHTML(story)}
        <p class="mag-summary">${escapeHTML(story.summary_neutral || "")}</p>
        ${showBlindspotNote && story.blindspot_reason ? `<div class="blindspot-note">${escapeHTML(story.blindspot_reason)}</div>` : ""}
        ${renderSignalHTML(story, true)}
      </article>
    `;
  }

  function renderLongformBandHTML(stories) {
    const lfId = state.edition?.longform_story_id;
    const story = stories.find((s) => s.id === lfId) || stories.find((s) => s.is_longform);
    if (!story) return "";
    return `
      <section class="longform-band" aria-label="Lectura larga del día">
        <div class="container">
          <div class="block-head">
            <h2 class="block-title">Lectura larga del día</h2>
            <span class="meta-muted">Una pieza de fondo seleccionada fuera de la urgencia diaria</span>
          </div>
          <article class="longform-card" data-open-id="${escapeHTML(story.id)}">
            ${renderPhotoHTML(story, "media-16x10")}
            <div>
              <div class="story-meta-line" style="margin-top:0;">
                <div>
                  <span class="kicker-topic">${escapeHTML(formatTopicKicker(story))}</span>
                  <span class="meta-sep">·</span>
                  <span>${escapeHTML(getRegionLabel(story.region))} · ${escapeHTML(story.articles?.[0]?.source_name || "")}</span>
                </div>
                ${renderCardActionsHTML(story)}
              </div>
              <h3 class="lead-headline">${escapeHTML(story.headline_es)}</h3>
              ${renderTldrHTML(story)}
              <p class="story-excerpt">${escapeHTML(story.summary_neutral || "")}</p>
              ${renderSignalHTML(story, false)}
            </div>
          </article>
        </div>
      </section>
    `;
  }

  function renderRadarBandHTML() {
    const top3 = (state.factchecks?.items || []).slice(0, 3);
    if (!top3.length) return "";
    return `
      <section class="radar-band" aria-label="Radar de desinformación en Argentina y Buenos Aires">
        <div class="container">
          <div class="radar-head">
            <div>
              <h2 class="radar-title">Radar AR/BA: desinformaciones verificadas</h2>
              <p class="radar-sub">Las falsedades virales más recientes chequeadas con prueba documental en Argentina y Buenos Aires.</p>
            </div>
            <button type="button" class="pill-btn pill-btn-accent" data-jump-view="factchecks">Ver las 10 desmentidas</button>
          </div>
          <div class="radar-grid">
            ${top3
              .map(
                (item) => `
                  <article class="radar-card">
                    <div>
                      <span class="radar-verdict">${escapeHTML(item.verdict)} · ${escapeHTML(item.scope || "Argentina")}</span>
                      <h3 class="radar-claim">${escapeHTML(item.claim)}</h3>
                      <p class="radar-exp">${escapeHTML(item.explanation || "")}</p>
                    </div>
                    <a class="radar-link" href="${escapeHTML(item.url)}" target="_blank" rel="noopener noreferrer">Prueba en ${escapeHTML(item.verifier)}</a>
                  </article>
                `
              )
              .join("")}
          </div>
        </div>
      </section>
    `;
  }

  /* ---------------- Vista: Portada / Panorama ---------------- */

  function renderTopicStrip() {
    const strip = document.getElementById("topic-strip");
    if (!strip) return;
    const topics = (state.topicsConfig?.topics || []).filter((t) => !state.hiddenTopics.includes(t.id));
    const savedCount = state.savedIds.length;
    const tabs = [
      { id: "all", label: "Todo" },
      ...topics.map((t) => ({ id: t.id, label: t.label })),
      { id: "saved", label: savedCount ? `Guardadas (${savedCount})` : "Guardadas" },
    ];
    strip.innerHTML = tabs
      .map(
        (t) => `<button type="button" class="topic-tab ${state.activeTopic === t.id ? "is-active" : ""}" data-topic="${escapeHTML(t.id)}">${escapeHTML(t.label)}</button>`
      )
      .join("");
  }

  function renderPanorama() {
    renderTopicStrip();
    const container = document.getElementById("panorama-content");
    const empty = document.getElementById("stories-empty");
    if (!container || !empty) return;

    let stories = (state.edition?.stories || []).filter(
      (s) => !state.hiddenTopics.includes(s.topic) && !isStoryDismissed(s)
    );

    if (state.activeTopic === "saved") {
      stories = stories.filter((s) => state.savedIds.includes(s.id));
    } else if (state.activeTopic !== "all") {
      stories = stories.filter((s) => s.topic === state.activeTopic);
    }

    if (state.activeRegion !== "all") {
      stories = stories.filter((s) => s.region === state.activeRegion);
    }

    if (state.onlyMultiSource) {
      stories = stories.filter((s) => s.source_count >= 2);
    }

    if (state.searchQuery.trim()) {
      const q = state.searchQuery.trim().toLowerCase();
      stories = stories.filter((s) => {
        const hay = [
          s.headline_es,
          s.subtopic,
          s.plain_tldr,
          s.summary_neutral,
          s.framing_comparison,
          getRegionLabel(s.region),
          ...(s.articles || []).map((a) => `${a.source_name} ${a.original_title}`),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    }

    if (!stories.length) {
      container.innerHTML = "";
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    const isFullFrontPage =
      state.activeTopic === "all" &&
      state.activeRegion === "all" &&
      !state.searchQuery.trim() &&
      !state.onlyMultiSource;

    if (isFullFrontPage && stories.length >= 5) {
      const lead = stories[0];
      const rail = stories.slice(1, 5);
      const rest = stories.slice(5);
      const lfId = state.edition?.longform_story_id;
      const regularRest = rest.filter((s) => !s.is_blindspot && s.id !== lfId);
      const blindspotRest = rest.filter((s) => s.is_blindspot && s.id !== lfId);
      const magStories = regularRest.length >= 3 ? regularRest : rest.filter((s) => s.id !== lfId);

      container.innerHTML = `
        <section class="frontpage-hero">
          <div class="container hero-split">
            ${renderLeadStoryHTML(lead)}
            <aside class="side-rail" aria-label="Claves de esta edición">
              <p class="rail-heading">Claves de esta edición</p>
              ${rail.map(renderRailItemHTML).join("")}
            </aside>
          </div>
        </section>

        ${renderRadarBandHTML()}

        <section class="editorial-block">
          <div class="container">
            <div class="block-head">
              <h2 class="block-title">Panorama global y local</h2>
              <span class="meta-muted">6 regiones con medios propios · Filtrá arriba por continente o tema</span>
            </div>
            <div class="magazine-grid">
              ${magStories.map((s) => renderMagItemHTML(s, false)).join("")}
            </div>
          </div>
        </section>

        ${renderLongformBandHTML(stories)}

        ${
          blindspotRest.length
            ? `
          <section class="warm-band" aria-label="Puntos ciegos destacados">
            <div class="container">
              <div class="block-head">
                <h2 class="block-title">Lo que el otro lado no está mirando</h2>
                <button type="button" class="text-action" data-jump-view="blindspots">Ver todos los puntos ciegos</button>
              </div>
              <div class="warm-grid">
                ${blindspotRest.slice(0, 4).map((s) => renderMagItemHTML(s, true)).join("")}
              </div>
            </div>
          </section>
        `
            : ""
        }
      `;
      return;
    }

    const first = stories[0];
    const remaining = stories.slice(1);
    const titleParts = [];
    if (state.activeTopic === "saved") titleParts.push("Guardadas");
    else if (state.activeTopic !== "all") titleParts.push(getTopicLabel(state.activeTopic));
    if (state.activeRegion !== "all") titleParts.push(getRegionLabel(state.activeRegion));
    const headerTitle = titleParts.join(" · ") || "Resultados";
    const headerDesc = state.activeTopic !== "all" && state.activeTopic !== "saved" ? getTopicDescription(state.activeTopic) : "";

    container.innerHTML = `
      <div class="container topic-feature-wrap">
        <div class="block-head">
          <h1 class="block-title">${escapeHTML(headerTitle)}</h1>
          <span class="meta-muted">${escapeHTML(headerDesc || `${stories.length} ${stories.length === 1 ? "historia" : "historias"}`)}</span>
        </div>
        <article class="topic-lead" data-open-id="${escapeHTML(first.id)}">
          ${renderPhotoHTML(first, "media-16x10")}
          <div>
            <div class="story-meta-line" style="margin-top:0">
              <div>
                <span class="kicker-topic">${escapeHTML(formatTopicKicker(first))}</span>
                <span class="meta-sep">·</span>
                <span>${first.source_count} ${first.source_count === 1 ? "fuente" : "fuentes"} · ${escapeHTML(getRegionLabel(first.region))}</span>
              </div>
              ${renderCardActionsHTML(first)}
            </div>
            <h2 class="lead-headline">${escapeHTML(first.headline_es || first.articles?.[0]?.original_title)}</h2>
            ${renderTldrHTML(first)}
            <p class="story-excerpt">${escapeHTML(first.summary_neutral || "")}</p>
            ${renderSignalHTML(first, false)}
          </div>
        </article>
        ${
          remaining.length
            ? `<div class="magazine-grid">${remaining.map((s) => renderMagItemHTML(s, s.is_blindspot)).join("")}</div>`
            : ""
        }
      </div>
    `;
  }

  /* ---------------- Vista: Puntos ciegos ---------------- */

  function renderBlindspots() {
    const grid = document.getElementById("blindspots-grid");
    const empty = document.getElementById("blindspots-empty");
    if (!grid || !empty) return;

    let stories = (state.edition?.stories || []).filter((s) => s.is_blindspot && !isStoryDismissed(s));
    if (state.blindspotFilter !== "all") {
      stories = stories.filter((s) => s.blindspot_side === state.blindspotFilter);
    }

    if (!stories.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    grid.innerHTML = stories.map((s) => renderMagItemHTML(s, true)).join("");
  }

  /* ---------------- Vista: Top 10 Fake News AR/BA ---------------- */

  function verdictTone(verdict) {
    const v = String(verdict || "").toUpperCase();
    if (v === "FALSO") return "verdict-false";
    if (v === "ENGAÑOSO" || v === "FUERA DE CONTEXTO") return "verdict-mislead";
    return "verdict-other";
  }

  function renderFactchecks() {
    const container = document.getElementById("factchecks-list");
    if (!container) return;
    let items = state.factchecks?.items || [];
    if (state.factcheckScope !== "all") {
      items = items.filter((it) => it.scope === state.factcheckScope);
    }
    if (!items.length) {
      container.innerHTML = `<div class="empty-state"><p class="empty-title">No hay verificaciones registradas bajo este recorte geográfico.</p></div>`;
      return;
    }

    container.innerHTML = items
      .map((item, idx) => {
        const num = String(item.rank || idx + 1).padStart(2, "0");
        return `
          <article class="fc-entry">
            <div class="fc-num">${num}</div>
            <div>
              <div class="fc-meta">
                <span class="verdict-text ${verdictTone(item.verdict)}">${escapeHTML(item.verdict)}</span>
                <span>·</span>
                <span>${escapeHTML(item.scope || "Argentina")}</span>
                <span>·</span>
                <span>Circuló en ${escapeHTML(item.channel || "redes sociales")}</span>
              </div>
              <h2 class="fc-claim">${escapeHTML(item.claim)}</h2>
              <p class="fc-desc">${escapeHTML(item.explanation || "")}</p>
              <div class="fc-verifier">Verificado por <strong>${escapeHTML(item.verifier)}</strong> el ${escapeHTML(formatShortDate(item.review_date))}</div>
            </div>
            <div>
              <a class="pill-btn" href="${escapeHTML(item.url)}" target="_blank" rel="noopener noreferrer">Ver prueba</a>
            </div>
          </article>
        `;
      })
      .join("");
  }

  /* ---------------- Lector Comparativo (Drawer) ---------------- */

  function recordStoryRead(story) {
    const entry = {
      story_id: story.id,
      topic: story.topic,
      region: story.region,
      analysis_model: story.analysis_model,
      read_at: new Date().toISOString(),
      bias_breakdown: story.bias_breakdown,
      ownership_types: (story.articles || []).map((a) => a.ownership_type),
    };
    state.readHistory = [entry, ...state.readHistory.filter((h) => h.story_id !== story.id)].slice(0, 300);
    saveJSON(STORAGE_KEYS.history, state.readHistory);
  }

  function openStoryDrawer(storyId) {
    const story = (state.edition?.stories || []).find((s) => s.id === storyId);
    if (!story) return;
    state.activeStoryId = storyId;
    recordStoryRead(story);

    const drawer = document.getElementById("story-drawer");
    const tagEl = document.getElementById("drawer-topic-tag");
    const saveBtn = document.getElementById("drawer-save-btn");
    const body = document.getElementById("drawer-body");

    if (tagEl) {
      tagEl.textContent = `${formatTopicKicker(story)} · ${getRegionLabel(story.region)} · ${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}`;
    }
    if (saveBtn) saveBtn.textContent = state.savedIds.includes(story.id) ? "Guardada" : "Guardar";

    const imgUrl = getStoryImage(story);
    const photoBlock = imgUrl
      ? `<img class="drawer-hero-photo" src="${escapeHTML(imgUrl)}" alt="${escapeHTML(story.headline_es || "")}" onerror="this.remove()" />`
      : "";

    let biasSection = "";
    if (story.analysis_model === "political") {
      const b = story.bias_breakdown || { left: 33, center: 34, right: 33 };
      biasSection = `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Balance editorial, geográfico y confiabilidad</h3>
          <div class="bias-track" style="height:8px; max-width:none; margin-bottom:10px;">
            <span class="bias-l" style="width:${b.left}%"></span>
            <span class="bias-c" style="width:${b.center}%"></span>
            <span class="bias-r" style="width:${b.right}%"></span>
          </div>
          <p class="drawer-prose">Izquierda ${b.left}% · Centro ${b.center}% · Derecha ${b.right}% · Confiabilidad promedio: <strong>${escapeHTML(story.factuality_summary || "Alta")}</strong>${story.geo_coverage ? ` · Cobertura geográfica: <strong>${escapeHTML(story.geo_coverage)}</strong>` : ""}.</p>
        </div>
      `;
    } else {
      const l = story.disciplinary_lenses || {};
      biasSection = `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Lentes disciplinares (sesgo comercial, hype y trazabilidad)</h3>
          <div class="lens-columns">
            <div>
              <span class="lens-col-label">Naturaleza editorial</span>
              <span class="lens-col-val">${escapeHTML(l.pr_vs_critique || "Cobertura informativa")}</span>
            </div>
            <div>
              <span class="lens-col-label">Hype vs. evidencia</span>
              <span class="lens-col-val">${escapeHTML(l.hype_vs_evidence || "Equilibrado")}</span>
            </div>
            <div>
              <span class="lens-col-label">Fuente primaria</span>
              <span class="lens-col-val">${escapeHTML(l.primary_source || "Mixto")}</span>
            </div>
          </div>
          ${l.lens_note ? `<p class="drawer-prose">${escapeHTML(l.lens_note)}</p>` : ""}
          ${story.geo_coverage ? `<p class="drawer-prose" style="margin-top:8px;"><strong>Alcance geográfico:</strong> ${escapeHTML(story.geo_coverage)}.</p>` : ""}
        </div>
      `;
    }

    const ownershipText = (story.ownership_breakdown || [])
      .map((o) => `${OWNERSHIP_LABELS[o.type] || o.type} (${o.pct}%)`)
      .join(" · ");

    const compareRows = (story.articles || [])
      .map((a) => {
        const badge =
          story.analysis_model === "political"
            ? BIAS_LABELS[a.bias] || a.bias
            : `Riesgo PR ${a.pr_risk || "medio"}`;
        const langCode = String(a.lang || "es").toLowerCase();
        const isForeign = langCode !== "es";
        const translateHref = isForeign ? buildTranslateUrl(a.url) : "";
        const rawExcerpt = (a.body_excerpt || a.snippet || "").trim();
        const showOriginalExcerpt = rawExcerpt.length >= 120;
        const langLabel = langCode.toUpperCase();
        return `
          <div class="compare-row">
            <div class="compare-source-bar">
              <span class="compare-outlet">${escapeHTML(a.source_name)}</span>
              <span class="meta-muted">${escapeHTML(getRegionLabel(a.region))} · ${escapeHTML(langLabel)} · ${escapeHTML(badge)} · Confiabilidad ${escapeHTML(FACTUALITY_LABELS[a.factuality] || a.factuality)}</span>
            </div>
            <h4 class="compare-headline">${escapeHTML(a.original_title)}</h4>
            ${a.snippet && !showOriginalExcerpt ? `<p class="drawer-prose">${escapeHTML(a.snippet)}</p>` : ""}
            ${
              showOriginalExcerpt
                ? `
              <details class="original-excerpt-box">
                <summary class="excerpt-toggle">Ver extracto inicial en idioma original (${escapeHTML(langLabel)})</summary>
                <p class="excerpt-original-text">${escapeHTML(rawExcerpt)}</p>
                <p class="excerpt-disclaimer">Fragmento público de apertura del medio. Abrí la nota completa en Chrome para leer el texto íntegro y ver las imágenes originales.</p>
              </details>
            `
                : ""
            }
            <div class="compare-source-bar">
              <span class="meta-muted">Propiedad: ${escapeHTML(a.owner_detail || "No declarada")}</span>
              <div class="compare-links">
                ${
                  translateHref
                    ? `<a class="compare-link compare-link-secondary" href="${escapeHTML(translateHref)}" target="_blank" rel="noopener noreferrer">Leer traducida (ES)</a>`
                    : ""
                }
                <a class="compare-link" href="${escapeHTML(a.url)}" target="_blank" rel="noopener noreferrer">Leer nota original</a>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const keyPoints = Array.isArray(story.key_points) ? story.key_points.filter(Boolean) : [];
    const keyPointsSection = keyPoints.length
      ? `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Claves desarrolladas (lectura en profundidad)</h3>
          <ul class="key-points-list">
            ${keyPoints.map((pt) => `<li>${escapeHTML(pt)}</li>`).join("")}
          </ul>
        </div>
      `
      : "";

    body.innerHTML = `
      ${photoBlock}
      <div class="drawer-inner">
        <h2 class="drawer-headline" id="drawer-title">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h2>
        ${renderTldrHTML(story)}
        ${story.is_blindspot && story.blindspot_reason ? `<div class="blindspot-note">${escapeHTML(story.blindspot_reason)}</div>` : ""}

        <div class="drawer-section">
          <h3 class="drawer-section-title">Síntesis factual</h3>
          <p class="drawer-prose">${escapeHTML(story.summary_neutral || "")}</p>
        </div>

        ${keyPointsSection}

        <div class="drawer-section">
          <h3 class="drawer-section-title">Cómo la encuadra cada medio</h3>
          <p class="drawer-prose">${escapeHTML(story.framing_comparison || "")}</p>
        </div>

        ${biasSection}

        <div class="drawer-section">
          <h3 class="drawer-section-title">Propiedad y financiamiento</h3>
          <p class="drawer-prose">${escapeHTML(ownershipText)}</p>
        </div>

        <div class="drawer-section">
          <h3 class="drawer-section-title">Titulares originales lado a lado (${story.articles.length})</h3>
          <div class="compare-stack">${compareRows}</div>
        </div>
      </div>
    `;

    drawer.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeStoryDrawer() {
    const drawer = document.getElementById("story-drawer");
    if (drawer) drawer.hidden = true;
    document.body.style.overflow = "";
    state.activeStoryId = null;
  }

  /* ---------------- Bucle de afinado ("No me interesa") ---------------- */

  function dismissStory(storyId) {
    const story = (state.edition?.stories || []).find((s) => s.id === storyId);
    if (!story) return;
    const record = {
      id: story.id,
      headline: story.headline_es,
      plain_tldr: getPlainTldr(story),
      topic: story.topic,
      region: story.region,
      sources: (story.articles || []).map((a) => a.source_name),
      dismissed_at: new Date().toISOString(),
    };
    state.dismissedStories = [record, ...state.dismissedStories.filter((d) => d.id !== story.id)].slice(0, 120);
    saveJSON(STORAGE_KEYS.dismissed, state.dismissedStories);

    if (state.activeStoryId === storyId) closeStoryDrawer();
    renderPanorama();
    if (state.activeView === "blindspots") renderBlindspots();
    if (state.activeView === "diet") renderTuningSection();

    showToast("Oculta y registrada para afinar tu criterio.", () => {
      state.dismissedStories = state.dismissedStories.filter((d) => d.id !== storyId);
      saveJSON(STORAGE_KEYS.dismissed, state.dismissedStories);
      renderPanorama();
      if (state.activeView === "blindspots") renderBlindspots();
      if (state.activeView === "diet") renderTuningSection();
    });
  }

  function buildPreferencesJSON() {
    const base = state.preferencesConfig || {
      schema_version: "1.0",
      blocked_keywords: [],
      deprioritized_patterns: [],
      preferred_angles: [],
    };
    const mergedBlocks = Array.from(new Set([...(base.blocked_keywords || []), ...state.customBlocks]));
    return {
      schema_version: "1.0",
      updated_at: new Date().toISOString(),
      description: "Preferencias actualizadas desde good morning Nico! (bucle de afinado).",
      blocked_keywords: mergedBlocks,
      deprioritized_patterns: base.deprioritized_patterns || [],
      preferred_angles: base.preferred_angles || [],
      dismissed_examples: state.dismissedStories.map((d) => ({
        headline: d.headline,
        topic: d.topic,
        region: d.region,
        sources: d.sources,
      })),
    };
  }

  function renderTuningSection() {
    const blocksCount = document.getElementById("blocked-count");
    const blocksList = document.getElementById("custom-blocks-list");
    const disCount = document.getElementById("dismissed-count");
    const disList = document.getElementById("dismissed-list");

    if (blocksCount) blocksCount.textContent = `${state.customBlocks.length} ${state.customBlocks.length === 1 ? "regla" : "reglas"}`;
    if (blocksList) {
      if (!state.customBlocks.length) {
        blocksList.innerHTML = `<p class="diet-card-sub">Todavía no agregaste palabras clave a evitar.</p>`;
      } else {
        blocksList.innerHTML = state.customBlocks
          .map(
            (kw) => `
              <div class="dismissed-row">
                <span><strong>${escapeHTML(kw)}</strong></span>
                <button type="button" class="dismiss-link" data-remove-block="${escapeHTML(kw)}">Quitar</button>
              </div>
            `
          )
          .join("");
      }
    }

    if (disCount) disCount.textContent = `${state.dismissedStories.length} ${state.dismissedStories.length === 1 ? "descarte" : "descartes"}`;
    if (disList) {
      if (!state.dismissedStories.length) {
        disList.innerHTML = `<p class="diet-card-sub">Todavía no marcaste noticias como "No me interesa". Cuando lo hagas, se van a acumular acá para pasármelas o actualizar el motor.</p>`;
      } else {
        disList.innerHTML = state.dismissedStories
          .map(
            (d) => `
              <div class="dismissed-row">
                <div>
                  <div><strong>${escapeHTML(d.headline)}</strong></div>
                  <div class="meta-muted">${escapeHTML(getTopicLabel(d.topic))} · ${escapeHTML(getRegionLabel(d.region))} · ${escapeHTML((d.sources || []).join(", "))}</div>
                </div>
                <button type="button" class="text-action" data-restore-id="${escapeHTML(d.id)}">Restaurar</button>
              </div>
            `
          )
          .join("");
      }
    }
  }

  /* ---------------- Vista: Mi dieta y fuentes ---------------- */

  function renderMeters(rows) {
    if (!rows.length) {
      return `<p class="diet-card-sub">A medida que abras historias vas a ver acá tu balance real de lectura.</p>`;
    }
    return rows
      .map(
        (r) => `
          <div class="meter-row">
            <div class="meter-head">
              <span>${escapeHTML(r.label)}</span>
              <strong>${r.pct}%</strong>
            </div>
            <div class="meter-track">
              <div class="meter-fill ${r.cls || ""}" style="width:${r.pct}%"></div>
            </div>
          </div>
        `
      )
      .join("");
  }

  function renderDietView() {
    const hist = state.readHistory || [];
    const totalEl = document.getElementById("diet-total-reads");
    if (totalEl) totalEl.textContent = `${hist.length} ${hist.length === 1 ? "lectura" : "lecturas"}`;

    const polReads = hist.filter((h) => h.analysis_model === "political" && h.bias_breakdown);
    const polEl = document.getElementById("diet-political-chart");
    const alertEl = document.getElementById("diet-alert");

    if (polReads.length) {
      const sumL = polReads.reduce((a, r) => a + (r.bias_breakdown.left || 0), 0);
      const sumC = polReads.reduce((a, r) => a + (r.bias_breakdown.center || 0), 0);
      const sumR = polReads.reduce((a, r) => a + (r.bias_breakdown.right || 0), 0);
      const tot = sumL + sumC + sumR || 1;
      const pctL = Math.round((sumL / tot) * 100);
      const pctR = Math.round((sumR / tot) * 100);
      const pctC = Math.max(0, 100 - pctL - pctR);

      polEl.innerHTML = renderMeters([
        { label: "Izquierda / centro-izquierda", pct: pctL, cls: "is-left" },
        { label: "Centro", pct: pctC, cls: "is-center" },
        { label: "Derecha / centro-derecha", pct: pctR, cls: "is-right" },
      ]);

      if (polReads.length >= 4 && (pctL >= 65 || pctR >= 65)) {
        const dom = pctL >= 65 ? "izquierda / centro-izquierda" : "derecha / centro-derecha";
        alertEl.innerHTML = `<strong>Alerta de burbuja propia:</strong> el ${Math.max(pctL, pctR)}% de tu lectura política reciente viene de medios de ${dom}. Podés equilibrarla desde <strong>Puntos ciegos</strong>.`;
        alertEl.hidden = false;
      } else {
        alertEl.hidden = true;
      }
    } else {
      polEl.innerHTML = renderMeters([]);
      if (alertEl) alertEl.hidden = true;
    }

    const topicEl = document.getElementById("diet-topics-chart");
    if (hist.length) {
      const counts = {};
      hist.forEach((h) => { counts[h.topic] = (counts[h.topic] || 0) + 1; });
      topicEl.innerHTML = renderMeters(
        Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => ({ label: getTopicLabel(k), pct: Math.round((c / hist.length) * 100) }))
      );
    } else {
      topicEl.innerHTML = renderMeters([]);
    }

    const ownerEl = document.getElementById("diet-ownership-chart");
    const owners = hist.flatMap((h) => h.ownership_types || []);
    if (owners.length) {
      const counts = {};
      owners.forEach((o) => { counts[o] = (counts[o] || 0) + 1; });
      ownerEl.innerHTML = renderMeters(
        Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => ({ label: OWNERSHIP_LABELS[k] || k, pct: Math.round((c / owners.length) * 100) }))
      );
    } else {
      ownerEl.innerHTML = renderMeters([]);
    }

    const togglesEl = document.getElementById("topic-toggles");
    if (togglesEl) {
      togglesEl.innerHTML = (state.topicsConfig?.topics || [])
        .map((t) => {
          const checked = !state.hiddenTopics.includes(t.id);
          return `<label class="topic-toggle-item"><input type="checkbox" data-toggle-topic="${escapeHTML(t.id)}" ${checked ? "checked" : ""} /><span>${escapeHTML(t.label)}</span></label>`;
        })
        .join("");
    }

    const repoInput = document.getElementById("repo-url-input");
    if (repoInput && !repoInput.value) repoInput.value = state.repoUrl;

    renderTuningSection();
    renderSourcesDirectory();
  }

  function renderSourcesDirectory() {
    const select = document.getElementById("sources-topic-filter");
    const tbody = document.getElementById("sources-tbody");
    if (!tbody) return;

    if (select && select.options.length <= 1) {
      (state.topicsConfig?.topics || []).forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.label;
        select.appendChild(opt);
      });
    }

    const healthMap = {};
    (state.edition?.source_health || []).forEach((h) => { healthMap[h.id] = h; });

    const list = (state.sourcesConfig?.sources || state.edition?.source_health || []).filter((s) =>
      state.sourcesTopicFilter === "all" ? true : (s.topics || []).includes(state.sourcesTopicFilter)
    );

    tbody.innerHTML = list
      .map((s) => {
        const h = healthMap[s.id] || s;
        const st = h.status || "ok";
        const stCls = st === "ok" ? "rss-ok" : st === "empty" ? "rss-empty" : "rss-err";
        const stText = st === "ok" ? `Activo` : st === "empty" ? "Sin nuevas" : "Error";
        const modelText =
          s.model === "political"
            ? `${BIAS_LABELS[s.bias] || s.bias} · ${getRegionLabel(s.region)}`
            : `Disciplinar · ${getRegionLabel(s.region)} · PR ${s.pr_risk || "medio"}`;
        return `
          <tr>
            <td><strong>${escapeHTML(s.name)}</strong></td>
            <td>${escapeHTML((s.topics || []).map(getTopicLabel).join(", "))}</td>
            <td>${escapeHTML(modelText)}</td>
            <td>${escapeHTML(s.owner_detail || OWNERSHIP_LABELS[s.ownership_type] || "")}</td>
            <td>${escapeHTML(FACTUALITY_LABELS[s.factuality] || s.factuality || "")}</td>
            <td class="${stCls}">${escapeHTML(stText)}</td>
          </tr>
        `;
      })
      .join("");
  }

  /* ---------------- Eventos ---------------- */

  function toggleSaveStory(storyId) {
    if (state.savedIds.includes(storyId)) {
      state.savedIds = state.savedIds.filter((id) => id !== storyId);
      showToast("Quitada de Guardadas.");
    } else {
      state.savedIds = [storyId, ...state.savedIds];
      showToast("Guardada en este dispositivo.");
    }
    saveJSON(STORAGE_KEYS.saved, state.savedIds);
    renderPanorama();
    if (state.activeView === "blindspots") renderBlindspots();
    if (state.activeStoryId === storyId) {
      const btn = document.getElementById("drawer-save-btn");
      if (btn) btn.textContent = state.savedIds.includes(storyId) ? "Guardada" : "Guardar";
    }
  }

  function bindEvents() {
    document.getElementById("brand-home-btn")?.addEventListener("click", () => {
      state.activeTopic = "all";
      state.activeRegion = "all";
      state.searchQuery = "";
      state.onlyMultiSource = false;
      const s = document.getElementById("search-input");
      const m = document.getElementById("filter-multisource");
      const r = document.getElementById("region-select");
      if (s) s.value = "";
      if (m) m.checked = false;
      if (r) r.value = "all";
      switchView("panorama");
      renderPanorama();
    });

    document.querySelectorAll(".nav-link, .dock-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
    });

    document.getElementById("btn-theme-toggle")?.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "night" ? "day" : "night");
    });

    document.getElementById("btn-manual-refresh")?.addEventListener("click", async () => {
      if (state.repoUrl) {
        const clean = state.repoUrl.replace(/\/+$/, "");
        window.open(`${clean}/actions/workflows/update_edition.yml`, "_blank", "noopener,noreferrer");
        showToast("Abriendo GitHub Actions para actualizar la edición.");
      } else {
        await loadData();
        renderAll();
        showToast("Edición recargada. Vinculá tu repo en Mi dieta para actualizar desde el celular.");
      }
    });

    document.addEventListener("click", (e) => {
      const dismissBtn = e.target.closest("[data-dismiss-id]");
      if (dismissBtn) {
        e.stopPropagation();
        dismissStory(dismissBtn.getAttribute("data-dismiss-id"));
        return;
      }

      const restoreBtn = e.target.closest("[data-restore-id]");
      if (restoreBtn) {
        const id = restoreBtn.getAttribute("data-restore-id");
        state.dismissedStories = state.dismissedStories.filter((d) => d.id !== id);
        saveJSON(STORAGE_KEYS.dismissed, state.dismissedStories);
        renderTuningSection();
        renderPanorama();
        showToast("Historia restaurada.");
        return;
      }

      const removeBlockBtn = e.target.closest("[data-remove-block]");
      if (removeBlockBtn) {
        const kw = removeBlockBtn.getAttribute("data-remove-block");
        state.customBlocks = state.customBlocks.filter((x) => x !== kw);
        saveJSON(STORAGE_KEYS.customBlocks, state.customBlocks);
        renderTuningSection();
        renderPanorama();
        showToast("Regla eliminada.");
        return;
      }

      const saveBtn = e.target.closest("[data-save-id]");
      if (saveBtn) {
        e.stopPropagation();
        toggleSaveStory(saveBtn.getAttribute("data-save-id"));
        return;
      }

      const jumpBtn = e.target.closest("[data-jump-view]");
      if (jumpBtn) {
        switchView(jumpBtn.getAttribute("data-jump-view"));
        return;
      }

      const topicBtn = e.target.closest("[data-topic]");
      if (topicBtn) {
        state.activeTopic = topicBtn.getAttribute("data-topic");
        renderPanorama();
        return;
      }

      const bsBtn = e.target.closest("[data-bs]");
      if (bsBtn) {
        state.blindspotFilter = bsBtn.getAttribute("data-bs");
        document.querySelectorAll("[data-bs]").forEach((el) => el.classList.toggle("is-active", el === bsBtn));
        renderBlindspots();
        return;
      }

      const fcBtn = e.target.closest("[data-fc-scope]");
      if (fcBtn) {
        state.factcheckScope = fcBtn.getAttribute("data-fc-scope");
        document.querySelectorAll("[data-fc-scope]").forEach((el) => el.classList.toggle("is-active", el === fcBtn));
        renderFactchecks();
        return;
      }

      if (e.target.closest("a")) return;

      const openEl = e.target.closest("[data-open-id]");
      if (openEl) {
        openStoryDrawer(openEl.getAttribute("data-open-id"));
      }
    });

    document.getElementById("region-select")?.addEventListener("change", (e) => {
      state.activeRegion = e.target.value;
      renderPanorama();
    });

    document.getElementById("search-input")?.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderPanorama();
    });

    document.getElementById("filter-multisource")?.addEventListener("change", (e) => {
      state.onlyMultiSource = e.target.checked;
      renderPanorama();
    });

    document.getElementById("btn-reset-filters")?.addEventListener("click", () => {
      state.activeTopic = "all";
      state.activeRegion = "all";
      state.searchQuery = "";
      state.onlyMultiSource = false;
      const s = document.getElementById("search-input");
      const m = document.getElementById("filter-multisource");
      const r = document.getElementById("region-select");
      if (s) s.value = "";
      if (m) m.checked = false;
      if (r) r.value = "all";
      renderPanorama();
    });

    // Drawer
    document.getElementById("drawer-close-btn")?.addEventListener("click", closeStoryDrawer);
    document.getElementById("story-drawer")?.addEventListener("click", (e) => {
      if (e.target.id === "story-drawer") closeStoryDrawer();
    });
    document.getElementById("drawer-save-btn")?.addEventListener("click", () => {
      if (state.activeStoryId) toggleSaveStory(state.activeStoryId);
    });
    document.getElementById("drawer-dismiss-btn")?.addEventListener("click", () => {
      if (state.activeStoryId) dismissStory(state.activeStoryId);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.activeStoryId) closeStoryDrawer();
    });

    // Afinar criterio
    document.getElementById("btn-add-block")?.addEventListener("click", () => {
      const inp = document.getElementById("custom-block-input");
      const val = (inp?.value || "").trim();
      if (!val) return;
      if (!state.customBlocks.includes(val)) {
        state.customBlocks = [val, ...state.customBlocks];
        saveJSON(STORAGE_KEYS.customBlocks, state.customBlocks);
      }
      if (inp) inp.value = "";
      renderTuningSection();
      renderPanorama();
      showToast(`"${val}" agregado a tu filtro negativo.`);
    });

    document.getElementById("btn-copy-feedback")?.addEventListener("click", async () => {
      const lines = [
        "# Devoluciones de afinado — good morning Nico!",
        `Fecha: ${new Date().toLocaleDateString("es-AR")}`,
        "",
        "## Palabras o temas que quiero evitar",
        ...(state.customBlocks.length ? state.customBlocks.map((k) => `- ${k}`) : ["- (ninguno agregado todavía)"]),
        "",
        "## Historias que marqué como 'No me interesa'",
        ...(state.dismissedStories.length
          ? state.dismissedStories.map(
              (d) => `- [${getTopicLabel(d.topic)} / ${getRegionLabel(d.region)}] ${d.headline} (${(d.sources || []).join(", ")})`
            )
          : ["- (todavía no hay descartes)"]),
      ];
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        showToast("Devoluciones copiadas. Pegalas en el chat para afinar el motor.");
      } catch (_) {
        showToast("No se pudo acceder al portapapeles; usá Descargar preferences.json.");
      }
    });

    document.getElementById("btn-download-prefs")?.addEventListener("click", () => {
      const prefs = buildPreferencesJSON();
      const blob = new Blob([JSON.stringify(prefs, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "preferences.json";
      a.click();
      URL.revokeObjectURL(url);
      showToast("preferences.json descargado (reemplaza config/preferences.json).");
    });

    // Preferencias locales
    document.getElementById("topic-toggles")?.addEventListener("change", (e) => {
      const tid = e.target.getAttribute("data-toggle-topic");
      if (!tid) return;
      if (e.target.checked) {
        state.hiddenTopics = state.hiddenTopics.filter((x) => x !== tid);
      } else if (!state.hiddenTopics.includes(tid)) {
        state.hiddenTopics.push(tid);
      }
      saveJSON(STORAGE_KEYS.hiddenTopics, state.hiddenTopics);
      renderPanorama();
      showToast("Temas visibles actualizados.");
    });

    document.getElementById("btn-save-repo")?.addEventListener("click", () => {
      const val = (document.getElementById("repo-url-input")?.value || "").trim();
      state.repoUrl = val;
      localStorage.setItem(STORAGE_KEYS.repoUrl, val);
      showToast(val ? "Repositorio guardado." : "Repositorio quitado.");
    });

    document.getElementById("sources-topic-filter")?.addEventListener("change", (e) => {
      state.sourcesTopicFilter = e.target.value;
      renderSourcesDirectory();
    });

    document.getElementById("btn-export-diet")?.addEventListener("click", () => {
      const backup = {
        exported_at: new Date().toISOString(),
        savedIds: state.savedIds,
        readHistory: state.readHistory,
        hiddenTopics: state.hiddenTopics,
        dismissedStories: state.dismissedStories,
        customBlocks: state.customBlocks,
        repoUrl: state.repoUrl,
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `good-morning-nico-respaldo-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Respaldo descargado.");
    });

    document.getElementById("input-import-diet")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result || "{}"));
          if (Array.isArray(data.savedIds)) { state.savedIds = data.savedIds; saveJSON(STORAGE_KEYS.saved, state.savedIds); }
          if (Array.isArray(data.readHistory)) { state.readHistory = data.readHistory; saveJSON(STORAGE_KEYS.history, state.readHistory); }
          if (Array.isArray(data.hiddenTopics)) { state.hiddenTopics = data.hiddenTopics; saveJSON(STORAGE_KEYS.hiddenTopics, state.hiddenTopics); }
          if (Array.isArray(data.dismissedStories)) { state.dismissedStories = data.dismissedStories; saveJSON(STORAGE_KEYS.dismissed, state.dismissedStories); }
          if (Array.isArray(data.customBlocks)) { state.customBlocks = data.customBlocks; saveJSON(STORAGE_KEYS.customBlocks, state.customBlocks); }
          if (typeof data.repoUrl === "string") { state.repoUrl = data.repoUrl; localStorage.setItem(STORAGE_KEYS.repoUrl, state.repoUrl); }
          renderAll();
          showToast("Respaldo importado.");
        } catch (_) {
          showToast("Archivo JSON inválido.");
        }
      };
      reader.readAsText(file);
    });

    document.getElementById("btn-reset-diet")?.addEventListener("click", () => {
      state.readHistory = [];
      saveJSON(STORAGE_KEYS.history, []);
      renderDietView();
      showToast("Métricas reiniciadas.");
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      const btn = document.getElementById("btn-install-pwa");
      if (btn) btn.hidden = false;
    });

    document.getElementById("btn-install-pwa")?.addEventListener("click", async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      document.getElementById("btn-install-pwa").hidden = true;
    });
  }

  function renderAll() {
    renderHeader();
    renderPanorama();
    renderBlindspots();
    renderFactchecks();
    renderDietView();
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    const paramTheme = params.get("theme");
    applyTheme(paramTheme || localStorage.getItem(STORAGE_KEYS.theme) || "day");
    bindEvents();
    await loadData();
    renderAll();

    const paramTopic = params.get("topic");
    if (paramTopic) {
      state.activeTopic = paramTopic;
      renderPanorama();
    }
    const paramRegion = params.get("region");
    if (paramRegion) {
      state.activeRegion = paramRegion;
      const sel = document.getElementById("region-select");
      if (sel) sel.value = paramRegion;
      renderPanorama();
    }
    const paramView = params.get("view");
    if (paramView && ["panorama", "blindspots", "factchecks", "diet"].includes(paramView)) {
      switchView(paramView);
    }
    const paramStory = params.get("story");
    if (paramStory) {
      openStoryDrawer(paramStory);
    }

    if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
