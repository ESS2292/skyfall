"""Provider-boundary usage counters for Skyfall.

Counts stay separate from measured request/response bytes. Unavailable coverage
is reported as unavailable rather than coerced to zero.
"""

from __future__ import annotations

from threading import Lock
from typing import Any

_LOCK = Lock()
_STATE = {
    "modelRequests": 0,
    "decisionRequests": 0,
    "modelRequestBytes": 0,
    "modelResponseBytes": 0,
    "decisionRequestBytes": 0,
    "decisionResponseBytes": 0,
    "available": True,
}


def _add(key: str, amount: int) -> None:
    with _LOCK:
        _STATE[key] = int(_STATE[key]) + max(0, int(amount))


def note_model_request(request_bytes: int = 0, response_bytes: int = 0) -> None:
    _add("modelRequests", 1)
    _add("modelRequestBytes", request_bytes)
    _add("modelResponseBytes", response_bytes)


def note_decision_request(request_bytes: int = 0, response_bytes: int = 0) -> None:
    _add("decisionRequests", 1)
    _add("decisionRequestBytes", request_bytes)
    _add("decisionResponseBytes", response_bytes)


def reset() -> None:
    with _LOCK:
        for key in list(_STATE):
            if key != "available":
                _STATE[key] = 0
        _STATE["available"] = True


def snapshot() -> dict[str, Any]:
    with _LOCK:
        return dict(_STATE)
