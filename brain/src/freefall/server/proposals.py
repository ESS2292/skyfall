"""Versioned Skyfall Proposal Contract (`skyfall.proposal.v1`) for Python-to-Desktop `computer.commands`.

Binds every dispatched command item one-to-one to a validated structured ActionEnvelope containing
session identity, generation, task/action IDs, observation version, instruction revision, target
identity, canonical parameters, risk classification, expiry, and expected effect.
"""

from __future__ import annotations

import re
import time
from typing import Any

PROPOSAL_CONTRACT_VERSION = "skyfall.proposal.v1"

_HARD_GATE_RX = re.compile(
    r"\b(?:pay|purchase|buy|checkout|transfer|wire|delete\s+permanently|rm\s+-rf|remove-item|format-volume|send\s+email|publish|post\s+tweet)\b",
    re.IGNORECASE,
)
_ELEVATED_RX = re.compile(
    r"\b(?:submit|delete|remove|sign\s*out|log\s*out|uninstall|close)\b",
    re.IGNORECASE,
)

_READ_ONLY_VERBS = frozenset({"inspect", "wait", "say", "task", "done"})

_VERB_EFFECT_MAP = {
    "click": "pointer_click",
    "double_click": "pointer_double_click",
    "right_click": "pointer_right_click",
    "middle_click": "pointer_middle_click",
    "move": "pointer_move",
    "hover": "pointer_hover",
    "drag": "pointer_drag",
    "down": "pointer_down",
    "up": "pointer_up",
    "release": "release_inputs",
    "scroll": "scroll_viewport",
    "type": "text_input",
    "press": "key_chord",
    "hold": "key_hold",
    "open": "open_target",
    "copy": "copy_region",
    "inspect": "inspect_region",
    "wait": "wait_interval",
}


def classify_proposal_risk(verb: str, line: str, mode: str) -> str:
    if mode == "dry-run" or mode == "guide" or verb in _READ_ONLY_VERBS:
        return "read_only"
    if _HARD_GATE_RX.search(line or ""):
        return "hard_gate"
    if _ELEVATED_RX.search(line or ""):
        return "elevated"
    return "routine"


def build_target_identity(session: Any, item: dict[str, Any], verb: str) -> dict[str, Any]:
    el = item.get("element")
    if isinstance(el, dict) and el.get("table") is not None and el.get("n") is not None:
        return {
            "kind": "uia",
            "id": f"{el['table']}#{el['n']}",
            "table": str(el["table"]),
            "n": int(el["n"]),
            "axOnly": bool(item.get("ax_only", False)),
        }
    pt = item.get("target")
    if isinstance(pt, dict) and "x" in pt and "y" in pt:
        return {
            "kind": "coords",
            "id": f"{pt['x']},{pt['y']}",
            "bounds": {
                "x": float(pt["x"]),
                "y": float(pt["y"]),
                "w": float(pt.get("w", 1)),
                "h": float(pt.get("h", 1)),
            },
        }
    target_app = getattr(session, "target_app", None)
    if isinstance(target_app, str) and target_app.strip():
        return {
            "kind": "window",
            "id": target_app.strip(),
            "label": target_app.strip(),
        }
    return {
        "kind": "system",
        "id": f"desktop:{verb or 'command'}",
        "label": "desktop",
    }


def build_command_proposal_envelope(
    session: Any,
    item: dict[str, Any],
    *,
    cmd: Any = None,
    verb: str | None = None,
    ttl_ms: int = 30_000,
    now_ms: int | None = None,
) -> dict[str, Any]:
    cmd_id = str(item.get("cmd_id") or "")
    line = str(item.get("line") or "")
    resolved_verb = str(verb or getattr(cmd, "verb", None) or (line.split(" ", 1)[0].lower() if line else "command"))
    mode = str(item.get("mode") or getattr(session, "mode", "background") or "background")
    frame_seq = int(item.get("frame_seq") if item.get("frame_seq") is not None else (item.get("seq") or 0))
    session_id = str(getattr(session, "id", None) or "default")
    session_gen = max(1, int(getattr(session, "proposal_generation", 1) or 1))
    instr_rev = max(1, int(getattr(session, "instruction_revision", 1) or 1))
    task_id_val = getattr(session, "current_task_id", None)
    if task_id_val is None:
        task_id_val = getattr(session, "current", None)
    if task_id_val is None:
        active_task = getattr(session, "active", None)
        task_id_val = getattr(active_task, "id", None) if active_task is not None else None
    if task_id_val is None or str(task_id_val).strip() == "":
        raise ValueError("missing_active_task_id")
    task_id = str(task_id_val).strip()

    issued_ms = int(now_ms if now_ms is not None else round(time.time() * 1000))
    expires_at = issued_ms + max(1_000, min(120_000, int(ttl_ms)))
    target_identity = build_target_identity(session, item, resolved_verb)
    risk_class = classify_proposal_risk(resolved_verb, line, mode)
    expected_effect = {
        "kind": _VERB_EFFECT_MAP.get(resolved_verb, f"command_{resolved_verb}"),
        "verb": resolved_verb,
        "mutating": resolved_verb not in _READ_ONLY_VERBS and mode not in ("dry-run", "guide"),
    }

    params: dict[str, Any] = {
        "cmdId": cmd_id,
        "line": line,
        "verb": resolved_verb,
        "mode": mode,
        "seq": int(item.get("seq") if item.get("seq") is not None else frame_seq),
        "frameSeq": frame_seq,
        "axOnly": bool(item.get("ax_only", False)),
        "hasImage": "image" in item,
    }
    if "target" in item and isinstance(item["target"], dict):
        params["target"] = {"x": item["target"]["x"], "y": item["target"]["y"]}
    if "element" in item and isinstance(item["element"], dict):
        params["element"] = {"table": item["element"]["table"], "n": item["element"]["n"]}

    return {
        "contractVersion": PROPOSAL_CONTRACT_VERSION,
        "sessionId": session_id,
        "sessionGeneration": session_gen,
        "taskId": task_id,
        "actionId": cmd_id,
        "cmdId": cmd_id,
        "observationVersion": frame_seq,
        "instructionRevision": instr_rev,
        "targetIdentity": target_identity,
        "params": params,
        "riskClass": risk_class,
        "issuedAt": issued_ms,
        "expiresAt": expires_at,
        "expectedEffect": expected_effect,
    }
