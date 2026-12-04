"""Text-recognition scoring shared by OCR training, inference and validation.

Kept free of torch and transformers so the read endpoint and its tests can
use it without loading a model.
"""

import re
from collections import defaultdict
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

# Separators an operator may or may not write between the parts of a heat
# number ("C 12-345" vs "C12345"). They carry no identity, so comparison
# ignores them; letters and digits are compared exactly, case-insensitively.
_SEPARATORS = re.compile(r"[\s\-_./\\|]+")


def normalise_text(text: Optional[str]) -> str:
    """Canonical form used for every comparison: uppercase, no separators."""
    return _SEPARATORS.sub("", (text or "")).upper()


def edit_distance(a: str, b: str) -> int:
    """Levenshtein distance between two strings."""
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(
                previous[j] + 1,               # deletion
                current[j - 1] + 1,            # insertion
                previous[j - 1] + (ca != cb),  # substitution
            ))
        previous = current
    return previous[-1]


def score_readings(predictions: Sequence[str], targets: Sequence[str]) -> Dict[str, float]:
    """Exact-match accuracy and character error rate over normalised text.

    CER is total edit distance over total target characters, so long and
    short strings weigh by their length rather than equally.
    """
    if not targets:
        return {"accuracy": 0.0, "cer": 0.0, "count": 0}
    exact = 0
    errors = 0
    chars = 0
    for pred, target in zip(predictions, targets):
        p, t = normalise_text(pred), normalise_text(target)
        exact += p == t
        errors += edit_distance(p, t)
        chars += len(t)
    return {
        "accuracy": exact / len(targets),
        "cer": errors / max(chars, 1),
        "count": len(targets),
    }


def suggest_threshold(
    readings: Iterable[Tuple[float, bool]], target_precision: float = 0.98
) -> Optional[float]:
    """Lowest confidence at which accepted readings are right *target_precision* of the time.

    *readings* are (confidence, correct) pairs from validation. Readings below
    the returned threshold should be reported as unreadable rather than
    accepted, so a wrong number is flagged for an operator instead of being
    recorded as fact. None when no threshold reaches the target (the model is
    not yet good enough to accept anything unattended) or there is no data.
    """
    ranked = sorted(readings, key=lambda r: r[0], reverse=True)
    best = None
    correct = 0
    for n, (confidence, ok) in enumerate(ranked, 1):
        correct += ok
        if correct / n >= target_precision:
            best = confidence
    return best


def consensus(readings: Sequence[Dict]) -> Dict:
    """Combine several readings of the same marking into one.

    Repeated captures of a bloom face are read independently; the normalised
    text with the highest total confidence wins, and its confidence is the
    best single reading's. Agreement is reported so a split vote can be
    treated as uncertain.
    """
    usable = [r for r in readings if normalise_text(r.get("text"))]
    if not usable:
        return {"text": "", "confidence": 0.0, "votes": 0, "frames": len(readings), "agreement": 0.0}
    totals: Dict[str, float] = defaultdict(float)
    counts: Dict[str, int] = defaultdict(int)
    best_conf: Dict[str, float] = defaultdict(float)
    shown: Dict[str, str] = {}
    for r in usable:
        key = normalise_text(r["text"])
        conf = float(r.get("confidence", 0.0))
        totals[key] += conf
        counts[key] += 1
        if conf >= best_conf[key]:
            best_conf[key] = conf
            shown[key] = r["text"]
    winner = max(totals, key=lambda k: (totals[k], counts[k]))
    return {
        "text": shown[winner],
        "confidence": best_conf[winner],
        "votes": counts[winner],
        "frames": len(readings),
        "agreement": counts[winner] / len(usable),
    }


MATCH, MISMATCH, UNREADABLE = "match", "mismatch", "unreadable"


def classify_reading(
    text: str,
    confidence: float,
    expected: Optional[List[str]],
    threshold: float,
    agreement: float = 1.0,
    min_agreement: float = 0.5,
) -> Dict:
    """Match / Mismatch / Unreadable against the expected heat numbers.

    An uncertain reading (below *threshold*, empty, or a split vote across
    frames) is "unreadable" and never "mismatch": the requirement is that an
    unreadable marking is not treated as a wrong one unless that rule is
    explicitly approved. With no expected set (None), a confident reading is
    only read, not validated, and its status is None.
    """
    key = normalise_text(text)
    if not key or confidence < threshold or agreement < min_agreement:
        return {"status": UNREADABLE, "matched": None}
    if expected is None:
        return {"status": None, "matched": None}
    lookup = {normalise_text(e): e for e in expected if normalise_text(e)}
    if key in lookup:
        return {"status": MATCH, "matched": lookup[key]}
    return {"status": MISMATCH, "matched": None}
