from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from .medical_knowledge import SPECIALTIES

GENERAL_MEDICINE = "General Medicine (Internal Medicine)"
GENERAL_PRACTICE = "General Practice (MBBS)"
GENERAL_NAMES = {GENERAL_MEDICINE, GENERAL_PRACTICE, "Family Medicine"}

SPELLING = {
    "diabetis": "diabetes", "diabeties": "diabetes", "diabities": "diabetes", "diabet": "diabetes",
    "migrane": "migraine", "migriane": "migraine", "migrain": "migraine",
    "opthalmology": "ophthalmology", "ophthamology": "ophthalmology", "opthamologist": "ophthalmologist",
    "cardilogy": "cardiology", "cardialogy": "cardiology", "cardeac": "cardiac",
    "dermatlogy": "dermatology", "dermatolgy": "dermatology",
    "gynacology": "gynecology", "gynaecology": "gynecology", "gynaecologist": "gynecologist",
    "orthopaedic": "orthopedic", "orthopaedics": "orthopedics",
    "pediatrics": "pediatrics", "paediatrics": "pediatrics", "paediatrician": "pediatrician",
    "diarrhoea": "diarrhea", "haemoglobin": "hemoglobin", "anaemia": "anemia",
    "haematology": "hematology", "haematologist": "hematologist",
    "pulmonlogy": "pulmonology", "gastroentrology": "gastroenterology",
    "nephrolgy": "nephrology", "urolgy": "urology", "endocrinolgy": "endocrinology",
    "physiotheraphy": "physiotherapy", "psychiatrst": "psychiatrist",
}
KEEP_PLURALS = {"diabetes", "arthritis", "psoriasis", "hepatitis", "tinnitus", "dizziness", "insomnia", "copd"}
WORD_VARIANTS = {
    "eyes": "eye", "ears": "ear", "hips": "hip", "legs": "leg", "arms": "arm",
    "hurts": "pain", "hurt": "pain", "painful": "pain", "aching": "ache",
    "swollen": "swelling", "urinating": "urination", "peeing": "urination",
    "blurry": "blurred",
}
STOP_WORDS = set(
    "a an the i am my me we our he she his her they their it is are was were be been have has had "
    "do does did can could would should want need like get help with for of in on to from and or but "
    "some very really also about please doctor doctors specialist consultation consult feeling feel "
    "problem problems pain check checking test testing visit suffering since days day week weeks".split()
)
MATCH_STOP_WORDS = STOP_WORDS - {"pain", "check", "checking", "test", "testing", "problem", "problems"}
GENERIC_TERMS = {
    "fever", "viral fever", "cold", "cough", "body ache", "body pain", "fatigue", "weakness",
    "feeling unwell", "not feeling well", "general weakness", "routine illness", "general illness",
    "tiredness", "loss of appetite",
}
RED_FLAGS = (
    "chest pain", "chest pressure", "chest tightness", "crushing chest pain", "chest hurts",
    "difficulty breathing", "difficulty in breathing", "trouble breathing", "cannot breathe", "unable to breathe",
    "not able to breathe", "not breathing",
    "shortness of breath", "breathless at rest", "struggling to breathe",
    "face drooping", "facial droop", "slurred speech", "speech slurred", "sudden weakness", "one side weakness",
    "sudden trouble speaking", "stroke symptoms", "stroke signs", "having a stroke", "possible stroke",
    "unconscious", "unresponsive", "not waking", "passed out", "seizure right now", "having a seizure",
    "heavy bleeding", "severe bleeding", "uncontrolled bleeding", "bleeding heavily", "bleeding will not stop",
    "vomiting blood", "coughing up blood", "sudden worst headache", "worst headache of my life",
    "sudden severe headache", "sudden vision loss", "sudden loss of vision", "severe abdominal pain", "black tarry stools",
    "severe allergic reaction", "throat closing", "overdose", "poisoning", "kill myself", "suicidal",
)


def tokens(text: str) -> tuple[str, ...]:
    text = text.casefold().replace("’", "'")
    text = re.sub(r"\bcan't\b", "cannot", text)
    text = re.sub(r"\bwon't\b", "will not", text)
    text = re.sub(r"\bdon't\b", "do not", text)
    words = re.findall(r"[^\W_]+", text, flags=re.UNICODE)
    normalized = []
    for word in words:
        word = WORD_VARIANTS.get(word, SPELLING.get(word, word))
        if len(word) > 4 and word not in KEEP_PLURALS and word.endswith("ies"):
            word = word[:-3] + "y"
        elif len(word) > 4 and word not in KEEP_PLURALS and word.endswith("s") and not word.endswith(("ss", "us", "is")):
            word = word[:-1]
        normalized.append(word)
    return tuple(normalized)


def process_concern(text: str) -> str:
    return " ".join(tokens(text))


def content_words(words: tuple[str, ...]) -> set[str]:
    return {word for word in words if word not in STOP_WORDS and len(word) > 1}


def match_words(words: tuple[str, ...]) -> set[str]:
    return {word for word in words if word not in MATCH_STOP_WORDS and len(word) > 1}


def negated(words: tuple[str, ...], start: int) -> bool:
    # Only recognize direct negation. Phrases such as "no idea why chest
    # pain started" and "not only chest pain" still need urgent guidance.
    preceding = words[max(0, start - 2):start]
    if not preceding:
        return False
    if preceding[-1] in {"no", "without", "denies", "deny", "not"}:
        return True
    return len(preceding) == 2 and (
        (preceding[0] in {"no", "without"} and preceding[1] in {"any", "severe", "current", "significant"})
        or (preceding[0] in {"not", "denies", "deny"} and preceding[1] in
            {"have", "having", "experiencing", "feeling", "reported"})
    )


def phrase_positions(words: tuple[str, ...], phrase: tuple[str, ...]):
    if not phrase:
        return
    for index in range(len(words) - len(phrase) + 1):
        if words[index:index + len(phrase)] == phrase and not negated(words, index):
            yield index


_RED_FLAGS = tuple(tokens(phrase) for phrase in RED_FLAGS)


def has_red_flag(text: str) -> bool:
    words = tokens(text)
    return any(next(phrase_positions(words, phrase), None) is not None for phrase in _RED_FLAGS)


@dataclass(frozen=True)
class SpecialtyMatch:
    name: str
    strength: float
    coverage: float
    phrases: tuple[str, ...]
    explicit: bool = False


@dataclass(frozen=True)
class ConcernAnalysis:
    matches: tuple[SpecialtyMatch, ...]
    fallback_reason: str | None = None


@dataclass(frozen=True)
class Term:
    specialty: str
    text: str
    words: tuple[str, ...]
    strength: float
    explicit: bool


_TERMS: list[Term] = []
_LABELS: dict[tuple[str, ...], set[str]] = defaultdict(set)
for item in SPECIALTIES:
    for label in (item.name, *item.aliases):
        _LABELS[tokens(label)].add(item.name)
    for phrase in (item.name, *item.aliases):
        _TERMS.append(Term(item.name, phrase, tokens(phrase), 0.99, True))
    for phrase in item.services:
        _TERMS.append(Term(item.name, phrase, tokens(phrase), 0.94, False))
    for phrase in item.symptoms:
        strength = 0.68 if phrase in GENERIC_TERMS else 0.89
        _TERMS.append(Term(item.name, phrase, tokens(phrase), strength, False))

_TERM_INDEX: dict[str, list[Term]] = defaultdict(list)
for term in _TERMS:
    if term.words:
        _TERM_INDEX[term.words[0]].append(term)


def specialty_names_for_label(label: str) -> set[str]:
    words = tokens(label)
    if words in _LABELS:
        return set(_LABELS[words])
    candidates = [
        (len(phrase), names) for phrase, names in _LABELS.items()
        if phrase and next(phrase_positions(words, phrase), None) is not None
    ]
    if not candidates:
        return set()
    longest = max(length for length, _names in candidates)
    return set().union(*(names for length, names in candidates if length == longest))


def analyze_concern(text: str, extra_labels: tuple[str, ...] = ()) -> ConcernAnalysis:
    words = tokens(text)
    query_content = content_words(words)
    spans: list[tuple[int, int, Term]] = []
    for start, word in enumerate(words):
        for term in _TERM_INDEX.get(word, ()):
            end = start + len(term.words)
            if words[start:end] == term.words and not negated(words, start):
                spans.append((start, end, term))

    # Prefer a complete phrase such as "kidney stone" or "cardiac surgery"
    # over shorter phrases contained within it.
    selected = [
        (start, end, term) for start, end, term in spans
        if not any(other_start <= start and end <= other_end and other_end - other_start > end - start
                   and other.specialty != term.specialty for other_start, other_end, other in spans)
    ]
    hits: dict[str, list[Term]] = defaultdict(list)
    for _start, _end, term in selected:
        hits[term.specialty].append(term)

    matches = []
    for name, terms in hits.items():
        strongest = max(term.strength for term in terms)
        covered = set().union(*(content_words(term.words) for term in terms))
        coverage = len(query_content & covered) / max(1, len(query_content))
        matches.append(SpecialtyMatch(name, strongest, coverage, tuple(dict.fromkeys(term.text for term in terms)),
                                      any(term.explicit for term in terms)))

    # Partial overlap handles reordered phrases without promoting a lone
    # generic word such as "pain" or "check" to a specialty.
    for term in _TERMS if not any(match.strength >= 0.85 for match in matches) else ():
        if term.specialty in hits or term.explicit or term.strength < 0.89:
            continue
        term_content = match_words(term.words)
        overlap = match_words(words) & term_content
        if len(overlap) >= 2 and len(overlap) / max(1, len(term_content)) >= 0.66:
            matches.append(SpecialtyMatch(term.specialty, 0.84, len(overlap & query_content) / max(1, len(query_content)),
                                          (term.text,), False))
            hits[term.specialty] = [term]

    for label in dict.fromkeys(extra_labels):
        label_words = tokens(label)
        if (label_words and not specialty_names_for_label(label)
                and (len(label_words) > 1 or len(label_words[0]) >= 5)
                and next(phrase_positions(words, label_words), None) is not None):
            matches.append(SpecialtyMatch(label, 0.99, len(query_content & content_words(label_words)) / max(1, len(query_content)),
                                          (label,), True))

    matches.sort(key=lambda match: (-match.strength, -match.coverage, match.name))
    if not matches or matches[0].strength < 0.75:
        fallback = SpecialtyMatch(GENERAL_MEDICINE, 0.92, 0.85, (), False)
        return ConcernAnalysis((fallback,), "These concerns are nonspecific. General Medicine is a suitable starting point.")

    specific = [match for match in matches if match.name not in GENERAL_NAMES and match.strength >= 0.85]
    if len(specific) >= 2 and not specific[0].explicit and not specific[1].explicit:
        first, second = specific[:2]
        if first.coverage < 0.75 and second.coverage < 0.75 and abs(first.strength - second.strength) < 0.08:
            fallback = SpecialtyMatch(GENERAL_MEDICINE, 0.94, 0.90, (), False)
            return ConcernAnalysis((fallback, *specific), "Several different concerns were mentioned. General Medicine can coordinate an initial assessment.")

    # Avoid offering three equivalent primary care labels for the same words.
    if any(match.name == GENERAL_MEDICINE for match in matches):
        matches = [match for match in matches if match.name not in {GENERAL_PRACTICE, "Family Medicine"} or match.explicit]
    return ConcernAnalysis(tuple(match for match in matches if match.strength >= 0.75))


def detect_departments(text: str) -> list[str]:
    return [match.name for match in analyze_concern(text).matches]


def semantic_scores(query: str, texts: list[str]) -> list[float]:
    """Return finite TF-IDF cosine similarities without loading language models."""
    if not texts:
        return []
    documents = [process_concern(query), *(process_concern(text) for text in texts)]
    if not any(documents):
        return [0.0] * len(texts)
    matrix = TfidfVectorizer(ngram_range=(1, 2), token_pattern=r"(?u)\b\w+\b").fit_transform(documents)
    scores = cosine_similarity(matrix[:1], matrix[1:]).ravel()
    return np.clip(np.nan_to_num(scores, nan=0.0, posinf=0.0, neginf=0.0), 0.0, 1.0).tolist()
