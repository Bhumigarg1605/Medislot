from __future__ import annotations

import logging
import os
from threading import Lock
from typing import Any

import numpy as np
import spacy
from fastapi import HTTPException
from sentence_transformers import SentenceTransformer

logger = logging.getLogger(__name__)
_model: SentenceTransformer | None = None
_model_lock = Lock()
_nlp: Any | None = None


def get_nlp() -> Any:
    global _nlp
    if _nlp is None:
        try:
            _nlp = spacy.load(os.getenv("SPACY_MODEL", "en_core_web_sm"))
        except OSError:
            logger.warning("spaCy model is not installed; using the English tokenizer pipeline")
            _nlp = spacy.blank("en")
            _nlp.add_pipe("sentencizer")
    return _nlp


def process_concern(text: str) -> str:
    doc = get_nlp()(text.strip())
    terms = [token.lemma_.lower() if token.lemma_ else token.text.lower() for token in doc if not token.is_space and not token.is_punct]
    return " ".join(terms) if terms else text.strip()


def get_sentence_model() -> SentenceTransformer:
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                model_name = os.getenv("SENTENCE_TRANSFORMER_MODEL", "all-MiniLM-L6-v2")
                try:
                    _model = SentenceTransformer(model_name)
                except Exception as exc:
                    logger.exception("Could not load sentence transformer model %s", model_name)
                    raise HTTPException(status_code=503, detail="Semantic recommendation model is unavailable") from exc
    return _model


def semantic_scores(query: str, texts: list[str]) -> list[float]:
    if not texts:
        return []
    try:
        model = get_sentence_model()
        vectors = model.encode([query, *texts], normalize_embeddings=True, convert_to_numpy=True)
        return np.clip(vectors[1:] @ vectors[0], -1.0, 1.0).astype(float).tolist()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Semantic encoding failed")
        raise HTTPException(status_code=503, detail="Semantic recommendation is temporarily unavailable") from exc
