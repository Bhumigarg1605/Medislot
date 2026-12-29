from __future__ import annotations

import logging
import re
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

logger = logging.getLogger(__name__)


def get_nlp() -> Any:
    """Lightweight placeholder kept for backwards compatibility."""
    return None


def process_concern(text: str) -> str:
    cleaned = (text or "").strip().lower()
    terms = re.findall(r"[a-z0-9]+", cleaned)
    return " ".join(terms) if terms else cleaned


def get_sentence_model() -> Any:
    """Lightweight placeholder kept for backwards compatibility."""
    return None


def semantic_scores(query: str, texts: list[str]) -> list[float]:
    if not texts:
        return []
    try:
        processed_query = process_concern(query)
        processed_texts = [process_concern(t) for t in texts]

        corpus = [processed_query, *processed_texts]
        vectorizer = TfidfVectorizer(ngram_range=(1, 2), stop_words="english")
        tfidf_matrix = vectorizer.fit_transform(corpus)

        similarities = cosine_similarity(tfidf_matrix[0:1], tfidf_matrix[1:])[0]
        return np.clip(similarities, -1.0, 1.0).astype(float).tolist()
    except Exception:
        logger.exception("Lightweight similarity scoring failed; returning neutral scores")
        return [0.0 for _ in texts]
