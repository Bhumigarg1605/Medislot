from __future__ import annotations

import re

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity


def process_concern(text: str) -> str:
    """Normalize words without loading a language model."""
    return " ".join(re.findall(r"[^\W_]+", text.casefold(), flags=re.UNICODE))


def semantic_scores(query: str, texts: list[str]) -> list[float]:
    """Return finite TF-IDF cosine similarities for the supplied documents."""
    if not texts:
        return []
    documents = [process_concern(query), *(process_concern(text) for text in texts)]
    if not any(documents):
        return [0.0] * len(texts)
    vectorizer = TfidfVectorizer(ngram_range=(1, 2), token_pattern=r"(?u)\b\w+\b")
    matrix = vectorizer.fit_transform(documents)
    scores = cosine_similarity(matrix[:1], matrix[1:]).ravel()
    return np.clip(np.nan_to_num(scores, nan=0.0, posinf=0.0, neginf=0.0), 0.0, 1.0).tolist()
