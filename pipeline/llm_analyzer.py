"""
Módulo de curaduría semántica, síntesis editorial y capa de inteligencia v3 con Gemini API (gratuita).
1. Agrupa titulares crudos entre inglés, japonés y español (clustering multilingüe) priorizando watchlist.json y descartando ruido según preferences.json.
2. Genera para cada historia (3 lotes):
   - subtopic, headline_es, plain_tldr, summary_neutral, key_points (2-4 claves)
   - historical_context ("De dónde viene esto", estilo Kagi News)
   - opposing_views (posturas concretas enfrentadas cuando hay disputa, estilo Particle/Newsreel)
   - key_quotes (citas textuales verificadas SOLO si figuran en el extracto, estilo Particle)
   - framing_comparison, disciplinary_lenses, pr_originality (detector de gacetilla replicada) y blindspot_reason
3. En 1 llamada adicional única (generate_editorial_extras) genera:
   - cross_connection ("Cruce del día" entre 2-3 disciplinas distintas)
   - thread_links (enlaces reales contra la memoria longitudinal de 30 días)
   - agenda_items (concursos, bienales y muestras vigentes sin inventar fechas)
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Any

import requests

DEFAULT_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
]
EXCLUDED_MODEL_SUBSTRINGS = ("tts", "omni", "image", "audio", "vision", "embedding", "live")
GENLANG_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
GENLANG_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models"

_DISCOVERED_MODELS_CACHE: list[str] | None = None


def _strip_json_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    return cleaned


def _discover_flash_models(api_key: str) -> list[str]:
    global _DISCOVERED_MODELS_CACHE
    if _DISCOVERED_MODELS_CACHE is not None:
        return _DISCOVERED_MODELS_CACHE
    try:
        resp = requests.get(
            GENLANG_MODELS_URL,
            headers={"x-goog-api-key": api_key},
            timeout=20,
        )
        if resp.status_code != 200:
            _DISCOVERED_MODELS_CACHE = []
            return []
        models = resp.json().get("models") or []
        found = []
        for m in models:
            methods = m.get("supportedGenerationMethods") or []
            name = (m.get("name") or "").replace("models/", "")
            low = name.lower()
            if (
                "generateContent" in methods
                and "gemini" in low
                and "flash" in low
                and not any(bad in low for bad in EXCLUDED_MODEL_SUBSTRINGS)
            ):
                found.append(name)
        found.sort(reverse=True)
        _DISCOVERED_MODELS_CACHE = found[:5]
        if _DISCOVERED_MODELS_CACHE:
            print(f"[llm_analyzer] Modelos Flash de texto detectados: {_DISCOVERED_MODELS_CACHE}")
        return _DISCOVERED_MODELS_CACHE
    except Exception as exc:
        print(f"[llm_analyzer] Error listando modelos: {exc}")
        _DISCOVERED_MODELS_CACHE = []
        return []


def _call_gemini(prompt: str, api_key: str, model: str) -> str | None:
    url = GENLANG_URL.format(model=model)
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 8192,
            "responseMimeType": "application/json",
        },
    }
    resp = requests.post(url, headers=headers, json=payload, timeout=55)
    if resp.status_code in (429, 503):
        time.sleep(10)
        resp = requests.post(url, headers=headers, json=payload, timeout=55)
    if resp.status_code == 200:
        data = resp.json()
        candidates = data.get("candidates") or []
        if not candidates:
            print(f"[llm_analyzer] {model}: sin candidates")
            return None
        parts = candidates[0].get("content", {}).get("parts") or []
        if not parts:
            print(f"[llm_analyzer] {model}: sin parts")
            return None
        text = parts[0].get("text")
        return _strip_json_fences(text) if text else None
    print(f"[llm_analyzer] {model} fallo: HTTP {resp.status_code}: {resp.text[:220]}")
    return None


def _safe_parse_json(text: str) -> dict[str, Any]:
    cleaned = _strip_json_fences(text)
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        repaired = re.sub(r",\s*([}\]])", r"\1", cleaned)
        start = repaired.find("{")
        end = repaired.rfind("}")
        if start != -1 and end != -1 and end > start:
            repaired = repaired[start : end + 1]
        return json.loads(repaired)


def _clean_plain_tldr(text: str) -> str:
    cleaned = text.strip()
    lower = cleaned.lower()
    for prefix in ("trata sobre:", "trata sobre ", "se trata sobre:", "se trata sobre ", "se trata de ", "esto trata sobre "):
        if lower.startswith(prefix):
            cleaned = cleaned[len(prefix):].strip()
            break
    if cleaned and cleaned[0].isupper() and not cleaned[:3].isupper():
        cleaned = cleaned[0].lower() + cleaned[1:]
    return cleaned


def _get_models(api_key: str = "") -> list[str]:
    preferred = os.environ.get("GEMINI_MODEL", "").strip()
    ordered: list[str] = []
    for candidate in ([preferred] if preferred else []) + DEFAULT_MODELS:
        if candidate and candidate not in ordered:
            ordered.append(candidate)
    if api_key:
        for discovered in _discover_flash_models(api_key):
            if discovered not in ordered:
                ordered.append(discovered)
    return ordered


def semantic_cluster_articles(
    articles: list[dict[str, Any]],
    preferences: dict[str, Any],
    watchlist: dict[str, Any] | None = None,
    max_clusters: int = 24,
) -> list[dict[str, Any]] | None:
    """
    Usa 1 sola llamada a Gemini Flash para agrupar eventos equivalentes entre inglés, japonés y español,
    priorizar hilos de watchlist.json, filtrar ruido/PR banal y aplicar las preferencias de Nicolás.
    """
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or not articles:
        return None

    by_topic: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for idx, art in enumerate(articles):
        by_topic.setdefault(art["topic"], []).append((idx, art))

    selected_pairs: list[tuple[int, dict[str, Any]]] = []
    for topic_id in ("arquitectura", "diseno", "ia", "filosofia", "gobiernos", "argentina"):
        bucket = sorted(
            by_topic.get(topic_id, []),
            key=lambda pair: (-(pair[1].get("tier", 2)), pair[1].get("published_at", "")),
            reverse=True,
        )[:28]
        selected_pairs.extend(bucket)

    compact_pool = [
        {
            "idx": idx,
            "src": a["source_name"],
            "tier": a.get("tier", 2),
            "topic": a["topic"],
            "region": a["region"],
            "lang": a["lang"],
            "title": a["original_title"][:140],
        }
        for idx, a in selected_pairs
    ]

    deprioritized = preferences.get("deprioritized_patterns") or []
    subtopic_rubric = preferences.get("subtopic_rubric") or {}
    dismissed = (preferences.get("dismissed_examples") or [])[-25:]
    watched_threads = (watchlist or {}).get("threads") or []

    watchlist_instruction = ""
    if watched_threads:
        watchlist_instruction = (
            f"9. HILOS EN SEGUIMIENTO PRIORITARIO DEL USUARIO (si hay novedades reales sobre alguno, incluirlo con prioridad alta): "
            f"{json.dumps(watched_threads[:12], ensure_ascii=False)}\n"
        )

    prompt = (
        "Sos el editor jefe de 'good morning Nico!', un diario personal de alto rigor para un estudiante de Arquitectura, editor y estratega cultural en Buenos Aires.\n"
        "Tu tarea es seleccionar y agrupar los artículos más sustanciales del lote recibido en EXACTAMENTE "
        f"{max_clusters} historias.\n\n"
        "REGLAS ESTRICTAS (OBLIGATORIAS):\n"
        "1. CUPO TEMÁTICO EXACTO: devolvé 4 historias de arquitectura, 4 de diseno, 4 de ia, 4 de filosofia, 4 de gobiernos y 4 de argentina (4 x 6 = 24). Nunca superes 5 historias de un mismo tema.\n"
        "2. RÚBRICA DE SUBTEMAS POR TEMÁTICA (seguila con rigor estricto; priorizá 'prioritize' y descartá 'exclude'):\n"
        f"{json.dumps(subtopic_rubric, ensure_ascii=False)}\n"
        "3. Agrupá en un mismo cluster artículos que cubran el MISMO hecho aunque estén en idiomas distintos (inglés, español o japonés) o en regiones distintas.\n"
        "4. Priorizá historias con múltiples fuentes, medios de tier 1 (Divisare, Arquitectura Viva, Metalocus, AXIS, Casa BRUTUS, Gooood, VM SPACE, Design Indaba, magCulture, Ethic, El País Ideas, Revista Anfibia, Aeon, El Orden Mundial, The Conversation, Bustler, SCA/FADEA) y contraste entre voces locales y prensa occidental.\n"
        "5. Incluí historias de las 6 regiones (america_sur, america_norte, europa, asia_oriental, asia_occidental, africa) cuando haya notas disponibles.\n"
        "6. Asigná a cada cluster un campo 'subtopic' corto (1 a 3 palabras en español, ej. 'Concursos', 'Urbanismo', 'Tipografía', 'Exhibiciones CABA', 'Flujos de trabajo', 'Crítica social', 'Geopolítica', 'Universidad y ciencia').\n"
        f"7. Descartá estos patrones: {json.dumps(deprioritized, ensure_ascii=False)}\n"
        f"8. Ejemplos que el usuario marcó como 'No me interesa': {json.dumps(dismissed, ensure_ascii=False)}\n"
        f"{watchlist_instruction}\n"
        'Devolvé JSON estricto con este formato: {"clusters": [{"topic": "arquitectura|diseno|ia|filosofia|gobiernos|argentina", "subtopic": "Etiqueta corta 1-3 palabras", "region": "america_sur|america_norte|europa|asia_oriental|asia_occidental|africa", "article_indices": [0, 14]}]}\n\n'
        f"ARTÍCULOS:\n{json.dumps(compact_pool, ensure_ascii=False)}"
    )

    for model in _get_models(api_key):
        try:
            raw = _call_gemini(prompt, api_key, model)
            if not raw:
                continue
            parsed = _safe_parse_json(raw)
            clusters = parsed.get("clusters")
            if isinstance(clusters, list) and clusters:
                return clusters
        except Exception as exc:
            print(f"[llm_analyzer] Clustering semántico falló con {model}: {exc}")

    return None


def _build_batch_prompt(batch: list[dict[str, Any]]) -> str:
    compact_input = []
    for story in batch:
        compact_input.append({
            "id": story["id"],
            "topic": story["topic"],
            "subtopic": story.get("subtopic", ""),
            "region": story.get("region", "europa"),
            "model": story["analysis_model"],
            "is_blindspot": story["is_blindspot"],
            "blindspot_side": story["blindspot_side"],
            "articles": [
                {
                    "source": a["source_name"],
                    "region": a.get("region", ""),
                    "lang": a["lang"],
                    "bias": a["bias"],
                    "pr_risk": a["pr_risk"],
                    "ownership": a["owner_detail"],
                    "title": a["original_title"],
                    "excerpt": (a.get("body_excerpt") or a.get("snippet") or "")[:900],
                }
                for a in story["articles"][:6]
            ],
        })

    return (
        "Sos el editor periodístico de 'good morning Nico!'. Escribí SIEMPRE en español rioplatense claro, directo y sobrio (cero emojis, cero sensacionalismo).\n"
        "REGLA DE RIGOR ABSOLUTA: basate ÚNICAMENTE en los titulares y extractos provistos; nunca inventes cifras, fechas, citas textuales ni hechos ausentes.\n\n"
        "Devolvé JSON estricto con la clave 'stories' (un objeto por cada id recibido):\n"
        "{\n"
        '  "stories": [\n'
        "    {\n"
        '      "id": "igual al recibido",\n'
        '      "subtopic": "Etiqueta corta de 1 a 3 palabras en español",\n'
        '      "headline_es": "Titular descriptivo y claro SIEMPRE en español rioplatense (máx 105 caracteres; traducir obligatoriamente si viene en inglés, japonés u otro idioma)",\n'
        '      "plain_tldr": "Frase ultra simple que complete la idea \'Trata sobre ...\' (SIN escribir \'Trata sobre\', empezando en minúscula, máx 115 caracteres).",\n'
        '      "summary_neutral": "Síntesis factual de 2 a 3 oraciones con lo confirmado entre fuentes.",\n'
        '      "key_points": ["Punto desarrollado 1 en español con datos, actores o argumentos concretos del extracto.", "Punto 2.", "Punto 3.", "Punto 4 opcional."],\n'
        '      "historical_context": "1 a 2 oraciones de contexto previo (De dónde viene esto) explicando el antecedente inmediato que ayuda a entender la noticia hoy; si no hay antecedente claro, cadena vacía.",\n'
        '      "opposing_views": [{"label": "Postura A (máx 4 palabras)", "argument": "Argumento concreto en 1 oración"}, {"label": "Postura B", "argument": "Argumento concreto en 1 oración"}],\n'
        '      "key_quotes": [{"quote": "Declaración textual traducida al español sin comillas internas", "speaker": "Nombre y rol según el texto"}],\n'
        '      "framing_comparison": "1 a 2 oraciones contrastando qué enfatiza, cita u omite cada medio (incluyendo contraste geográfico si hay voces locales vs occidentales).",\n'
        '      "blindspot_reason": "Si is_blindspot es true, explicar en 1 oración qué lado o enfoque falta; sino cadena vacía.",\n'
        '      "pr_originality": {\n'
        '        "verdict": "Uno de: Posible gacetilla replicada | Cobertura estándar | Reporteo / crítica propia (solo si model == disciplinary, sino null)",\n'
        '        "reason": "Justificación de 1 oración sobre si suena a comunicado de prensa replicado o a crítica/investigación independiente (solo si model == disciplinary, sino cadena vacía)"\n'
        "      },\n"
        '      "disciplinary_lenses": {\n'
        '        "pr_vs_critique": "Uno de: Comunicado / PR | Cobertura informativa | Crítica independiente (solo si model == disciplinary, sino null)",\n'
        '        "hype_vs_evidence": "Uno de: Alto hype | Equilibrado | Basado en evidencia (solo si model == disciplinary, sino null)",\n'
        '        "primary_source": "Uno de: Cita fuente primaria | Mixto | Refrito secundario (solo si model == disciplinary, sino null)",\n'
        '        "lens_note": "Justificación técnica breve en 1 oración (solo si model == disciplinary, sino cadena vacía)"\n'
        "      }\n"
        "    }\n"
        "  ]\n"
        "}\n"
        "Reglas adicionales obligatorias:\n"
        "- En historias de gobiernos, argentina, ia o filosofia donde haya debate, conflicto, regulación o crítica, completá SIEMPRE opposing_views con 2 posturas concretas contrastantes basadas en el texto. Solo dejá [] en notas puramente descriptivas de una obra u objeto.\n"
        "- Completá key_quotes (1 o 2 citas) únicamente cuando el titular o extracto incluya una declaración directa real atribuible a una persona u organismo; si no hay cita directa, devolvé [].\n"
        "- Devolvé JSON 100% válido y bien cerrado; no uses comillas dobles sin escapar dentro de textos.\n\n"
        f"HISTORIAS:\n{json.dumps(compact_input, ensure_ascii=False)}"
    )


def _apply_deterministic_fallback(story: dict[str, Any]) -> None:
    lead = story["articles"][0]
    if not story.get("headline_es"):
        story["headline_es"] = lead["original_title"]
    if not story.get("plain_tldr"):
        base = (story.get("summary_neutral") or lead.get("snippet") or lead["original_title"]).strip()
        sentence = base.split(".")[0].strip()
        if len(sentence) > 110:
            sentence = sentence[:110].rsplit(" ", 1)[0].rstrip(",;:")
        if sentence:
            sentence = sentence[0].lower() + sentence[1:]
        story["plain_tldr"] = sentence
    if not story.get("summary_neutral"):
        snippet = lead.get("snippet") or ""
        story["summary_neutral"] = snippet[:280] if snippet else (
            f"Cobertura registrada en {story['source_count']} fuente(s). Abrí el comparador para revisar titulares y propiedad editorial."
        )
    if not isinstance(story.get("key_points"), list):
        story["key_points"] = []
    if not isinstance(story.get("historical_context"), str):
        story["historical_context"] = ""
    if not isinstance(story.get("opposing_views"), list):
        story["opposing_views"] = []
    if not isinstance(story.get("key_quotes"), list):
        story["key_quotes"] = []
    if not story.get("framing_comparison"):
        if story["source_count"] > 1:
            names = ", ".join(a["source_name"] for a in story["articles"][:4])
            story["framing_comparison"] = f"Cubierto en paralelo por {names}. Contrastá los titulares originales para ver qué destaca cada redacción."
        else:
            story["framing_comparison"] = f"Por ahora reportado por {lead['source_name']}. Conviene verificar si otros medios suman cobertura."

    if story["analysis_model"] == "disciplinary":
        if not story.get("disciplinary_lenses"):
            pr_levels = [a.get("pr_risk", "medio") for a in story["articles"]]
            if all(p == "alto" for p in pr_levels):
                pr_label, hype_label = "Comunicado / PR", "Alto hype"
            elif any(p == "bajo" for p in pr_levels):
                pr_label = "Crítica independiente" if len(pr_levels) == 1 else "Cobertura informativa"
                hype_label = "Basado en evidencia"
            else:
                pr_label, hype_label = "Cobertura informativa", "Equilibrado"
            story["disciplinary_lenses"] = {
                "pr_vs_critique": pr_label,
                "hype_vs_evidence": hype_label,
                "primary_source": "Mixto",
                "lens_note": "Clasificación preliminar según perfil editorial de las fuentes.",
            }
        if not story.get("pr_originality"):
            lenses = story.get("disciplinary_lenses") or {}
            pr_v = (lenses.get("pr_vs_critique") or "").lower()
            if "pr" in pr_v or "comunicado" in pr_v:
                story["pr_originality"] = {
                    "verdict": "Posible gacetilla replicada",
                    "reason": "Perfil promocional o basado principalmente en material de prensa del estudio/empresa.",
                }
            elif "crítica" in pr_v:
                story["pr_originality"] = {
                    "verdict": "Reporteo / crítica propia",
                    "reason": "Enfoque analítico o crítico proveniente de publicación independiente.",
                }
            else:
                story["pr_originality"] = {
                    "verdict": "Cobertura estándar",
                    "reason": "Nota informativa general sin señales marcadas de comunicado promocional.",
                }

    if story["is_blindspot"] and not story.get("blindspot_reason"):
        side_map = {
            "left": "Cobertura concentrada en medios de centro-izquierda/izquierda; ausente en centro-derecha/derecha.",
            "right": "Cobertura concentrada en medios de centro-derecha/derecha; ausente en centro-izquierda/izquierda.",
            "pr_only": "Difundido únicamente por medios de alto perfil promocional/PR sin lectura crítica independiente.",
            "critique_only": "Abordado solo por medios críticos o investigativos; ausente en catálogos masivos del rubro.",
        }
        story["blindspot_reason"] = side_map.get(story.get("blindspot_side") or "", "Asimetría marcada de cobertura entre fuentes.")


def enrich_stories(stories: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    models_to_try = _get_models(api_key)

    if not api_key:
        for s in stories:
            _apply_deterministic_fallback(s)
        return stories, "deterministic_no_api_key"

    active_model: str | None = None
    batch_size = 6
    by_id = {s["id"]: s for s in stories}

    for i in range(0, len(stories), batch_size):
        batch = stories[i : i + batch_size]
        prompt = _build_batch_prompt(batch)
        parsed = None

        candidate_models = ([active_model] if active_model else []) + [
            m for m in models_to_try if m != active_model
        ]

        for attempt in range(2):
            for model in candidate_models[:3]:
                try:
                    raw_text = _call_gemini(prompt, api_key, model)
                    if raw_text is None:
                        continue
                    candidate_parsed = _safe_parse_json(raw_text)
                    if isinstance(candidate_parsed.get("stories"), list) and candidate_parsed["stories"]:
                        parsed = candidate_parsed
                        active_model = model
                        break
                except Exception as exc:
                    print(f"[llm_analyzer] Error con {model} en lote {i // batch_size + 1} (intento {attempt + 1}): {exc}")
            if parsed is not None:
                break
            if attempt == 0:
                print(f"[llm_analyzer] Reintentando lote {i // batch_size + 1} tras pausa de 12s...")
                time.sleep(12)

        if parsed:
            for item in parsed.get("stories", []):
                sid = item.get("id")
                if sid not in by_id:
                    continue
                target = by_id[sid]
                for field in ("subtopic", "headline_es", "plain_tldr", "summary_neutral", "historical_context", "framing_comparison", "blindspot_reason"):
                    if item.get(field) is not None:
                        val = str(item[field]).strip()
                        if val or field == "historical_context":
                            target[field] = _clean_plain_tldr(val) if field == "plain_tldr" else val

                kps = item.get("key_points")
                if isinstance(kps, list):
                    clean_kps = [str(p).strip() for p in kps if str(p).strip()][:4]
                    if clean_kps:
                        target["key_points"] = clean_kps

                opp = item.get("opposing_views")
                if isinstance(opp, list):
                    clean_opp = []
                    for row in opp[:2]:
                        if isinstance(row, dict) and row.get("label") and row.get("argument"):
                            clean_opp.append({
                                "label": str(row["label"]).strip(),
                                "argument": str(row["argument"]).strip(),
                            })
                    target["opposing_views"] = clean_opp

                quotes = item.get("key_quotes")
                if isinstance(quotes, list):
                    clean_quotes = []
                    for row in quotes[:2]:
                        if isinstance(row, dict) and row.get("quote") and row.get("speaker"):
                            clean_quotes.append({
                                "quote": str(row["quote"]).strip().strip('"«»“”'),
                                "speaker": str(row["speaker"]).strip(),
                            })
                    target["key_quotes"] = clean_quotes

                pr_orig = item.get("pr_originality")
                if target["analysis_model"] == "disciplinary" and isinstance(pr_orig, dict) and pr_orig.get("verdict"):
                    target["pr_originality"] = {
                        "verdict": str(pr_orig["verdict"]).strip(),
                        "reason": str(pr_orig.get("reason") or "").strip(),
                    }

                lenses = item.get("disciplinary_lenses")
                if target["analysis_model"] == "disciplinary" and isinstance(lenses, dict) and lenses.get("pr_vs_critique"):
                    target["disciplinary_lenses"] = {
                        "pr_vs_critique": lenses.get("pr_vs_critique"),
                        "hype_vs_evidence": lenses.get("hype_vs_evidence"),
                        "primary_source": lenses.get("primary_source"),
                        "lens_note": lenses.get("lens_note") or "",
                    }

        for s in batch:
            _apply_deterministic_fallback(s)

        if i + batch_size < len(stories):
            time.sleep(6)

    return stories, f"gemini:{active_model}" if active_model else "deterministic_fallback"


def generate_editorial_extras(
    stories: list[dict[str, Any]],
    history_entries: list[dict[str, Any]],
    agenda_candidates: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    1 única llamada compacta a Gemini Flash para la capa editorial v3:
    1. cross_connection: 'Cruce del día' entre 2-3 historias de disciplinas distintas.
    2. thread_links: enlaces reales contra la memoria de 30 días (history_index.json).
    3. agenda_items: hasta 6 concursos, bienales o muestras CABA/globales sin inventar fechas.
    """
    fallback_agenda = [
        {
            "title": c["title"],
            "kind": c["kind_hint"],
            "deadline_text": "Ver fecha en el sitio",
            "location": c["location_hint"],
            "source_name": c["source_name"],
            "url": c["url"],
        }
        for c in agenda_candidates[:5]
    ]
    default_result: dict[str, Any] = {
        "cross_connection": None,
        "thread_links": [],
        "agenda_items": fallback_agenda,
    }

    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or not stories:
        return default_result

    compact_stories = [
        {
            "id": s["id"],
            "topic": s["topic"],
            "subtopic": s.get("subtopic", ""),
            "region": s.get("region", ""),
            "headline": s.get("headline_es", ""),
            "tldr": s.get("plain_tldr", ""),
        }
        for s in stories
    ]

    compact_history = [
        {
            "hid": h["id"],
            "date": h.get("date", ""),
            "topic": h.get("topic", ""),
            "headline": h.get("headline", "")[:110],
            "tldr": h.get("tldr", "")[:110],
        }
        for h in history_entries[-90:]
    ]

    compact_agenda = [
        {
            "idx": i,
            "source": c["source_name"],
            "region": c["region"],
            "kind_hint": c["kind_hint"],
            "title": c["title"][:130],
            "snippet": c["snippet"][:260],
        }
        for i, c in enumerate(agenda_candidates[:20])
    ]

    prompt = (
        "Sos el editor en jefe de 'good morning Nico!'. Escribí en español rioplatense claro, técnico y sobrio (cero emojis).\n"
        "Con los datos adjuntos devolvé JSON estricto con 3 bloques:\n"
        "1. 'cross_connection' (Cruce del día): elegí 2 o 3 historias de HOY que pertenezcan a TEMAS DISTINTOS (ej. Filosofía + IA + Arquitectura, o Diseño + Argentina) "
        "y compartan una tensión cultural, urbana, tecnológica o política genuina (no forzada). Formulá un título sobrio (máx 75 caracteres) y una síntesis de 2 a 3 oraciones que invite a pensar.\n"
        "2. 'thread_links' (Memoria longitudinal 30 días): compará las historias de HOY contra el HISTORIAL de días anteriores (solo entradas con fecha distinta a hoy). "
        "Si una historia de hoy es continuación directa del MISMO proceso, conflicto, ley, obra o debate, devolvé el enlace con qué cambió hoy en 1 oración. "
        "Si el historial está vacío o no hay continuaciones reales, devolvé []. PROHIBIDO forzar coincidencias débiles.\n"
        "3. 'agenda_items' (Agenda abierta): de los CANDIDATOS_AGENDA, seleccioná hasta 6 convocatorias, concursos, premios, bienales o muestras/exhibiciones en Buenos Aires o globales realmente vigentes. "
        "NUNCA repitas el mismo concurso o muestra aunque figure en dos idiomas o dos medios distintos (quedate con la versión en español si existe). "
        "Traducí el título al español claro. En 'deadline_text' poné la fecha de cierre SOLO si figura explícitamente en el texto recibido; si no figura, escribí exactamente 'Ver fecha en el sitio' (PROHIBIDO inventar fechas).\n\n"
        "Formato JSON estricto:\n"
        "{\n"
        '  "cross_connection": {"title": "...", "synthesis": "...", "story_ids": ["st-...", "st-..."]},\n'
        '  "thread_links": [{"story_id": "st-...", "matched_history_ids": ["st-..."], "thread_label": "Nombre corto del hilo (2-4 palabras)", "what_changed": "Qué avanzó o cambió hoy en 1 oración"}],\n'
        '  "agenda_items": [{"candidate_idx": 0, "title_es": "...", "kind": "Concurso|Muestra CABA|Bienal / Premio|Beca / Convocatoria", "deadline_text": "fecha explícita o Ver fecha en el sitio", "location": "Ciudad / Global"}]\n'
        "}\n\n"
        f"HISTORIAS_HOY:\n{json.dumps(compact_stories, ensure_ascii=False)}\n\n"
        f"HISTORIAL_30D:\n{json.dumps(compact_history, ensure_ascii=False)}\n\n"
        f"CANDIDATOS_AGENDA:\n{json.dumps(compact_agenda, ensure_ascii=False)}"
    )

    valid_story_ids = {s["id"] for s in stories}
    for model in _get_models(api_key)[:3]:
        try:
            raw = _call_gemini(prompt, api_key, model)
            if not raw:
                continue
            parsed = _safe_parse_json(raw)

            cc = parsed.get("cross_connection")
            if isinstance(cc, dict) and cc.get("title") and cc.get("synthesis"):
                sids = [sid for sid in (cc.get("story_ids") or []) if sid in valid_story_ids][:3]
                if len(sids) >= 2:
                    default_result["cross_connection"] = {
                        "title": str(cc["title"]).strip(),
                        "synthesis": str(cc["synthesis"]).strip(),
                        "story_ids": sids,
                    }

            tlinks = parsed.get("thread_links")
            if isinstance(tlinks, list):
                clean_links = []
                for row in tlinks:
                    if not isinstance(row, dict):
                        continue
                    sid = row.get("story_id")
                    mids = [m for m in (row.get("matched_history_ids") or []) if isinstance(m, str) and m != sid]
                    if sid in valid_story_ids and mids:
                        clean_links.append({
                            "story_id": sid,
                            "matched_history_ids": mids[:4],
                            "thread_label": str(row.get("thread_label") or "").strip(),
                            "what_changed": str(row.get("what_changed") or "").strip(),
                        })
                default_result["thread_links"] = clean_links

            ag = parsed.get("agenda_items")
            if isinstance(ag, list) and ag:
                clean_ag = []
                seen_urls = set()
                for row in ag[:6]:
                    if not isinstance(row, dict):
                        continue
                    cidx = row.get("candidate_idx")
                    if not isinstance(cidx, int) or not (0 <= cidx < len(agenda_candidates)):
                        continue
                    cand = agenda_candidates[cidx]
                    if cand["url"] in seen_urls:
                        continue
                    seen_urls.add(cand["url"])
                    clean_ag.append({
                        "title": str(row.get("title_es") or cand["title"]).strip(),
                        "kind": str(row.get("kind") or cand["kind_hint"]).strip(),
                        "deadline_text": str(row.get("deadline_text") or "Ver fecha en el sitio").strip(),
                        "location": str(row.get("location") or cand["location_hint"]).strip(),
                        "source_name": cand["source_name"],
                        "url": cand["url"],
                    })
                if clean_ag:
                    default_result["agenda_items"] = clean_ag

            print(f"[llm_analyzer] Capa editorial v3 completada con {model}")
            return default_result
        except Exception as exc:
            print(f"[llm_analyzer] Capa editorial v3 falló con {model}: {exc}")

    return default_result


def enrich_factchecks(factcheck_payload: dict[str, Any]) -> dict[str, Any]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    items = factcheck_payload.get("items") or []
    if not api_key or not items:
        return factcheck_payload

    compact = [
        {
            "id": it["id"],
            "claim": it["claim"],
            "headline": it["headline"],
            "verdict": it["verdict"],
            "verdict_raw": it["verdict_raw"],
            "verifier": it["verifier"],
        }
        for it in items
    ]
    prompt = (
        "Sos un editor de verificación de datos en Argentina. Sin inventar datos ajenos a los provistos, "
        "redactá en español rioplatense claro una explicación breve de 1 oración ('explanation') sobre por qué es falsa o engañosa cada afirmación.\n"
        'Devolvé JSON estricto: {"items": [{"id": "...", "explanation": "..."}]}\n\n'
        f"DATOS:\n{json.dumps(compact, ensure_ascii=False)}"
    )

    for model in _get_models(api_key)[:3]:
        try:
            raw_text = _call_gemini(prompt, api_key, model)
            if not raw_text:
                continue
            parsed = json.loads(raw_text)
            by_id = {it["id"]: it for it in items}
            for row in parsed.get("items", []):
                target = by_id.get(row.get("id"))
                if target and row.get("explanation"):
                    target["explanation"] = str(row["explanation"]).strip()
            break
        except Exception as exc:
            print(f"[llm_analyzer] No se pudieron enriquecer fact-checks con {model}: {exc}")

    return factcheck_payload
