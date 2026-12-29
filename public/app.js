/* ==========================================================================
   good morning Nico! — Cliente PWA editorial v3.0
   - 5 pestañas: Portada | Seguimiento | Puntos ciegos | Fake news AR/BA | Cuaderno y dieta
   - Progreso de lectura (Kagi/Readwise), Agenda abierta, Cruce del día
   - Seguimiento de doble capa (manual + memoria 30 días + watchlist.json)
   - Cuaderno de Recortes con 5 etiquetas, apunte de 1 línea y exportación .md
   - Contexto previo, Posturas en pugna, Citas textuales y Detector de gacetilla
   ========================================================================== */

(function () {
  "use strict";

  const STORAGE_KEYS = {
    theme: "gmnico_theme_v2",
    saved: "gmnico_saved_v2",
    clippings: "gmnico_clippings_v1",
    followed: "gmnico_followed_v1",
    readIds: "gmnico_read_ids_v1",
    history: "gmnico_history_v2",
    hiddenTopics: "gmnico_hidden_topics_v2",
    repoUrl: "gmnico_repo_url_v2",
    dismissed: "gmnico_dismissed_v1",
    customBlocks: "gmnico_custom_blocks_v1",
  };

  const NOTEBOOK_TAGS = [
    "Proyecto / obra",
    "Cátedra / ensayo",
    "Estrategia / prensa",
    "Política / contexto",
    "Referencia visual",
  ];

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

  const STOPWORDS_ES = new Set([
    "para", "como", "sobre", "tras", "entre", "desde", "hasta", "pero", "este", "esta",
    "estos", "estas", "todo", "toda", "todos", "todas", "porque", "donde", "cuando",
    "quien", "ante", "bajo", "contra", "hacia", "segun", "según", "luego", "antes",
    "ahora", "tiene", "tienen", "puede", "pueden", "nuevo", "nueva", "nuevos", "nuevas",
    "argentina", "buenos", "aires", "gobierno", "mundo", "historia", "sobre", "medios",
  ]);

  const state = {
    edition: null,
    factchecks: null,
    historyIndex: null,
    topicsConfig: null,
    sourcesConfig: null,
    preferencesConfig: null,
    activeView: "panorama",
    activeTopic: "all",
    activeRegion: "all",
    searchQuery: "",
    onlyMultiSource: false,
    hideRead: false,
    blindspotFilter: "all",
    factcheckScope: "all",
    sourcesTopicFilter: "all",
    notebookTagFilter: "all",
    activeStoryId: null,
    savedIds: loadJSON(STORAGE_KEYS.saved, []),
    clippings: loadJSON(STORAGE_KEYS.clippings, []),
    followedThreads: loadJSON(STORAGE_KEYS.followed, []),
    readIds: loadJSON(STORAGE_KEYS.readIds, []),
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

  function formatShortDate(iso) {
    if (!iso) return "";
    const date = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
    if (Number.isNaN(date.getTime())) return iso;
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

  function extractKeywords(text) {
    return Array.from(
      new Set(
        String(text || "")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !STOPWORDS_ES.has(w))
      )
    ).slice(0, 10);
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

  function isStorySaved(storyId) {
    return state.clippings.some((c) => c.id === storyId) || state.savedIds.includes(storyId);
  }

  function getClipping(storyId) {
    return state.clippings.find((c) => c.id === storyId) || null;
  }

  function isStoryFollowed(storyId) {
    return state.followedThreads.some((f) => f.id === storyId);
  }

  function isStoryRead(storyId) {
    return state.readIds.includes(storyId);
  }

  function isPrReplica(story) {
    const v = String(story.pr_originality?.verdict || "").toLowerCase();
    return v.includes("gacetilla");
  }

  function syncLegacySavedToClippings() {
    if (!state.savedIds.length || !state.edition?.stories?.length) return;
    let changed = false;
    state.savedIds.forEach((sid) => {
      if (!state.clippings.some((c) => c.id === sid)) {
        const story = state.edition.stories.find((s) => s.id === sid);
        if (story) {
          state.clippings.unshift({
            id: story.id,
            headline: story.headline_es || story.articles?.[0]?.original_title || "",
            topic: story.topic,
            subtopic: story.subtopic || "",
            region: story.region || "",
            url: story.articles?.[0]?.url || "",
            sources: (story.articles || []).map((a) => a.source_name),
            key_points: story.key_points || [],
            tag: NOTEBOOK_TAGS[0],
            note: "",
            saved_at: new Date().toISOString(),
          });
          changed = true;
        }
      }
    });
    if (changed) saveJSON(STORAGE_KEYS.clippings, state.clippings);
  }

  /* ---------------- Carga de datos ---------------- */

  async function loadData() {
    if (window.location.protocol !== "file:") {
      try {
        const [edRes, fcRes, hiRes] = await Promise.all([
          fetch("./data/edition.json", { cache: "no-store" }),
          fetch("./data/factchecks.json", { cache: "no-store" }),
          fetch("./data/history_index.json", { cache: "no-store" }).catch(() => null),
        ]);
        if (edRes.ok && fcRes.ok) {
          state.edition = await edRes.json();
          state.factchecks = await fcRes.json();
        }
        if (hiRes && hiRes.ok) {
          state.historyIndex = await hiRes.json();
        }
      } catch (_) {}
    }

    if (window.CRITERIO_BOOTSTRAP) {
      if (!state.edition) state.edition = window.CRITERIO_BOOTSTRAP.edition;
      if (!state.factchecks) state.factchecks = window.CRITERIO_BOOTSTRAP.factchecks;
      if (!state.historyIndex) state.historyIndex = window.CRITERIO_BOOTSTRAP.history_index || { entries: [] };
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

    syncLegacySavedToClippings();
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
      footerInfo.textContent = `${ed.stats.sources_active} fuentes en 6 regiones · Actualizado ${ed.edition_time_ar || ""} · RSS + Gemini + IFCN`;
    }
  }

  function renderReadingProgress() {
    const visible = (state.edition?.stories || []).filter(
      (s) => !state.hiddenTopics.includes(s.topic) && !isStoryDismissed(s)
    );
    const total = visible.length;
    const readCount = visible.filter((s) => isStoryRead(s.id)).length;
    const pct = total ? Math.round((readCount / total) * 100) : 0;
    const txt = document.getElementById("reading-progress-text");
    const fill = document.getElementById("reading-progress-fill");
    if (txt) {
      txt.textContent =
        total && readCount === total
          ? `Edición completada (${readCount} / ${total} leídas)`
          : `Leídas ${readCount} / ${total} en esta edición`;
    }
    if (fill) fill.style.width = `${pct}%`;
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
    if (viewName === "tracking") renderTrackingView();
    if (viewName === "diet") renderDietView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ---------------- Componentes editoriales ---------------- */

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

  function renderBadgesHTML(story) {
    const extras = [];
    if (story.thread_day_span && story.thread_day_span >= 2) {
      extras.push(`<span class="kicker-evolving">· Seguimiento Día ${story.thread_day_span}</span>`);
    }
    if (isPrReplica(story)) {
      extras.push(`<span class="kicker-pr-warn">· Posible gacetilla</span>`);
    }
    return extras.join(" ");
  }

  function renderCardActionsHTML(story) {
    const saved = isStorySaved(story.id);
    const followed = isStoryFollowed(story.id);
    return `
      <div class="card-micro-actions">
        <button type="button" class="follow-link ${followed ? "is-following" : ""}" data-follow-id="${escapeHTML(story.id)}">
          ${followed ? "Siguiendo" : "Seguir"}
        </button>
        <button type="button" class="save-link ${saved ? "is-saved" : ""}" data-save-id="${escapeHTML(story.id)}">
          ${saved ? "Guardada" : "Guardar"}
        </button>
        <button type="button" class="dismiss-link" data-dismiss-id="${escapeHTML(story.id)}">No me interesa</button>
      </div>
    `;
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
    const pr = story.pr_originality?.verdict || l.pr_vs_critique || "Cobertura informativa";
    const hype = l.hype_vs_evidence || "Equilibrado";
    const primary = l.primary_source || "Mixto";
    const low = pr.toLowerCase();
    const dotCls =
      low.includes("crítica") || low.includes("reporteo")
        ? "dot-good"
        : low.includes("gacetilla") || low.includes("pr") || low.includes("comunicado")
        ? "dot-warn"
        : "dot-neutral";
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

  function renderLeadStoryHTML(story) {
    const sources = (story.articles || []).map((a) => a.source_name).join(", ");
    const regionStr = story.region ? ` · ${getRegionLabel(story.region)}` : "";
    const readCls = isStoryRead(story.id) ? "story-is-read" : "";
    return `
      <article class="lead-story ${readCls}" data-open-id="${escapeHTML(story.id)}">
        ${renderPhotoHTML(story, "media-16x10")}
        <div class="story-meta-line">
          <div>
            <span class="kicker-topic">${escapeHTML(formatTopicKicker(story))}</span>
            ${renderBadgesHTML(story)}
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
    const readCls = isStoryRead(story.id) ? "story-is-read" : "";
    const followed = isStoryFollowed(story.id);
    return `
      <article class="rail-item ${readCls}" data-open-id="${escapeHTML(story.id)}">
        <div class="rail-copy">
          <div class="rail-meta">
            <span class="${story.is_blindspot ? "kicker-blindspot" : "kicker-topic"}">${escapeHTML(formatTopicKicker(story))}</span>
            ${renderBadgesHTML(story)}
            <span class="meta-sep">·</span>
            <span>${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}${escapeHTML(regionStr)}</span>
          </div>
          <h2 class="rail-headline">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h2>
          ${renderTldrHTML(story)}
          ${renderSignalHTML(story, true)}
          <div class="card-micro-actions" style="margin-top:8px;">
            <button type="button" class="follow-link ${followed ? "is-following" : ""}" data-follow-id="${escapeHTML(story.id)}">${followed ? "Siguiendo" : "Seguir"}</button>
            <button type="button" class="dismiss-link" data-dismiss-id="${escapeHTML(story.id)}">No me interesa</button>
          </div>
        </div>
        ${renderPhotoHTML(story, "media-thumb")}
      </article>
    `;
  }

  function renderMagItemHTML(story, showBlindspotNote) {
    const regionStr = story.region ? ` · ${getRegionLabel(story.region)}` : "";
    const readCls = isStoryRead(story.id) ? "story-is-read" : "";
    return `
      <article class="mag-item ${readCls}" data-open-id="${escapeHTML(story.id)}">
        ${renderPhotoHTML(story, "media-4x3")}
        <div class="story-meta-line">
          <div>
            <span class="${story.is_blindspot ? "kicker-blindspot" : "kicker-topic"}">${escapeHTML(formatTopicKicker(story))}${story.is_blindspot ? " · Punto ciego" : ""}</span>
            ${renderBadgesHTML(story)}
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

  function renderAgendaBandHTML() {
    const items = state.edition?.agenda_items || [];
    if (!items.length) return "";
    return `
      <section class="agenda-band" aria-label="Agenda abierta de concursos y muestras">
        <div class="container">
          <div class="block-head">
            <h2 class="block-title">Agenda abierta: concursos, bienales y muestras</h2>
            <span class="meta-muted">Convocatorias globales y circuito CABA · Fechas verificadas en origen</span>
          </div>
          <div class="agenda-grid">
            ${items
              .map(
                (it) => `
                  <article class="agenda-card">
                    <div>
                      <div class="agenda-meta">
                        <span class="agenda-kind">${escapeHTML(it.kind || "Convocatoria")}</span>
                        <span>${escapeHTML(it.location || "")}</span>
                      </div>
                      <h3 class="agenda-title" style="margin-top:8px;">${escapeHTML(it.title)}</h3>
                    </div>
                    <div class="agenda-foot">
                      <span class="agenda-deadline">${escapeHTML(it.deadline_text || "Ver fecha en el sitio")}</span>
                      <a class="compare-link" href="${escapeHTML(it.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(it.source_name || "Abrir")}</a>
                    </div>
                  </article>
                `
              )
              .join("")}
          </div>
        </div>
      </section>
    `;
  }

  function renderCrossConnectionBandHTML() {
    const cc = state.edition?.cross_connection;
    if (!cc || !cc.title || !cc.synthesis) return "";
    const linkedStories = (cc.story_ids || [])
      .map((sid) => (state.edition?.stories || []).find((s) => s.id === sid))
      .filter(Boolean);
    return `
      <section class="cross-band" aria-label="Cruce interdisciplinar del día">
        <div class="container">
          <div class="cross-card">
            <span class="cross-eyebrow">Cruce del día · Puentes entre disciplinas</span>
            <h2 class="cross-title">${escapeHTML(cc.title)}</h2>
            <p class="cross-prose">${escapeHTML(cc.synthesis)}</p>
            ${
              linkedStories.length
                ? `
              <div class="cross-chips">
                ${linkedStories
                  .map(
                    (st) => `
                      <button type="button" class="cross-chip" data-open-id="${escapeHTML(st.id)}">
                        <strong>${escapeHTML(getTopicLabel(st.topic))}:</strong> ${escapeHTML(st.headline_es)}
                      </button>
                    `
                  )
                  .join("")}
              </div>
            `
                : ""
            }
          </div>
        </div>
      </section>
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
          <article class="longform-card ${isStoryRead(story.id) ? "story-is-read" : ""}" data-open-id="${escapeHTML(story.id)}">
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
    const savedCount = state.clippings.length;
    const tabs = [
      { id: "all", label: "Todo" },
      ...topics.map((t) => ({ id: t.id, label: t.label })),
      { id: "saved", label: savedCount ? `Recortes (${savedCount})` : "Recortes" },
    ];
    strip.innerHTML = tabs
      .map(
        (t) => `<button type="button" class="topic-tab ${state.activeTopic === t.id ? "is-active" : ""}" data-topic="${escapeHTML(t.id)}">${escapeHTML(t.label)}</button>`
      )
      .join("");
  }

  function renderPanorama() {
    renderTopicStrip();
    renderReadingProgress();
    const container = document.getElementById("panorama-content");
    const empty = document.getElementById("stories-empty");
    if (!container || !empty) return;

    let stories = (state.edition?.stories || []).filter(
      (s) => !state.hiddenTopics.includes(s.topic) && !isStoryDismissed(s)
    );

    if (state.activeTopic === "saved") {
      stories = stories.filter((s) => isStorySaved(s.id));
    } else if (state.activeTopic !== "all") {
      stories = stories.filter((s) => s.topic === state.activeTopic);
    }

    if (state.activeRegion !== "all") {
      stories = stories.filter((s) => s.region === state.activeRegion);
    }

    if (state.onlyMultiSource) {
      stories = stories.filter((s) => s.source_count >= 2);
    }

    if (state.hideRead) {
      stories = stories.filter((s) => !isStoryRead(s.id));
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
      !state.onlyMultiSource &&
      !state.hideRead;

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

        ${renderAgendaBandHTML()}

        ${renderCrossConnectionBandHTML()}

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
    if (state.activeTopic === "saved") titleParts.push("Recortes en esta edición");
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
        <article class="topic-lead ${isStoryRead(first.id) ? "story-is-read" : ""}" data-open-id="${escapeHTML(first.id)}">
          ${renderPhotoHTML(first, "media-16x10")}
          <div>
            <div class="story-meta-line" style="margin-top:0">
              <div>
                <span class="kicker-topic">${escapeHTML(formatTopicKicker(first))}</span>
                ${renderBadgesHTML(first)}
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

  /* ---------------- Vista: Seguimiento de hilos ---------------- */

  function findMatchesForFollowedThread(thread) {
    const kws = thread.keywords && thread.keywords.length ? thread.keywords : extractKeywords(thread.headline);
    const todayMatches = (state.edition?.stories || []).filter((s) => {
      if (s.id === thread.id) return true;
      const hay = `${s.headline_es} ${s.plain_tldr || ""} ${s.summary_neutral || ""}`.toLowerCase();
      const hits = kws.filter((k) => hay.includes(k)).length;
      return hits >= 2;
    });

    const historyMatches = (state.historyIndex?.entries || [])
      .filter((h) => {
        if (h.id === thread.id) return true;
        const hay = `${h.headline || ""} ${h.tldr || ""}`.toLowerCase();
        const hits = kws.filter((k) => hay.includes(k)).length;
        return hits >= 2;
      })
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .slice(0, 5);

    return { todayMatches, historyMatches };
  }

  function renderTrackingView() {
    const manualList = document.getElementById("manual-tracking-list");
    const manualCount = document.getElementById("manual-tracking-count");
    const autoList = document.getElementById("auto-tracking-list");
    const autoCount = document.getElementById("auto-tracking-count");
    if (!manualList || !autoList) return;

    if (manualCount) {
      const n = state.followedThreads.length;
      manualCount.textContent = `${n} ${n === 1 ? "hilo marcado" : "hilos marcados"}`;
    }

    if (!state.followedThreads.length) {
      manualList.innerHTML = `
        <div class="tracking-card" style="grid-column:1 / -1;">
          <p class="drawer-prose">Todavía no marcaste ningún hilo con <strong>Seguir</strong> / <strong>Hacer seguimiento</strong>. Tocá ese botón en cualquier historia de portada o dentro del lector para vigilar cómo evoluciona en los próximos 30 días.</p>
        </div>
      `;
    } else {
      manualList.innerHTML = state.followedThreads
        .map((th) => {
          const { todayMatches, historyMatches } = findMatchesForFollowedThread(th);
          const latestToday = todayMatches[0] || null;
          const hasUpdate = Boolean(latestToday);
          return `
            <article class="tracking-card">
              <div class="tracking-card-head">
                <span class="kicker-topic">${escapeHTML(getTopicLabel(th.topic))}${th.subtopic ? ` · ${escapeHTML(th.subtopic)}` : ""}</span>
                <span class="${hasUpdate ? "tracking-status-live" : "tracking-status-quiet"}">
                  ${hasUpdate ? "Presente / con novedad hoy" : `Sin novedades desde ${escapeHTML(formatShortDate(th.followed_at))}`}
                </span>
              </div>
              <h3 class="tracking-headline">${escapeHTML(th.headline)}</h3>
              ${
                latestToday && latestToday.thread_update_note
                  ? `<p class="drawer-prose"><strong>Qué cambió hoy:</strong> ${escapeHTML(latestToday.thread_update_note)}</p>`
                  : ""
              }
              ${
                historyMatches.length
                  ? `
                <ul class="timeline-list">
                  ${historyMatches
                    .map(
                      (h) => `
                        <li class="timeline-item">
                          <span class="timeline-date">${escapeHTML(formatShortDate(h.date))}</span>
                          <span>${escapeHTML(h.headline)}</span>
                        </li>
                      `
                    )
                    .join("")}
                </ul>
              `
                  : `<p class="meta-muted">Guardado el ${escapeHTML(formatShortDate(th.followed_at))}. En cada corrida futura cruzaremos nuevas notas contra este hilo.</p>`
              }
              <div class="story-foot-actions" style="margin-top:auto;">
                ${
                  latestToday
                    ? `<button type="button" class="text-action" data-open-id="${escapeHTML(latestToday.id)}">Abrir edición de hoy</button>`
                    : `<a class="compare-link" href="${escapeHTML(th.url || "#")}" target="_blank" rel="noopener noreferrer">Abrir enlace original</a>`
                }
                <button type="button" class="dismiss-link" data-unfollow-id="${escapeHTML(th.id)}">Dejar de seguir</button>
              </div>
            </article>
          `;
        })
        .join("");
    }

    const evolving = (state.edition?.stories || []).filter((s) => Array.isArray(s.timeline) && s.timeline.length > 0);
    if (autoCount) {
      autoCount.textContent = `${evolving.length} ${evolving.length === 1 ? "proceso enlazado hoy" : "procesos enlazados hoy"}`;
    }

    if (!evolving.length) {
      const memCount = (state.historyIndex?.entries || []).length;
      autoList.innerHTML = `
        <div class="tracking-card" style="grid-column:1 / -1;">
          <p class="drawer-prose">La memoria longitudinal de 30 días tiene <strong>${memCount}</strong> historias archivadas. Cuando una edición futura retome un conflicto, proyecto, ley o debate previo, aparecerá automáticamente acá con su línea de tiempo y qué cambió ese día.</p>
        </div>
      `;
    } else {
      autoList.innerHTML = evolving
        .map(
          (st) => `
            <article class="tracking-card">
              <div class="tracking-card-head">
                <span class="kicker-evolving">${escapeHTML(st.thread_label || getTopicLabel(st.topic))} · Día ${st.thread_day_span}</span>
                <span class="meta-muted">${escapeHTML(getRegionLabel(st.region))}</span>
              </div>
              <h3 class="tracking-headline">${escapeHTML(st.headline_es)}</h3>
              ${st.thread_update_note ? `<p class="drawer-prose"><strong>Qué cambió hoy:</strong> ${escapeHTML(st.thread_update_note)}</p>` : ""}
              <ul class="timeline-list">
                ${(st.timeline || [])
                  .map(
                    (m) => `
                      <li class="timeline-item">
                        <span class="timeline-date">${escapeHTML(formatShortDate(m.date))}</span>
                        <span>${escapeHTML(m.headline)}</span>
                      </li>
                    `
                  )
                  .join("")}
              </ul>
              <div class="story-foot-actions" style="margin-top:auto;">
                <button type="button" class="text-action" data-open-id="${escapeHTML(st.id)}">Abrir comparador</button>
                <button type="button" class="follow-link ${isStoryFollowed(st.id) ? "is-following" : ""}" data-follow-id="${escapeHTML(st.id)}">
                  ${isStoryFollowed(st.id) ? "En Mis seguimientos" : "Fijar en Mis seguimientos"}
                </button>
              </div>
            </article>
          `
        )
        .join("");
    }
  }

  /* ---------------- Vista: Puntos ciegos ---------------- */

  function renderBlindspots() {
    const grid = document.getElementById("blindspots-grid");
    const empty = document.getElementById("blindspots-empty");
    if (!grid || !empty) return;

    let stories = (state.edition?.stories || []).filter((s) => !isStoryDismissed(s));
    if (state.blindspotFilter === "pr_replica") {
      stories = stories.filter((s) => isPrReplica(s));
    } else if (state.blindspotFilter === "all") {
      stories = stories.filter((s) => s.is_blindspot || isPrReplica(s));
    } else {
      stories = stories.filter((s) => s.is_blindspot && s.blindspot_side === state.blindspotFilter);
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

  /* ---------------- Lector Comparativo (Drawer v3) ---------------- */

  function markStoryRead(story) {
    if (!state.readIds.includes(story.id)) {
      state.readIds = [story.id, ...state.readIds].slice(0, 400);
      saveJSON(STORAGE_KEYS.readIds, state.readIds);
    }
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
    renderReadingProgress();
  }

  function renderDrawerNotebookStrip(storyId) {
    const clip = getClipping(storyId);
    if (!clip) return "";
    return `
      <div class="drawer-notebook-strip" id="drawer-notebook-strip">
        <div class="compare-source-bar">
          <strong>Guardada en tu Cuaderno de Recortes</strong>
          <span class="meta-muted">Se guarda al instante</span>
        </div>
        <div class="drawer-notebook-row">
          <select class="select-clean" id="drawer-clip-tag" data-clip-tag-id="${escapeHTML(storyId)}" aria-label="Etiqueta del recorte">
            ${NOTEBOOK_TAGS.map((t) => `<option value="${escapeHTML(t)}" ${clip.tag === t ? "selected" : ""}>${escapeHTML(t)}</option>`).join("")}
          </select>
          <input type="text" class="notebook-note-input" id="drawer-clip-note" data-clip-note-id="${escapeHTML(storyId)}" value="${escapeHTML(clip.note || "")}" placeholder="Dejá tu reflexión o apunte en 1 línea..." style="flex:1; min-width:220px;" />
        </div>
      </div>
    `;
  }

  function openStoryDrawer(storyId) {
    const story = (state.edition?.stories || []).find((s) => s.id === storyId);
    if (!story) return;
    state.activeStoryId = storyId;
    markStoryRead(story);

    const drawer = document.getElementById("story-drawer");
    const tagEl = document.getElementById("drawer-topic-tag");
    const saveBtn = document.getElementById("drawer-save-btn");
    const followBtn = document.getElementById("drawer-follow-btn");
    const body = document.getElementById("drawer-body");

    if (tagEl) {
      tagEl.textContent = `${formatTopicKicker(story)} · ${getRegionLabel(story.region)} · ${story.source_count} ${story.source_count === 1 ? "fuente" : "fuentes"}`;
    }
    if (saveBtn) saveBtn.textContent = isStorySaved(story.id) ? "Guardada" : "Guardar";
    if (followBtn) followBtn.textContent = isStoryFollowed(story.id) ? "Siguiendo" : "Hacer seguimiento";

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
      const prOrig = story.pr_originality;
      const prRow = prOrig && prOrig.verdict
        ? `<div class="pr-badge-row ${isPrReplica(story) ? "is-replica" : ""}"><strong>Radar de originalidad: ${escapeHTML(prOrig.verdict)}</strong>${prOrig.reason ? ` — ${escapeHTML(prOrig.reason)}` : ""}</div>`
        : "";
      biasSection = `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Lentes disciplinares y detector de gacetilla</h3>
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
          ${prRow}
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

    const timelineSection =
      Array.isArray(story.timeline) && story.timeline.length
        ? `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Evolución del hilo (${escapeHTML(story.thread_label || "Seguimiento")} · Día ${story.thread_day_span})</h3>
          ${story.thread_update_note ? `<p class="drawer-prose" style="margin-bottom:10px;"><strong>Qué cambió hoy:</strong> ${escapeHTML(story.thread_update_note)}</p>` : ""}
          <ul class="timeline-list">
            ${story.timeline
              .map(
                (m) => `
                  <li class="timeline-item">
                    <span class="timeline-date">${escapeHTML(formatShortDate(m.date))}</span>
                    <span>${escapeHTML(m.headline)}</span>
                  </li>
                `
              )
              .join("")}
          </ul>
        </div>
      `
        : "";

    const contextSection = story.historical_context
      ? `
        <div class="drawer-section">
          <h3 class="drawer-section-title">De dónde viene esto (contexto previo)</h3>
          <div class="context-box">${escapeHTML(story.historical_context)}</div>
        </div>
      `
      : "";

    const opposingViews = Array.isArray(story.opposing_views) ? story.opposing_views.filter((v) => v && v.label && v.argument) : [];
    const opposingSection = opposingViews.length
      ? `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Posturas en pugna</h3>
          <div class="opposing-grid">
            ${opposingViews
              .map(
                (ov) => `
                  <div class="opposing-card">
                    <span class="opposing-label">${escapeHTML(ov.label)}</span>
                    <p class="opposing-arg">${escapeHTML(ov.argument)}</p>
                  </div>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

    const quotes = Array.isArray(story.key_quotes) ? story.key_quotes.filter((q) => q && q.quote && q.speaker) : [];
    const quotesSection = quotes.length
      ? `
        <div class="drawer-section">
          <h3 class="drawer-section-title">Citas textuales verificadas</h3>
          <div class="quote-stack">
            ${quotes
              .map(
                (q) => `
                  <blockquote class="quote-card">
                    <p class="quote-text">“${escapeHTML(q.quote)}”</p>
                    <footer class="quote-speaker">— ${escapeHTML(q.speaker)}</footer>
                  </blockquote>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

    body.innerHTML = `
      ${photoBlock}
      <div class="drawer-inner">
        <h2 class="drawer-headline" id="drawer-title">${escapeHTML(story.headline_es || story.articles?.[0]?.original_title)}</h2>
        ${renderTldrHTML(story)}
        <div id="drawer-notebook-slot">${renderDrawerNotebookStrip(story.id)}</div>
        ${story.is_blindspot && story.blindspot_reason ? `<div class="blindspot-note">${escapeHTML(story.blindspot_reason)}</div>` : ""}

        <div class="drawer-section">
          <h3 class="drawer-section-title">Síntesis factual</h3>
          <p class="drawer-prose">${escapeHTML(story.summary_neutral || "")}</p>
        </div>

        ${keyPointsSection}
        ${timelineSection}
        ${contextSection}
        ${opposingSection}
        ${quotesSection}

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
    renderPanorama();
  }

  function closeStoryDrawer() {
    const drawer = document.getElementById("story-drawer");
    if (drawer) drawer.hidden = true;
    document.body.style.overflow = "";
    state.activeStoryId = null;
  }

  /* ---------------- Acciones: Guardar (Cuaderno), Seguir, Descartar ---------------- */

  function toggleSaveStory(storyId) {
    const existing = getClipping(storyId);
    if (existing) {
      state.clippings = state.clippings.filter((c) => c.id !== storyId);
      state.savedIds = state.savedIds.filter((id) => id !== storyId);
      showToast("Quitada del Cuaderno de Recortes.");
    } else {
      const story = (state.edition?.stories || []).find((s) => s.id === storyId);
      if (story) {
        const defaultTag =
          story.topic === "arquitectura"
            ? "Proyecto / obra"
            : story.topic === "filosofia"
            ? "Cátedra / ensayo"
            : story.topic === "diseno"
            ? "Referencia visual"
            : story.topic === "ia"
            ? "Estrategia / prensa"
            : "Política / contexto";
        state.clippings = [
          {
            id: story.id,
            headline: story.headline_es || story.articles?.[0]?.original_title || "",
            topic: story.topic,
            subtopic: story.subtopic || "",
            region: story.region || "",
            url: story.articles?.[0]?.url || "",
            sources: (story.articles || []).map((a) => a.source_name),
            key_points: story.key_points || [],
            tag: defaultTag,
            note: "",
            saved_at: new Date().toISOString(),
          },
          ...state.clippings.filter((c) => c.id !== story.id),
        ];
      }
      if (!state.savedIds.includes(storyId)) state.savedIds = [storyId, ...state.savedIds];
      showToast("Guardada en Cuaderno. Podés sumar tu apunte de 1 línea.");
    }
    saveJSON(STORAGE_KEYS.clippings, state.clippings);
    saveJSON(STORAGE_KEYS.saved, state.savedIds);

    renderPanorama();
    if (state.activeView === "blindspots") renderBlindspots();
    if (state.activeView === "diet") renderNotebookSection();
    if (state.activeStoryId === storyId) {
      const btn = document.getElementById("drawer-save-btn");
      if (btn) btn.textContent = isStorySaved(storyId) ? "Guardada" : "Guardar";
      const slot = document.getElementById("drawer-notebook-slot");
      if (slot) slot.innerHTML = renderDrawerNotebookStrip(storyId);
    }
  }

  function updateClipping(storyId, patch) {
    state.clippings = state.clippings.map((c) => (c.id === storyId ? { ...c, ...patch } : c));
    saveJSON(STORAGE_KEYS.clippings, state.clippings);
    if (state.activeView === "diet") renderNotebookSection();
  }

  function toggleFollowStory(storyId) {
    if (isStoryFollowed(storyId)) {
      state.followedThreads = state.followedThreads.filter((f) => f.id !== storyId);
      showToast("Quitada de Seguimiento.");
    } else {
      const story = (state.edition?.stories || []).find((s) => s.id === storyId);
      if (!story) return;
      state.followedThreads = [
        {
          id: story.id,
          headline: story.headline_es || story.articles?.[0]?.original_title || "",
          topic: story.topic,
          subtopic: story.subtopic || "",
          region: story.region || "",
          url: story.articles?.[0]?.url || "",
          sources: (story.articles || []).map((a) => a.source_name),
          keywords: extractKeywords(`${story.headline_es} ${story.plain_tldr || ""} ${story.subtopic || ""}`),
          followed_at: new Date().toISOString(),
        },
        ...state.followedThreads.filter((f) => f.id !== story.id),
      ].slice(0, 60);
      showToast("Agregada a 'Hacer seguimiento'.");
    }
    saveJSON(STORAGE_KEYS.followed, state.followedThreads);
    renderPanorama();
    if (state.activeView === "tracking") renderTrackingView();
    if (state.activeView === "blindspots") renderBlindspots();
    if (state.activeStoryId === storyId) {
      const btn = document.getElementById("drawer-follow-btn");
      if (btn) btn.textContent = isStoryFollowed(storyId) ? "Siguiendo" : "Hacer seguimiento";
    }
  }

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

  /* ---------------- Cuaderno de Recortes (en Cuaderno y dieta) ---------------- */

  function buildNotebookMarkdown() {
    const dateStr = new Date().toLocaleDateString("es-AR");
    const lines = [`# Cuaderno de Recortes — good morning Nico!`, `Exportado: ${dateStr}`, ""];
    if (!state.clippings.length) {
      lines.push("Todavía no hay recortes guardados.");
      return lines.join("\n");
    }

    const groups = {};
    state.clippings.forEach((c) => {
      const tag = c.tag || "Sin etiqueta";
      groups[tag] = groups[tag] || [];
      groups[tag].push(c);
    });

    Object.entries(groups).forEach(([tag, list]) => {
      lines.push(`## ${tag} (${list.length})`, "");
      list.forEach((c) => {
        lines.push(`### ${c.headline}`);
        lines.push(`- **Tema:** ${getTopicLabel(c.topic)}${c.subtopic ? ` · ${c.subtopic}` : ""} | **Fecha:** ${formatShortDate(c.saved_at)}`);
        if (c.note && c.note.trim()) {
          lines.push(`- **Apunte:** ${c.note.trim()}`);
        }
        if (c.url) {
          lines.push(`- **Fuente:** ${(c.sources || []).join(", ") || "Enlace"} — ${c.url}`);
        }
        if (Array.isArray(c.key_points) && c.key_points.length) {
          c.key_points.forEach((kp) => lines.push(`  - ${kp}`));
        }
        lines.push("");
      });
    });
    return lines.join("\n");
  }

  function renderNotebookSection() {
    const countEl = document.getElementById("notebook-count-line");
    const pillsEl = document.getElementById("notebook-tag-filters");
    const listEl = document.getElementById("notebook-list");
    if (!pillsEl || !listEl) return;

    if (countEl) {
      const n = state.clippings.length;
      countEl.textContent = `${n} ${n === 1 ? "recorte guardado" : "recortes guardados"} en este dispositivo.`;
    }

    const pills = [{ id: "all", label: `Todas (${state.clippings.length})` }].concat(
      NOTEBOOK_TAGS.map((t) => ({
        id: t,
        label: `${t} (${state.clippings.filter((c) => c.tag === t).length})`,
      }))
    );
    pillsEl.innerHTML = pills
      .map(
        (p) => `<button type="button" class="tag-pill ${state.notebookTagFilter === p.id ? "is-active" : ""}" data-nb-tag="${escapeHTML(p.id)}">${escapeHTML(p.label)}</button>`
      )
      .join("");

    const filtered =
      state.notebookTagFilter === "all"
        ? state.clippings
        : state.clippings.filter((c) => c.tag === state.notebookTagFilter);

    if (!filtered.length) {
      listEl.innerHTML = `<div class="notebook-card" style="grid-column:1 / -1;"><p class="diet-card-sub" style="margin:0;">No hay recortes en esta categoría. Tocá <strong>Guardar</strong> en cualquier historia para archivarla acá con tu apunte de 1 línea.</p></div>`;
      return;
    }

    const liveIds = new Set((state.edition?.stories || []).map((s) => s.id));
    listEl.innerHTML = filtered
      .map(
        (c) => `
          <article class="notebook-card">
            <div class="compare-source-bar">
              <span class="kicker-topic">${escapeHTML(getTopicLabel(c.topic))}${c.subtopic ? ` · ${escapeHTML(c.subtopic)}` : ""}</span>
              <span class="meta-muted">${escapeHTML(formatShortDate(c.saved_at))}</span>
            </div>
            <h3 class="tracking-headline">${escapeHTML(c.headline)}</h3>
            <div class="drawer-notebook-row">
              <select class="select-clean" data-clip-tag-id="${escapeHTML(c.id)}" aria-label="Etiqueta del recorte">
                ${NOTEBOOK_TAGS.map((t) => `<option value="${escapeHTML(t)}" ${c.tag === t ? "selected" : ""}>${escapeHTML(t)}</option>`).join("")}
              </select>
            </div>
            <input type="text" class="notebook-note-input" data-clip-note-id="${escapeHTML(c.id)}" value="${escapeHTML(c.note || "")}" placeholder="Escribí tu apunte o idea en 1 línea..." />
            <div class="story-foot-actions" style="margin-top:auto;">
              ${
                liveIds.has(c.id)
                  ? `<button type="button" class="text-action" data-open-id="${escapeHTML(c.id)}">Abrir comparador</button>`
                  : `<a class="compare-link" href="${escapeHTML(c.url || "#")}" target="_blank" rel="noopener noreferrer">Abrir nota original</a>`
              }
              <button type="button" class="dismiss-link" data-remove-clip="${escapeHTML(c.id)}">Quitar</button>
            </div>
          </article>
        `
      )
      .join("");
  }

  /* ---------------- Afinado, Dieta y Fuentes ---------------- */

  function buildPreferencesJSON() {
    const base = state.preferencesConfig || {
      schema_version: "2.0",
      blocked_keywords: [],
      deprioritized_patterns: [],
      preferred_angles: [],
    };
    const mergedBlocks = Array.from(new Set([...(base.blocked_keywords || []), ...state.customBlocks]));
    return {
      schema_version: base.schema_version || "2.0",
      updated_at: new Date().toISOString(),
      description: "Preferencias actualizadas desde good morning Nico! (bucle de afinado).",
      subtopic_rubric: base.subtopic_rubric || {},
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

  function buildWatchlistJSON() {
    return {
      schema_version: "1.0",
      updated_at: new Date().toISOString(),
      description: "Hilos prioritarios exportados desde good morning Nico! para priorizar en GitHub Actions.",
      threads: state.followedThreads.map((t) => ({
        headline: t.headline,
        topic: t.topic,
        keywords: t.keywords || extractKeywords(t.headline),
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
        disList.innerHTML = `<p class="diet-card-sub">Todavía no marcaste noticias como "No me interesa".</p>`;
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
    renderNotebookSection();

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
        const stText = st === "ok" ? "Activo" : st === "empty" ? "Sin nuevas" : "Error";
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

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function bindEvents() {
    document.getElementById("brand-home-btn")?.addEventListener("click", () => {
      state.activeTopic = "all";
      state.activeRegion = "all";
      state.searchQuery = "";
      state.onlyMultiSource = false;
      state.hideRead = false;
      const s = document.getElementById("search-input");
      const m = document.getElementById("filter-multisource");
      const hr = document.getElementById("filter-hide-read");
      const r = document.getElementById("region-select");
      if (s) s.value = "";
      if (m) m.checked = false;
      if (hr) hr.checked = false;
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
        showToast("Edición recargada.");
      }
    });

    document.getElementById("btn-mark-all-read")?.addEventListener("click", () => {
      const prev = [...state.readIds];
      const ids = (state.edition?.stories || []).map((s) => s.id);
      state.readIds = Array.from(new Set([...ids, ...state.readIds])).slice(0, 400);
      saveJSON(STORAGE_KEYS.readIds, state.readIds);
      renderPanorama();
      showToast("Edición marcada como leída.", () => {
        state.readIds = prev;
        saveJSON(STORAGE_KEYS.readIds, state.readIds);
        renderPanorama();
      });
    });

    document.addEventListener("click", (e) => {
      const followBtn = e.target.closest("[data-follow-id]");
      if (followBtn) {
        e.stopPropagation();
        toggleFollowStory(followBtn.getAttribute("data-follow-id"));
        return;
      }

      const unfollowBtn = e.target.closest("[data-unfollow-id]");
      if (unfollowBtn) {
        e.stopPropagation();
        const id = unfollowBtn.getAttribute("data-unfollow-id");
        state.followedThreads = state.followedThreads.filter((f) => f.id !== id);
        saveJSON(STORAGE_KEYS.followed, state.followedThreads);
        renderTrackingView();
        renderPanorama();
        showToast("Quitado de Mis seguimientos.");
        return;
      }

      const dismissBtn = e.target.closest("[data-dismiss-id]");
      if (dismissBtn) {
        e.stopPropagation();
        dismissStory(dismissBtn.getAttribute("data-dismiss-id"));
        return;
      }

      const removeClipBtn = e.target.closest("[data-remove-clip]");
      if (removeClipBtn) {
        toggleSaveStory(removeClipBtn.getAttribute("data-remove-clip"));
        return;
      }

      const nbTagBtn = e.target.closest("[data-nb-tag]");
      if (nbTagBtn) {
        state.notebookTagFilter = nbTagBtn.getAttribute("data-nb-tag");
        renderNotebookSection();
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

      if (e.target.closest("a, input, select, summary")) return;

      const openEl = e.target.closest("[data-open-id]");
      if (openEl) {
        openStoryDrawer(openEl.getAttribute("data-open-id"));
      }
    });

    // Edición inline de etiquetas y apuntes del Cuaderno (tanto en Drawer como en Cuaderno)
    document.addEventListener("change", (e) => {
      const tagSel = e.target.closest("[data-clip-tag-id]");
      if (tagSel) {
        updateClipping(tagSel.getAttribute("data-clip-tag-id"), { tag: tagSel.value });
        showToast("Etiqueta actualizada.");
      }
    });

    document.addEventListener("input", (e) => {
      const noteInp = e.target.closest("[data-clip-note-id]");
      if (noteInp) {
        const sid = noteInp.getAttribute("data-clip-note-id");
        state.clippings = state.clippings.map((c) => (c.id === sid ? { ...c, note: noteInp.value } : c));
        saveJSON(STORAGE_KEYS.clippings, state.clippings);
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

    document.getElementById("filter-hide-read")?.addEventListener("change", (e) => {
      state.hideRead = e.target.checked;
      renderPanorama();
    });

    document.getElementById("btn-reset-filters")?.addEventListener("click", () => {
      state.activeTopic = "all";
      state.activeRegion = "all";
      state.searchQuery = "";
      state.onlyMultiSource = false;
      state.hideRead = false;
      const s = document.getElementById("search-input");
      const m = document.getElementById("filter-multisource");
      const hr = document.getElementById("filter-hide-read");
      const r = document.getElementById("region-select");
      if (s) s.value = "";
      if (m) m.checked = false;
      if (hr) hr.checked = false;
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
    document.getElementById("drawer-follow-btn")?.addEventListener("click", () => {
      if (state.activeStoryId) toggleFollowStory(state.activeStoryId);
    });
    document.getElementById("drawer-dismiss-btn")?.addEventListener("click", () => {
      if (state.activeStoryId) dismissStory(state.activeStoryId);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.activeStoryId) closeStoryDrawer();
    });

    // Exportar Cuaderno de Recortes
    document.getElementById("btn-copy-notebook-md")?.addEventListener("click", async () => {
      const md = buildNotebookMarkdown();
      try {
        await navigator.clipboard.writeText(md);
        showToast("Cuaderno copiado en Markdown.");
      } catch (_) {
        showToast("No se pudo copiar; usá Descargar cuaderno (.md).");
      }
    });

    document.getElementById("btn-download-notebook-md")?.addEventListener("click", () => {
      const md = buildNotebookMarkdown();
      downloadFile(`cuaderno-recortes-${new Date().toISOString().slice(0, 10)}.md`, md, "text/markdown;charset=utf-8");
      showToast("Cuaderno descargado en Markdown.");
    });

    // Exportar Watchlist (Seguimiento)
    document.getElementById("btn-copy-watchlist")?.addEventListener("click", async () => {
      const lines = [
        "# Hilos en seguimiento prioritario — good morning Nico!",
        `Fecha: ${new Date().toLocaleDateString("es-AR")}`,
        "",
        ...(state.followedThreads.length
          ? state.followedThreads.map((t) => `- [${getTopicLabel(t.topic)}] ${t.headline} (claves: ${(t.keywords || []).join(", ")})`)
          : ["- (todavía no marcaste hilos en seguimiento)"]),
      ];
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        showToast("Hilos copiados. Pegalos en el chat para priorizarlos en GitHub Actions.");
      } catch (_) {
        showToast("Usá Descargar watchlist.json.");
      }
    });

    document.getElementById("btn-download-watchlist")?.addEventListener("click", () => {
      downloadFile("watchlist.json", JSON.stringify(buildWatchlistJSON(), null, 2), "application/json");
      showToast("watchlist.json descargado (reemplaza config/watchlist.json).");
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
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        showToast("Devoluciones copiadas. Pegalas en el chat para afinar el motor.");
      } catch (_) {
        showToast("No se pudo acceder al portapapeles; usá Descargar preferences.json.");
      }
    });

    document.getElementById("btn-download-prefs")?.addEventListener("click", () => {
      downloadFile("preferences.json", JSON.stringify(buildPreferencesJSON(), null, 2), "application/json");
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
        clippings: state.clippings,
        followedThreads: state.followedThreads,
        readIds: state.readIds,
        readHistory: state.readHistory,
        hiddenTopics: state.hiddenTopics,
        dismissedStories: state.dismissedStories,
        customBlocks: state.customBlocks,
        repoUrl: state.repoUrl,
      };
      downloadFile(`good-morning-nico-respaldo-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2), "application/json");
      showToast("Respaldo completo descargado.");
    });

    document.getElementById("input-import-diet")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result || "{}"));
          if (Array.isArray(data.savedIds)) { state.savedIds = data.savedIds; saveJSON(STORAGE_KEYS.saved, state.savedIds); }
          if (Array.isArray(data.clippings)) { state.clippings = data.clippings; saveJSON(STORAGE_KEYS.clippings, state.clippings); }
          if (Array.isArray(data.followedThreads)) { state.followedThreads = data.followedThreads; saveJSON(STORAGE_KEYS.followed, state.followedThreads); }
          if (Array.isArray(data.readIds)) { state.readIds = data.readIds; saveJSON(STORAGE_KEYS.readIds, state.readIds); }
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
      showToast("Métricas de lectura reiniciadas.");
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
    renderTrackingView();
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
    if (paramView && ["panorama", "tracking", "blindspots", "factchecks", "diet"].includes(paramView)) {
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
