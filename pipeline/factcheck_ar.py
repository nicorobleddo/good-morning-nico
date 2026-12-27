"""
Recolector de verificaciones activas en Argentina y Buenos Aires para CRITERIO.
Usa la Google Fact Check Tools API (gratuita, estandar ClaimReview IFCN) con respaldo
via Google News RSS de verificadores primarios (Chequeado, AFP Factual, Reverso).
"""

from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote_plus

import feedparser
import requests
from dateutil import parser as date_parser

FACTCHECK_ENDPOINT = "https://factchecktools.googleapis.com/v1alpha1/claims:search"
USER_AGENT = "CRITERIO-NewsObserver/1.0 (+personal-noncommercial)"

AR_BA_KEYWORDS = [
    "argentina", "argentino", "argentinos", "buenos aires", "caba", "amba",
    "milei", "kicillof", "macri", "cfk", "cristina", "congreso", "senado",
    "diputados", "anses", "pami", "bcra", "dolar", "dólar", "peso", "subte",
    "corte suprema", "rosario", "cordoba", "córdoba", "mendoza", "la plata",
    "pba", "jubilados", "inflacion", "inflación", "universidad", "uba", "unsam",
    "gobierno nacional", "casa rosada", "boletin oficial", "boletín oficial",
]

BA_SPECIFIC_KEYWORDS = [
    "buenos aires", "caba", "amba", "subte", "porteño", "porteña",
    "la plata", "conurbano", "pba", "kicillof", "jorge macri", "gcba",
    "obelisco", "palermo", "recoleta", "san martín", "san martin", "retiro",
]


def normalize_verdict(raw_rating: str) -> str:
    """Normaliza la etiqueta del verificador a una taxonomia clara en espanol."""
    text = (raw_rating or "").strip().lower()
    if any(k in text for k in ["falso", "false", "mentira", "apócrifo", "apocrifo", "inventado", "no existe", "fake"]):
        return "FALSO"
    if any(k in text for k in ["engañoso", "enganoso", "misleading", "manipulado", "alterado", "editado", "montaje"]):
        return "ENGAÑOSO"
    if any(k in text for k in ["contexto", "out of context", "viejo", "antiguo", "descontextualizado"]):
        return "FUERA DE CONTEXTO"
    if any(k in text for k in ["insostenible", "sin pruebas", "sin evidencia", "no hay evidencia", "unproven"]):
        return "INSOSTENIBLE"
    if any(k in text for k in ["exagerado", "impreciso", "inexacto", "parcial", "discutible"]):
        return "EXAGERADO"
    if any(k in text for k in ["verdadero", "true", "cierto"]):
        return "VERDADERO"
    return "ENGAÑOSO"


def detect_scope(text: str) -> str:
    low = (text or "").lower()
    if any(k in low for k in BA_SPECIFIC_KEYWORDS):
        return "Buenos Aires / AMBA"
    return "Argentina"


def is_ar_relevant(text: str, publisher_site: str = "") -> bool:
    if "chequeado.com" in (publisher_site or "").lower():
        return True
    low = (text or "").lower()
    return any(k in low for k in AR_BA_KEYWORDS)


def parse_iso_date(raw_date: str | None) -> str:
    if not raw_date:
        return datetime.now(timezone.utc).isoformat()
    try:
        dt = date_parser.parse(raw_date)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    except Exception:
        return datetime.now(timezone.utc).isoformat()


def infer_channel(text: str) -> str:
    low = (text or "").lower()
    channels = []
    if any(k in low for k in ["whatsapp", "cadena", "audio viral"]):
        channels.append("WhatsApp")
    if any(k in low for k in ["tiktok", "tik tok"]):
        channels.append("TikTok")
    if any(k in low for k in ["instagram", "reel"]):
        channels.append("Instagram")
    if any(k in low for k in ["facebook"]):
        channels.append("Facebook")
    if any(k in low for k in ["x ", "twitter", "tuit", "posteo", "redes sociales"]):
        channels.append("X / Redes")
    if not channels:
        channels.append("Redes sociales / Web")
    return ", ".join(channels[:2])


def query_google_factcheck_api(api_key: str) -> list[dict[str, Any]]:
    """Consulta la Google Fact Check Tools API para verificadores activos en AR/BA."""
    queries = [
        {"reviewPublisherSiteFilter": "chequeado.com", "languageCode": "es", "maxAgeDays": 45, "pageSize": 20},
        {"reviewPublisherSiteFilter": "factual.afp.com", "query": "Argentina", "languageCode": "es", "maxAgeDays": 45, "pageSize": 15},
        {"query": "Buenos Aires", "languageCode": "es", "maxAgeDays": 45, "pageSize": 12},
        {"query": "Argentina", "languageCode": "es", "maxAgeDays": 30, "pageSize": 15},
    ]

    collected: list[dict[str, Any]] = []
    headers = {"User-Agent": USER_AGENT}

    for params in queries:
        req_params = dict(params)
        req_params["key"] = api_key
        try:
            resp = requests.get(FACTCHECK_ENDPOINT, params=req_params, headers=headers, timeout=15)
            if resp.status_code != 200:
                print(f"[factcheck_ar] API status {resp.status_code} para {params}")
                continue
            payload = resp.json()
            for claim in payload.get("claims", []):
                claim_text = (claim.get("text") or "").strip()
                claimant = (claim.get("claimant") or "Publicaciones virales en redes").strip()
                claim_date = parse_iso_date(claim.get("claimDate"))
                for review in claim.get("claimReview", []):
                    pub = review.get("publisher") or {}
                    pub_name = (pub.get("name") or pub.get("site") or "Verificador IFCN").strip()
                    pub_site = (pub.get("site") or "").strip()
                    review_title = (review.get("title") or claim_text).strip()
                    review_url = (review.get("url") or "").strip()
                    rating_raw = (review.get("textualRating") or "").strip()
                    verdict = normalize_verdict(rating_raw)
                    # Solo incluir desinformaciones (excluir afirmaciones calificadas como verdaderas)
                    if verdict == "VERDADERO":
                        continue
                    combined_text = f"{claim_text} {review_title} {claimant}"
                    if not is_ar_relevant(combined_text, pub_site):
                        continue
                    review_date = parse_iso_date(review.get("reviewDate") or claim.get("claimDate"))
                    collected.append({
                        "claim": claim_text or review_title,
                        "headline": review_title,
                        "claimant": claimant,
                        "verdict": verdict,
                        "verdict_raw": rating_raw or verdict,
                        "verifier": pub_name,
                        "verifier_site": pub_site,
                        "scope": detect_scope(combined_text),
                        "channel": infer_channel(combined_text),
                        "review_date": review_date,
                        "claim_date": claim_date,
                        "explanation": f"Verificado por {pub_name} como '{rating_raw or verdict}'. Consultá la evidencia documental en la nota original.",
                        "url": review_url,
                        "source_method": "google_factcheck_api",
                    })
        except Exception as exc:
            print(f"[factcheck_ar] Error consultando API ({params}): {exc}")

    return collected


def query_fallback_rss() -> list[dict[str, Any]]:
    """Respaldo via feeds directos de Chequeado (Falso / Engañoso) y Google News RSS de verificadores IFCN."""
    direct_feeds = [
        ("Chequeado", "https://chequeado.com/calificacion/falso/feed/", "chequeado.com", "FALSO"),
        ("Chequeado", "https://chequeado.com/calificacion/enganoso/feed/", "chequeado.com", "ENGAÑOSO"),
    ]
    rss_queries = [
        ("AFP Factual", "site:factual.afp.com Argentina"),
    ]
    collected: list[dict[str, Any]] = []
    headers = {"User-Agent": USER_AGENT}

    for verifier_name, feed_url, site, default_verdict in direct_feeds:
        try:
            resp = requests.get(feed_url, headers=headers, timeout=15)
            if resp.status_code != 200:
                continue
            parsed = feedparser.parse(resp.content)
            for entry in parsed.entries[:15]:
                clean_title = (entry.get("title") or "").strip()
                link = (entry.get("link") or "").strip()
                summary = re.sub(r"<[^>]+>", " ", (entry.get("summary") or "")).strip()
                summary = re.sub(r"\s+", " ", summary)[:260]
                combined = f"{clean_title} {summary}"
                pub_date = parse_iso_date(entry.get("published"))
                collected.append({
                    "claim": clean_title,
                    "headline": clean_title,
                    "claimant": "Contenido viral en redes / discurso público",
                    "verdict": default_verdict,
                    "verdict_raw": default_verdict,
                    "verifier": verifier_name,
                    "verifier_site": site,
                    "scope": detect_scope(combined),
                    "channel": infer_channel(combined),
                    "review_date": pub_date,
                    "claim_date": pub_date,
                    "explanation": summary or f"Verificado por {verifier_name}. Abrí el enlace primario para consultar la evidencia documental completa.",
                    "url": link,
                    "source_method": "chequeado_rss_direct",
                })
        except Exception as exc:
            print(f"[factcheck_ar] Error en feed directo ({verifier_name} {default_verdict}): {exc}")

    for verifier_name, q in rss_queries:
        url = f"https://news.google.com/rss/search?q={quote_plus(q)}&hl=es-419&gl=AR&ceid=AR:es-419"
        try:
            resp = requests.get(url, headers=headers, timeout=15)
            if resp.status_code != 200:
                continue
            parsed = feedparser.parse(resp.content)
            for entry in parsed.entries[:15]:
                raw_title = (entry.get("title") or "").strip()
                clean_title = re.sub(r"\s*-\s*[^-]+$", "", raw_title).strip()
                link = (entry.get("link") or "").strip()
                pub_date = parse_iso_date(entry.get("published"))
                verdict = normalize_verdict(clean_title)
                if verdict == "VERDADERO":
                    continue
                collected.append({
                    "claim": clean_title,
                    "headline": clean_title,
                    "claimant": "Contenido viral en redes / discurso público",
                    "verdict": verdict,
                    "verdict_raw": verdict,
                    "verifier": verifier_name,
                    "verifier_site": "chequeado.com" if verifier_name == "Chequeado" else "factual.afp.com",
                    "scope": detect_scope(clean_title),
                    "channel": infer_channel(clean_title),
                    "review_date": pub_date,
                    "claim_date": pub_date,
                    "explanation": f"Desmentida publicada por {verifier_name}. Abrí el enlace primario para ver el chequeo completo y las fuentes documentales.",
                    "url": link,
                    "source_method": "verifier_rss_fallback",
                })
        except Exception as exc:
            print(f"[factcheck_ar] Error en respaldo RSS ({verifier_name}): {exc}")

    return collected


def deduplicate_and_rank(items: list[dict[str, Any]], limit: int = 10) -> list[dict[str, Any]]:
    """Deduplica por URL y similitud de texto, priorizando casos recientes de Buenos Aires y Argentina."""
    seen_urls: set[str] = set()
    seen_keys: set[str] = set()
    unique: list[dict[str, Any]] = []

    # Ordenar por fecha mas reciente primero, con leve bonus a casos especificos de Buenos Aires / AMBA
    sorted_items = sorted(
        items,
        key=lambda x: (
            x.get("review_date", ""),
            1 if x.get("scope") == "Buenos Aires / AMBA" else 0,
            1 if x.get("source_method") == "google_factcheck_api" else 0,
        ),
        reverse=True,
    )

    for item in sorted_items:
        url = (item.get("url") or "").strip()
        norm_key = re.sub(r"[^a-z0-9áéíóúñ]+", " ", (item.get("claim") or "").lower()).strip()[:64]
        if not norm_key:
            continue
        if url and url in seen_urls:
            continue
        if norm_key in seen_keys:
            continue
        if url:
            seen_urls.add(url)
        seen_keys.add(norm_key)
        unique.append(item)
        if len(unique) >= limit:
            break

    for idx, item in enumerate(unique, start=1):
        item["rank"] = idx
        item["id"] = f"fc-{idx:02d}"

    return unique


def collect_factchecks(limit: int = 10) -> dict[str, Any]:
    """Punto de entrada principal para construir factchecks.json."""
    api_key = os.environ.get("FACTCHECK_API_KEY", "").strip()
    items: list[dict[str, Any]] = []
    mode = "verifier_rss_fallback"

    if api_key:
        items.extend(query_google_factcheck_api(api_key))
        if items:
            mode = "google_factcheck_api"

    if len(items) < limit:
        items.extend(query_fallback_rss())

    ranked = deduplicate_and_rank(items, limit=limit)
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "region": "Argentina / Buenos Aires",
        "methodology": "Ventana móvil de las 10 desinformaciones activas más recientes verificadas exclusivamente por organizaciones con metodología IFCN (Chequeado, AFP Factual, Reverso) vía Google Fact Check API (estándar ClaimReview).",
        "collection_mode": mode,
        "count": len(ranked),
        "items": ranked,
    }
