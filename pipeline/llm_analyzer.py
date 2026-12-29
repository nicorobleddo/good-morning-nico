"""
Módulo de curaduría semántica, síntesis editorial y análisis de encuadre con Gemini API (gratuita).
1. Agrupa titulares crudos entre inglés y español (clustering multilingüe) descartando ruido según preferences.json.
2. Genera para cada historia:
   - headline_es (titular claro y neutral)
   - plain_tldr ("Trata sobre..." en lenguaje llano de 1 línea para discriminar rápido)
   - summary_neutral (síntesis factual basada en titulares y primeros párrafos)
   - framing_comparison (contraste real de encuadres y omisiones)
   - disciplinary_lenses y blindspot_reason
"""

from __future__ import annotations

import json
import os
import time
from typing import Any

import requests

DEFAULT_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
]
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
            if "generateContent" in methods and "gemini" in name and "flash" in name:
                found.append(name)
        # Priorizar versiones más nuevas primero
        found.sort(reverse=True)
        _DISCOVERED_MODELS_CACHE = found[:6]
        if _DISCOVERED_MODELS_CACHE:
            print(f"[llm_analyzer] Modelos Flash disponibles detectados: {_DISCOVERED_MODELS_CACHE}")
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
            "responseMimeType": "application/json",
        },
    }
    resp = requests.post(url, headers=headers, json=payload, timeout=55)
    if resp.status_code == 429:
        time.sleep(12)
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
    max_clusters: int = 24,
) -> list[dict[str, Any]] | None:
    """
    Usa 1 sola llamada a Gemini Flash para agrupar eventos equivalentes entre inglés y español,
    filtrar ruido/farándula/PR banal y aplicar las preferencias aprendidas de Nicolás.
    Devuelve una lista de {topic, region, article_indices} o None si falla / no hay API key.
    """
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or not articles:
        return None

    # Muestreo balanceado: hasta 28 artículos por cada uno de los 6 temas (evita que cables rápidos de gobiernos desplacen arquitectura/diseño/IA/filosofía)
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

    prompt = (
        "Sos el editor jefe de 'good morning Nico!', un diario personal de alto rigor para un estudiante de Arquitectura, editor y estratega cultural en Buenos Aires.\n"
        "Tu tarea es seleccionar y agrupar los artículos más sustanciales del lote recibido en EXACTAMENTE "
        f"{max_clusters} historias.\n\n"
        "REGLAS ESTRICTAS (OBLIGATORIAS):\n"
        "1. CUPO TEMÁTICO EXACTO: devolvé 4 historias de arquitectura, 4 de diseno, 4 de ia, 4 de filosofia, 4 de gobiernos y 4 de argentina (4 x 6 = 24). Nunca superes 5 historias de un mismo tema.\n"
        "2. RÚBRICA DE SUBTEMAS POR TEMÁTICA (seguila con rigor estricto; priorizá 'prioritize' y descartá 'exclude'):\n"
        f"{json.dumps(subtopic_rubric, ensure_ascii=False)}\n"
        "3. Agrupá en un mismo cluster artículos que cubran el MISMO hecho aunque estén en idiomas distintos (inglés, español o japonés) o en regiones distintas.\n"
        "4. Priorizá historias con múltiples fuentes, medios de tier 1 (Divisare, Arquitectura Viva, Metalocus, AXIS, Casa BRUTUS, Gooood, VM SPACE, Design Indaba, magCulture, Ethic, El País Ideas, Revista Anfibia, Aeon, El Orden Mundial, The Conversation, Bustler) y contraste entre voces locales y prensa occidental.\n"
        "5. Incluí historias de las 6 regiones (america_sur, america_norte, europa, asia_oriental, asia_occidental, africa) cuando haya notas disponibles.\n"
        "6. Asigná a cada cluster un campo 'subtopic' corto (1 a 3 palabras en español, ej. 'Concursos', 'Urbanismo', 'Tipografía', 'Exhibiciones CABA', 'Flujos de trabajo', 'Crítica social', 'Geopolítica', 'Universidad y ciencia').\n"
        f"7. Descartá estos patrones: {json.dumps(deprioritized, ensure_ascii=False)}\n"
        f"8. Ejemplos que el usuario marcó como 'No me interesa': {json.dumps(dismissed, ensure_ascii=False)}\n\n"
        'Devolvé JSON estricto con este formato: {"clusters": [{"topic": "arquitectura|diseno|ia|filosofia|gobiernos|argentina", "subtopic": "Etiqueta corta 1-3 palabras", "region": "america_sur|america_norte|europa|asia_oriental|asia_occidental|africa", "article_indices": [0, 14]}]}\n\n'
        f"ARTÍCULOS:\n{json.dumps(compact_pool, ensure_ascii=False)}"
    )

    for model in _get_models(api_key):
        try:
            raw = _call_gemini(prompt, api_key, model)
            if not raw:
                continue
            parsed = json.loads(raw)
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
        "Regla de rigor: basate ÚNICAMENTE en los titulares y extractos provistos; nunca inventes cifras, citas ni hechos ausentes.\n\n"
        "Devolvé JSON estricto con la clave 'stories' (un objeto por cada id recibido):\n"
        "{\n"
        '  "stories": [\n'
        "    {\n"
        '      "id": "igual al recibido",\n'
        '      "subtopic": "Etiqueta corta de 1 a 3 palabras en español (ej. Concursos, Urbanismo, Detalle, Tipografía, Exhibiciones, Flujos de trabajo, Crítica social, Historia de las ideas, Geopolítica, Universidad y ciencia)",\n'
        '      "headline_es": "Titular descriptivo y claro SIEMPRE en español rioplatense (máx 105 caracteres; traducir obligatoriamente si viene en inglés, japonés u otro idioma)",\n'
        '      "plain_tldr": "Frase ultra simple y directa que complete la idea \'Trata sobre ...\' (SIN escribir las palabras \'Trata sobre\', empezando en minúscula, máx 115 caracteres, explicando en criollo qué pasó para que el lector decida en 2 segundos si le importa).",\n'
        '      "summary_neutral": "Síntesis factual de 2 a 3 oraciones con lo confirmado entre fuentes.",\n'
        '      "key_points": ["Punto desarrollado 1 en español con datos, actores o argumentos concretos tomados del extracto (1 oración completa).", "Punto desarrollado 2.", "Punto desarrollado 3.", "Punto desarrollado 4 (opcional si el extracto aporta contexto suficiente)."],\n'
        '      "framing_comparison": "1 a 2 oraciones contrastando qué enfatiza, cita u omite cada medio (incluyendo contraste geográfico si hay voces locales vs occidentales).",\n'
        '      "blindspot_reason": "Si is_blindspot es true, explicar en 1 oración qué lado o enfoque falta; sino cadena vacía.",\n'
        '      "disciplinary_lenses": {\n'
        '        "pr_vs_critique": "Uno de: Comunicado / PR | Cobertura informativa | Crítica independiente (solo si model == disciplinary, sino null)",\n'
        '        "hype_vs_evidence": "Uno de: Alto hype | Equilibrado | Basado en evidencia (solo si model == disciplinary, sino null)",\n'
        '        "primary_source": "Uno de: Cita fuente primaria | Mixto | Refrito secundario (solo si model == disciplinary, sino null)",\n'
        '        "lens_note": "Justificación técnica breve en 1 oración (solo si model == disciplinary, sino cadena vacía)"\n'
        "      }\n"
        "    }\n"
        "  ]\n"
        "}\n\n"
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
    if not story.get("framing_comparison"):
        if story["source_count"] > 1:
            names = ", ".join(a["source_name"] for a in story["articles"][:4])
            story["framing_comparison"] = f"Cubierto en paralelo por {names}. Contrastá los titulares originales para ver qué destaca cada redacción."
        else:
            story["framing_comparison"] = f"Por ahora reportado por {lead['source_name']}. Conviene verificar si otros medios suman cobertura."

    if story["analysis_model"] == "disciplinary" and not story.get("disciplinary_lenses"):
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
    batch_size = 8
    by_id = {s["id"]: s for s in stories}

    for i in range(0, len(stories), batch_size):
        batch = stories[i : i + batch_size]
        prompt = _build_batch_prompt(batch)
        parsed = None

        candidate_models = ([active_model] if active_model else []) + [
            m for m in models_to_try if m != active_model
        ]

        for attempt in range(2):
            for model in candidate_models:
                try:
                    raw_text = _call_gemini(prompt, api_key, model)
                    if raw_text is None:
                        continue
                    candidate_parsed = json.loads(raw_text)
                    if isinstance(candidate_parsed.get("stories"), list) and candidate_parsed["stories"]:
                        parsed = candidate_parsed
                        active_model = model
                        break
                except Exception as exc:
                    print(f"[llm_analyzer] Error con {model} en lote {i // batch_size + 1} (intento {attempt + 1}): {exc}")
            if parsed is not None:
                break
            if attempt == 0:
                print(f"[llm_analyzer] Reintentando lote {i // batch_size + 1} tras pausa de 15s...")
                time.sleep(15)

        if parsed:
            for item in parsed.get("stories", []):
                sid = item.get("id")
                if sid not in by_id:
                    continue
                target = by_id[sid]
                for field in ("subtopic", "headline_es", "plain_tldr", "summary_neutral", "framing_comparison", "blindspot_reason"):
                    if item.get(field):
                        val = str(item[field]).strip()
                        target[field] = _clean_plain_tldr(val) if field == "plain_tldr" else val
                kps = item.get("key_points")
                if isinstance(kps, list):
                    clean_kps = [str(p).strip() for p in kps if str(p).strip()][:4]
                    if clean_kps:
                        target["key_points"] = clean_kps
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
            time.sleep(8)

    return stories, f"gemini:{active_model}" if active_model else "deterministic_fallback"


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

    for model in _get_models(api_key):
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
