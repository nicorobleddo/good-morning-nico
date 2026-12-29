"""
Orquestador principal de ediciones v3 para good morning Nico!.
- Lee config/topics.json, config/sources.json, config/preferences.json y config/watchlist.json.
- Descarga feeds RSS de 6 regiones del mundo + Argentina/BA (incl. SCA/FADEA y Museos CABA).
- Resuelve URLs reales de Google News RSS hacia el medio final cuando es posible.
- Agrupa eventos de forma semántica multilingüe (EN + JA + ES) vía Gemini Flash.
- Extrae og:image y primeros párrafos públicos de hasta 3 fuentes por historia.
- Genera claves desarrolladas, contexto previo, posturas enfrentadas, citas textuales verificadas y detector de gacetilla.
- Mantiene memoria longitudinal de 30 días (public/data/history_index.json), Cruce del día y Agenda abierta de concursos/muestras.
- Genera public/data/edition.json, factchecks.json, history_index.json y edition_data.js.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import feedparser
import requests
from bs4 import BeautifulSoup
from dateutil import parser as date_parser

from factcheck_ar import collect_factchecks
from llm_analyzer import (
    enrich_factchecks,
    enrich_stories,
    generate_editorial_extras,
    semantic_cluster_articles,
)

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"
DATA_DIR = ROOT / "public" / "data"

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
WESTERN_REGIONS = {"america_norte", "europa"}
STOPWORDS = {
    "the", "and", "for", "with", "that", "from", "this", "into", "over", "after", "about",
    "your", "have", "will", "more", "says", "said", "new", "how", "why", "what", "when",
    "where", "their", "they", "been", "could", "would", "should", "against", "under",
    "para", "como", "sobre", "tras", "entre", "desde", "hasta", "pero", "este", "esta",
    "estos", "estas", "todo", "toda", "todos", "todas", "unas", "unos", "porque",
    "donde", "cuando", "quien", "ante", "bajo", "contra", "hacia", "segun", "según",
    "luego", "antes", "despues", "después", "ahora", "tiene", "tienen", "puede", "pueden",
    "argentina", "buenos", "aires", "gobierno", "mundo", "news", "world", "design", "architecture",
}

AGENDA_KEYWORDS = (
    "competition", "concurso", "open call", "convocatoria", "prize", "award", "premio",
    "biennale", "bienal", "triennale", "exhibition", "muestra", "exhibición", "exhibicion",
    "fellowship", "beca", "residency", "residencia", "call for entries", "shortlist",
    "malba", "proa", "museo moderno", "fadea", "socearq", "deadline", "inscripción", "inscripcion",
)
AGENDA_SOURCE_IDS = {
    "bustler-competitions",
    "sca-fadea-concursos",
    "museos-muestras-caba",
    "moderna-ba",
    "eflux",
    "metalocus",
    "archinect",
    "designindaba",
    "arquitectura-viva",
}


def load_json(path: Path, default: dict[str, Any] | None = None) -> dict[str, Any]:
    if not path.exists():
        return default or {}
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def clean_html(raw: str | None) -> str:
    if not raw:
        return ""
    soup = BeautifulSoup(raw, "html.parser")
    text = soup.get_text(" ", strip=True)
    return re.sub(r"\s+", " ", text).strip()


def tokenize(text: str) -> set[str]:
    low = (text or "").lower()
    low = re.sub(r"[^\wáéíóúñü\s]", " ", low)
    return {t for t in low.split() if len(t) >= 4 and t not in STOPWORDS}


def resolve_google_news_url(article_url: str, headers: dict[str, str]) -> str:
    """
    Intenta resolver una URL intermedia de news.google.com/rss/articles/... hacia la URL canónica del medio.
    Si falla o cambia el esquema de Google, devuelve la URL original sin romper la corrida.
    """
    if "news.google.com" not in (article_url or ""):
        return article_url
    try:
        parsed = urlparse(article_url)
        parts = [p for p in parsed.path.split("/") if p]
        if not parts:
            return article_url
        article_token = parts[-1]

        # Intento 1: decodificación directa de protobuf base64 (formato clásico de Google News)
        try:
            padded = article_token + "=" * (-len(article_token) % 4)
            decoded = base64.urlsafe_b64decode(padded)
            text_dec = decoded.decode("latin-1", errors="ignore")
            m = re.search(r"https?://[^\s\x00-\x1f\"'<>\\]+", text_dec)
            if m and "news.google.com" not in m.group(0):
                candidate = m.group(0).rstrip("\x00\x01\x02\x03\x04\x05\x06\x07\x08\x0b\x0c\x0e\x0f")
                if len(candidate) > 12:
                    return candidate
        except Exception:
            pass

        # Intento 2: endpoint batchexecute oficial de Google News (para tokens AU_yqL...)
        page_resp = requests.get(
            f"https://news.google.com/articles/{article_token}",
            headers=headers,
            timeout=7,
            allow_redirects=True,
        )
        if page_resp.url and "news.google.com" not in page_resp.url and "consent.google.com" not in page_resp.url:
            return page_resp.url
        if page_resp.status_code == 200:
            soup = BeautifulSoup(page_resp.text[:120000], "html.parser")
            c_wiz = soup.select_one("c-wiz > div[jscontroller]")
            if c_wiz and c_wiz.get("data-n-a-sg") and c_wiz.get("data-n-a-ts"):
                sig = c_wiz["data-n-a-sg"]
                ts = c_wiz["data-n-a-ts"]
                req_payload = [
                    "garturlreq",
                    [["X", "X", ["X", "X"], None, None, 1, 1, "US:en", None, 1, None, None, None, None, None, 0, 1],
                     "X", "X", 1, [1, 1, 1], 1, 1, None, 0, 0, None, 0],
                    article_token,
                    int(ts),
                    sig,
                ]
                f_req = json.dumps([[["Fbv4je", json.dumps(req_payload), None, "generic"]]])
                batch_resp = requests.post(
                    "https://news.google.com/_/DotsSplashUi/data/batchexecute",
                    headers={
                        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                        "User-Agent": headers.get("User-Agent", USER_AGENT),
                    },
                    data=f"f.req={quote(f_req)}",
                    timeout=7,
                )
                if batch_resp.status_code == 200:
                    m2 = re.search(r'"garturlres","(https?://[^"\\]+)"', batch_resp.text)
                    if m2:
                        return m2.group(1).replace("\\u003d", "=").replace("\\u0026", "&")
    except Exception:
        pass
    return article_url


def extract_image_from_entry(entry: Any) -> str:
    candidates: list[str] = []
    for m in entry.get("media_content") or []:
        url = (m.get("url") or "").strip()
        mtype = (m.get("type") or "").lower()
        if url and (not mtype or mtype.startswith("image/")):
            candidates.append(url)
    for m in entry.get("media_thumbnail") or []:
        url = (m.get("url") or "").strip()
        if url:
            candidates.append(url)
    for enc in entry.get("enclosures") or []:
        url = (enc.get("href") or enc.get("url") or "").strip()
        etype = (enc.get("type") or "").lower()
        if url and (etype.startswith("image/") or re.search(r"\.(jpe?g|png|webp)(\?|$)", url, re.I)):
            candidates.append(url)

    raw_html = ""
    if entry.get("content"):
        raw_html = entry["content"][0].get("value") or ""
    if not raw_html:
        raw_html = entry.get("summary") or entry.get("description") or ""
    if raw_html and "<img" in raw_html.lower():
        soup = BeautifulSoup(raw_html, "html.parser")
        for img in soup.find_all("img"):
            src = (img.get("src") or img.get("data-src") or "").strip()
            if src.startswith("http") and not any(bad in src.lower() for bad in ["pixel", "tracker", "1x1", "gravatar", "avatar"]):
                candidates.append(src)
                break

    for url in candidates:
        if url.startswith("http://"):
            url = "https://" + url[7:]
        if url.startswith("https://"):
            return url
    return ""


def fetch_article_preview(article_url: str, headers: dict[str, str]) -> tuple[str, str]:
    """Obtiene og:image y los primeros ~1600 caracteres limpios de texto para un análisis profundo."""
    if not article_url or "news.google.com" in article_url:
        return "", ""
    try:
        resp = requests.get(article_url, headers=headers, timeout=8)
        if resp.status_code != 200 or "text/html" not in (resp.headers.get("content-type") or "").lower():
            return "", ""
        soup = BeautifulSoup(resp.text[:95000], "html.parser")
        img_url = ""
        for attr, val in (("property", "og:image"), ("name", "twitter:image")):
            tag = soup.find("meta", attrs={attr: val})
            if tag and tag.get("content") and tag["content"].strip().startswith("http"):
                img_url = tag["content"].strip()
                break
        paragraphs = []
        total_len = 0
        for p in soup.find_all("p"):
            txt = re.sub(r"\s+", " ", p.get_text(" ", strip=True)).strip()
            if len(txt) < 50:
                continue
            paragraphs.append(txt)
            total_len += len(txt)
            if total_len >= 1600:
                break
        return img_url, " ".join(paragraphs)[:1600]
    except Exception:
        return "", ""


def parse_entry_date(entry: Any) -> datetime:
    for key in ("published", "updated", "created"):
        val = entry.get(key)
        if val:
            try:
                dt = date_parser.parse(val)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt.astimezone(timezone.utc)
            except Exception:
                pass
    return datetime.now(timezone.utc)


def assign_topic(article_text: str, source: dict[str, Any], topics_by_id: dict[str, dict[str, Any]]) -> str:
    source_topics = source.get("topics") or ["gobiernos"]
    if len(source_topics) == 1:
        return source_topics[0]
    low = article_text.lower()
    best_topic = source_topics[0]
    best_score = -1
    for tid in source_topics:
        topic_cfg = topics_by_id.get(tid) or {}
        score = sum(1 for kw in topic_cfg.get("keywords", []) if kw.lower() in low)
        if score > best_score:
            best_score = score
            best_topic = tid
    return best_topic


def fetch_all_articles(
    sources: list[dict[str, Any]],
    topics_by_id: dict[str, dict[str, Any]],
    blocked_keywords: list[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    now = datetime.now(timezone.utc)
    articles: list[dict[str, Any]] = []
    source_health: list[dict[str, Any]] = []
    headers = {"User-Agent": USER_AGENT}
    blocked_low = [b.lower().strip() for b in blocked_keywords if b.strip()]

    for src in sources:
        rss_url = src["rss_url"]
        ok = False
        fetched_count = 0
        error_msg = ""

        try:
            resp = requests.get(rss_url, headers=headers, timeout=12)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.content)
            entries = parsed.entries[:14]
            ok = True

            for entry in entries:
                title = clean_html(entry.get("title"))
                link = (entry.get("link") or "").strip()
                if not title or not link:
                    continue
                snippet = clean_html(entry.get("summary") or entry.get("description") or "")[:360]
                combined_low = f"{title} {snippet}".lower()
                if any(b in combined_low for b in blocked_low):
                    continue

                image_url = extract_image_from_entry(entry)
                pub_dt = parse_entry_date(entry)
                topic_id = assign_topic(f"{title} {snippet}", src, topics_by_id)
                max_hours = topics_by_id.get(topic_id, {}).get("max_age_hours", 72)
                if now - pub_dt > timedelta(hours=max_hours):
                    continue

                articles.append({
                    "source_id": src["id"],
                    "source_name": src["name"],
                    "lang": src["lang"],
                    "region": src.get("region", "europa"),
                    "tier": src.get("tier", 2),
                    "longform": bool(src.get("longform", False)),
                    "topic": topic_id,
                    "bias": src["bias"],
                    "bias_source": src["bias_source"],
                    "factuality": src["factuality"],
                    "ownership_type": src["ownership_type"],
                    "owner_detail": src["owner_detail"],
                    "pr_risk": src.get("pr_risk", "medio"),
                    "original_title": title,
                    "snippet": snippet,
                    "body_excerpt": "",
                    "image_url": image_url,
                    "url": link,
                    "published_at": pub_dt.isoformat(),
                    "tokens": tokenize(title),
                })
                fetched_count += 1
        except Exception as exc:
            error_msg = str(exc)[:140]
            print(f"[build_edition] Fallo RSS {src['id']}: {error_msg}")

        source_health.append({
            "id": src["id"],
            "name": src["name"],
            "region": src.get("region", "europa"),
            "tier": src.get("tier", 2),
            "topics": src["topics"],
            "bias": src["bias"],
            "ownership_type": src["ownership_type"],
            "owner_detail": src["owner_detail"],
            "factuality": src["factuality"],
            "pr_risk": src.get("pr_risk", "medio"),
            "status": "ok" if ok and fetched_count > 0 else ("empty" if ok else "error"),
            "articles_fetched": fetched_count,
            "error": error_msg,
        })

    return articles, source_health


def extract_agenda_candidates(articles: list[dict[str, Any]], headers: dict[str, str]) -> list[dict[str, Any]]:
    """Pre-filtra convocatorias, concursos, becas y muestras CABA/globales desde todo el lote escaneado."""
    candidates: list[dict[str, Any]] = []
    seen_titles: set[str] = set()

    for a in articles:
        if a["topic"] not in ("arquitectura", "diseno", "argentina", "filosofia"):
            continue
        hay = f"{a['original_title']} {a.get('snippet', '')}".lower()
        is_agenda_src = a["source_id"] in AGENDA_SOURCE_IDS
        has_kw = any(kw in hay for kw in AGENDA_KEYWORDS)
        if not (has_kw or (is_agenda_src and a["source_id"] in ("bustler-competitions", "sca-fadea-concursos", "museos-muestras-caba"))):
            continue
        key = a["original_title"].lower()[:70]
        if key in seen_titles:
            continue
        seen_titles.add(key)

        if any(w in hay for w in ("muestra", "exhibición", "exhibicion", "exhibition", "malba", "proa", "museo")):
            kind_hint = "Muestra CABA" if a["region"] == "america_sur" else "Exhibición"
        elif any(w in hay for w in ("bienal", "biennale", "triennale", "premio", "award", "prize")):
            kind_hint = "Bienal / Premio"
        elif any(w in hay for w in ("beca", "fellowship", "residency", "residencia")):
            kind_hint = "Beca / Convocatoria"
        else:
            kind_hint = "Concurso"

        loc_hint = "Buenos Aires / Argentina" if a["region"] == "america_sur" else "Internacional"
        priority = (2 if a["region"] == "america_sur" else 1) + (2 if is_agenda_src else 0) + (1 if has_kw else 0)
        candidates.append({
            "priority": priority,
            "source_name": a["source_name"],
            "region": a["region"],
            "kind_hint": kind_hint,
            "location_hint": loc_hint,
            "title": a["original_title"],
            "snippet": a.get("snippet") or "",
            "url": a["url"],
            "published_at": a["published_at"],
        })

    candidates.sort(key=lambda c: (c["priority"], c["published_at"]), reverse=True)
    top = candidates[:18]
    # Resolver URLs de Google News en los candidatos top de agenda
    for c in top[:10]:
        if "news.google.com" in c["url"]:
            c["url"] = resolve_google_news_url(c["url"], headers)
    return top


def jaccard_similarity(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter < 2:
        return 0.0
    union = len(a | b)
    return inter / union if union else 0.0


def lexical_cluster_articles(
    articles: list[dict[str, Any]],
    topics_by_id: dict[str, dict[str, Any]],
    max_per_topic: int = 4,
) -> list[dict[str, Any]]:
    by_topic: dict[str, list[dict[str, Any]]] = {}
    for art in articles:
        by_topic.setdefault(art["topic"], []).append(art)

    all_stories: list[dict[str, Any]] = []
    for topic_id, topic_articles in by_topic.items():
        topic_articles.sort(key=lambda x: (-x.get("tier", 2), x["published_at"]), reverse=True)
        clusters: list[list[dict[str, Any]]] = []
        cluster_tokens: list[set[str]] = []

        for art in topic_articles:
            placed = False
            for idx, c_toks in enumerate(cluster_tokens):
                existing_sources = {x["source_id"] for x in clusters[idx]}
                if art["source_id"] in existing_sources:
                    continue
                sim = jaccard_similarity(art["tokens"], c_toks)
                overlap = len(art["tokens"] & c_toks)
                if sim >= 0.24 or overlap >= 3:
                    clusters[idx].append(art)
                    cluster_tokens[idx] = c_toks | art["tokens"]
                    placed = True
                    break
            if not placed:
                clusters.append([art])
                cluster_tokens.append(set(art["tokens"]))

        clusters.sort(
            key=lambda c: (len(c), max(-x.get("tier", 2) for x in c), max(x["published_at"] for x in c)),
            reverse=True,
        )
        topic_model = topics_by_id.get(topic_id, {}).get("model", "disciplinary")
        for c in clusters[:max_per_topic]:
            region = Counter(x["region"] for x in c).most_common(1)[0][0]
            all_stories.append(build_story_object(c, topic_id, topic_model, region))

    all_stories.sort(key=lambda s: (s["source_count"], s["published_at"]), reverse=True)
    return all_stories


def build_story_object(
    cluster: list[dict[str, Any]],
    topic_id: str,
    analysis_model: str,
    region: str,
    subtopic: str = "",
) -> dict[str, Any]:
    clean_articles = []
    for a in sorted(cluster, key=lambda x: (x.get("tier", 2), -len(x.get("image_url") or ""))):
        copy = {k: v for k, v in a.items() if k != "tokens"}
        clean_articles.append(copy)

    source_count = len(clean_articles)
    bias_counts = Counter(a["bias"] for a in clean_articles)
    left_n = bias_counts["left"] + bias_counts["lean_left"]
    center_n = bias_counts["center"]
    right_n = bias_counts["lean_right"] + bias_counts["right"]

    bias_breakdown = {
        "left": round((left_n / source_count) * 100),
        "center": round((center_n / source_count) * 100),
        "right": round((right_n / source_count) * 100),
        "counts": {
            "left": bias_counts["left"],
            "lean_left": bias_counts["lean_left"],
            "center": bias_counts["center"],
            "lean_right": bias_counts["lean_right"],
            "right": bias_counts["right"],
        },
    }
    diff = 100 - (bias_breakdown["left"] + bias_breakdown["center"] + bias_breakdown["right"])
    if diff != 0:
        bias_breakdown["center"] = max(0, bias_breakdown["center"] + diff)

    ownership_counts = Counter(a["ownership_type"] for a in clean_articles)
    ownership_breakdown = [
        {"type": k, "count": v, "pct": round((v / source_count) * 100)}
        for k, v in ownership_counts.most_common()
    ]

    source_regions = {a.get("region", "europa") for a in clean_articles}
    if region not in WESTERN_REGIONS:
        if source_regions.issubset(WESTERN_REGIONS):
            geo_coverage = "Solo prensa occidental (sin voz local)"
        elif source_regions & WESTERN_REGIONS:
            geo_coverage = "Contraste local + prensa occidental"
        else:
            geo_coverage = "Voces locales de la región"
    else:
        geo_coverage = "Cobertura regional directa"

    fact_rank = {"very_high": 4, "high": 3, "mixed_high": 2, "mixed": 1}
    avg_fact = sum(fact_rank.get(a["factuality"], 2) for a in clean_articles) / source_count
    if avg_fact >= 3.5:
        factuality_summary = "Muy alta"
    elif avg_fact >= 2.6:
        factuality_summary = "Alta"
    elif avg_fact >= 1.8:
        factuality_summary = "Media-Alta"
    else:
        factuality_summary = "Mixta"

    is_blindspot = False
    blindspot_side = None
    if analysis_model == "political":
        if source_count >= 2:
            if bias_breakdown["left"] >= 75 and right_n == 0:
                is_blindspot, blindspot_side = True, "left"
            elif bias_breakdown["right"] >= 75 and left_n == 0:
                is_blindspot, blindspot_side = True, "right"
        elif source_count == 1 and clean_articles[0]["bias"] in ("left", "right"):
            is_blindspot, blindspot_side = True, clean_articles[0]["bias"]
    else:
        pr_risks = [a["pr_risk"] for a in clean_articles]
        if all(r == "alto" for r in pr_risks):
            is_blindspot, blindspot_side = True, "pr_only"
        elif source_count == 1 and pr_risks[0] == "bajo" and clean_articles[0]["ownership_type"] in ("independiente", "sin_fines_de_lucro"):
            is_blindspot, blindspot_side = True, "critique_only"

    seed = f"{topic_id}:{clean_articles[0]['url']}"
    story_id = "st-" + hashlib.sha1(seed.encode("utf-8")).hexdigest()[:10]
    lead_image = next((a.get("image_url") for a in clean_articles if a.get("image_url")), "")
    is_longform = any(a.get("longform") for a in clean_articles)

    return {
        "id": story_id,
        "topic": topic_id,
        "subtopic": subtopic,
        "region": region,
        "geo_coverage": geo_coverage,
        "analysis_model": analysis_model,
        "is_longform": is_longform,
        "published_at": clean_articles[0]["published_at"],
        "source_count": source_count,
        "lead_image": lead_image,
        "headline_es": "",
        "plain_tldr": "",
        "summary_neutral": "",
        "key_points": [],
        "historical_context": "",
        "opposing_views": [],
        "key_quotes": [],
        "framing_comparison": "",
        "bias_breakdown": bias_breakdown,
        "ownership_breakdown": ownership_breakdown,
        "factuality_summary": factuality_summary,
        "disciplinary_lenses": None,
        "pr_originality": None,
        "is_blindspot": is_blindspot,
        "blindspot_side": blindspot_side,
        "blindspot_reason": "",
        "thread_label": "",
        "thread_day_span": 0,
        "thread_update_note": "",
        "timeline": [],
        "articles": clean_articles,
    }


def load_history_index(now_utc: datetime) -> list[dict[str, Any]]:
    raw = load_json(DATA_DIR / "history_index.json", default={"entries": []})
    entries = raw.get("entries") if isinstance(raw, dict) else []
    if not isinstance(entries, list):
        return []
    cutoff = (now_utc - timedelta(days=30)).strftime("%Y-%m-%d")
    return [e for e in entries if isinstance(e, dict) and (e.get("date") or "") >= cutoff]


def apply_thread_links_and_update_history(
    stories: list[dict[str, Any]],
    history_entries: list[dict[str, Any]],
    thread_links: list[dict[str, Any]],
    today_date_ar: str,
) -> tuple[list[dict[str, Any]], list[str]]:
    by_hid = {h["id"]: h for h in history_entries if h.get("id")}
    by_sid = {s["id"]: s for s in stories}
    evolving_ids: list[str] = []

    for link in thread_links:
        sid = link.get("story_id")
        if sid not in by_sid:
            continue
        story = by_sid[sid]
        matched = [by_hid[m] for m in (link.get("matched_history_ids") or []) if m in by_hid and by_hid[m].get("date") != today_date_ar]
        if not matched:
            continue
        matched.sort(key=lambda x: x.get("date", ""))
        try:
            first_dt = datetime.strptime(matched[0]["date"], "%Y-%m-%d")
            today_dt = datetime.strptime(today_date_ar, "%Y-%m-%d")
            day_span = max(2, (today_dt - first_dt).days + 1)
        except Exception:
            day_span = 2

        timeline = [
            {
                "date": m.get("date", ""),
                "headline": m.get("headline", ""),
                "summary": m.get("tldr", ""),
                "url": m.get("url", ""),
            }
            for m in matched[-4:]
        ]
        story["thread_label"] = link.get("thread_label") or story.get("subtopic") or "Hilo en curso"
        story["thread_day_span"] = day_span
        story["thread_update_note"] = link.get("what_changed") or ""
        story["timeline"] = timeline
        evolving_ids.append(sid)

    # Incorporar historias de hoy al índice histórico de 30 días (sin duplicar ids)
    updated_map = {h["id"]: h for h in history_entries if h.get("id")}
    for s in stories:
        updated_map[s["id"]] = {
            "id": s["id"],
            "date": today_date_ar,
            "topic": s["topic"],
            "subtopic": s.get("subtopic", ""),
            "region": s.get("region", ""),
            "headline": s.get("headline_es", ""),
            "tldr": s.get("plain_tldr", ""),
            "url": s["articles"][0]["url"] if s.get("articles") else "",
            "sources": [a["source_name"] for a in (s.get("articles") or [])[:3]],
        }
    updated_list = sorted(updated_map.values(), key=lambda x: x.get("date", ""))[-260:]
    return updated_list, evolving_ids


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    topics_cfg = load_json(CONFIG_DIR / "topics.json")
    sources_cfg = load_json(CONFIG_DIR / "sources.json")
    prefs_cfg = load_json(CONFIG_DIR / "preferences.json", default={})
    watchlist_cfg = load_json(CONFIG_DIR / "watchlist.json", default={"threads": []})
    topics_by_id = {t["id"]: t for t in topics_cfg["topics"]}

    print("[build_edition] Recolectando feeds RSS de 6 regiones...")
    articles, source_health = fetch_all_articles(
        sources_cfg["sources"],
        topics_by_id,
        prefs_cfg.get("blocked_keywords") or [],
    )
    print(f"[build_edition] Artículos recientes válidos: {len(articles)}")

    stories: list[dict[str, Any]] = []
    sem_clusters = semantic_cluster_articles(articles, prefs_cfg, watchlist=watchlist_cfg, max_clusters=24)
    if sem_clusters:
        for cl in sem_clusters:
            idxs = [i for i in (cl.get("article_indices") or []) if isinstance(i, int) and 0 <= i < len(articles)]
            if not idxs:
                continue
            cluster_arts = []
            seen_src = set()
            for i in idxs:
                a = articles[i]
                if a["source_id"] in seen_src:
                    continue
                seen_src.add(a["source_id"])
                cluster_arts.append(a)
            if not cluster_arts:
                continue
            tid = cl.get("topic") if cl.get("topic") in topics_by_id else cluster_arts[0]["topic"]
            reg = cl.get("region") or cluster_arts[0]["region"]
            sub = str(cl.get("subtopic") or "").strip()
            model = topics_by_id[tid]["model"]
            stories.append(build_story_object(cluster_arts, tid, model, reg, subtopic=sub))
        print(f"[build_edition] Clustering semántico multilingüe: {len(stories)} historias")

    if not stories:
        stories = lexical_cluster_articles(articles, topics_by_id, max_per_topic=4)
        print(f"[build_edition] Clustering léxico de respaldo: {len(stories)} historias")

    # Resolver URLs de Google News + enriquecer og:image y primeros párrafos
    headers = {"User-Agent": USER_AGENT}
    resolved_gn_count = 0
    for s in stories[:24]:
        for art in s["articles"][:3]:
            if "news.google.com" in (art.get("url") or ""):
                new_url = resolve_google_news_url(art["url"], headers)
                if new_url != art["url"]:
                    art["url"] = new_url
                    resolved_gn_count += 1
            img, excerpt = fetch_article_preview(art["url"], headers)
            if img and not art.get("image_url"):
                art["image_url"] = img
            if img and not s.get("lead_image"):
                s["lead_image"] = img
            if excerpt:
                art["body_excerpt"] = excerpt
    if resolved_gn_count:
        print(f"[build_edition] URLs de Google News resueltas al medio final: {resolved_gn_count}")

    stories, llm_mode = enrich_stories(stories)
    print(f"[build_edition] Análisis completado ({llm_mode})")

    now_utc = datetime.now(timezone.utc)
    ar_tz = timezone(timedelta(hours=-3))
    now_ar = now_utc.astimezone(ar_tz)
    today_date_ar = now_ar.strftime("%Y-%m-%d")

    # Capa editorial v3: Memoria 30 días + Cruce del día + Agenda abierta
    history_entries = load_history_index(now_utc)
    agenda_candidates = extract_agenda_candidates(articles, headers)
    print(f"[build_edition] Candidatos de Agenda abierta detectados: {len(agenda_candidates)} | Memoria 30d: {len(history_entries)} entradas")
    extras = generate_editorial_extras(stories, history_entries, agenda_candidates)

    updated_history, evolving_ids = apply_thread_links_and_update_history(
        stories,
        history_entries,
        extras.get("thread_links") or [],
        today_date_ar,
    )

    print("[build_edition] Recolectando Top 10 verificaciones AR/BA...")
    factchecks = collect_factchecks(limit=10)
    factchecks = enrich_factchecks(factchecks)

    longform_story_id = next((s["id"] for s in stories if s.get("is_longform")), stories[0]["id"] if stories else "")
    edition_label = "Edición Matutina" if now_ar.hour < 14 else "Edición Vespertina"

    edition_payload = {
        "schema_version": "3.0",
        "generated_at": now_utc.isoformat(),
        "edition_date_ar": today_date_ar,
        "edition_time_ar": now_ar.strftime("%H:%M ART"),
        "edition_label": edition_label,
        "llm_mode": llm_mode,
        "longform_story_id": longform_story_id,
        "cross_connection": extras.get("cross_connection"),
        "agenda_items": extras.get("agenda_items") or [],
        "evolving_story_ids": evolving_ids,
        "stats": {
            "total_stories": len(stories),
            "multi_source_stories": sum(1 for s in stories if s["source_count"] >= 2),
            "blindspot_stories": sum(1 for s in stories if s["is_blindspot"]),
            "evolving_stories": len(evolving_ids),
            "agenda_items_count": len(extras.get("agenda_items") or []),
            "sources_active": sum(1 for h in source_health if h["status"] == "ok"),
            "sources_total": len(source_health),
            "total_articles_scanned": len(articles),
        },
        "stories": stories,
        "source_health": source_health,
    }

    history_payload = {
        "schema_version": "1.0",
        "updated_at": now_utc.isoformat(),
        "window_days": 30,
        "entries": updated_history,
    }

    (DATA_DIR / "edition.json").write_text(json.dumps(edition_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "factchecks.json").write_text(json.dumps(factchecks, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA_DIR / "history_index.json").write_text(json.dumps(history_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    bootstrap = {
        "edition": edition_payload,
        "factchecks": factchecks,
        "history_index": history_payload,
        "topics": topics_cfg,
        "sources": sources_cfg,
        "preferences": prefs_cfg,
        "watchlist": watchlist_cfg,
    }
    (DATA_DIR / "edition_data.js").write_text(
        "window.CRITERIO_BOOTSTRAP = " + json.dumps(bootstrap, ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )
    print("[build_edition] Archivos v3 escritos en public/data/")


if __name__ == "__main__":
    main()
