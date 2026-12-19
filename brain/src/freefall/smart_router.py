"""Tiered Smart Model Router for Skyfall Brain.

Picks the fastest, lowest-cost capable model for routine desktop actions and automatically
escalates to a frontier model for complex multi-step workflows, visual synthesis, or retries.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_COMPLEX_INTENT_RX = re.compile(
    r"\b("
    r"analyze|compare|summarize|research|draft|write\s+(?:an?\s+)?(?:email|report|essay|doc)|"
    r"spreadsheet|formula|pivot|edit\s+(?:video|photo|image)|design|refactor|debug|"
    r"then\s+|and\s+then|after\s+that|step\s+by\s+step|every\s+|all\s+of\s+the"
    r")\b",
    re.I,
)

# (fast_tier, frontier_tier) ordered by configured provider key availability.
TIER_PAIRS: dict[str, tuple[str, str]] = {
    "openai": ("openai:gpt-6-luna", "openai:gpt-6.1-terra"),
    "anthropic": ("anthropic:claude-haiku-5.5", "anthropic:claude-sonnet-5.5"),
    "gemini": ("gemini:gemini-3.1-flash-lite", "gemini:gemini-4-neon"),
    "openrouter": ("openrouter:anthropic/claude-haiku-5.5", "openrouter:openai/gpt-6.1-terra"),
    "deepseek": ("deepseek:deepseek-flash", "deepseek:deepseek-flash"),
    "ollama": ("ollama:qwen3-vl:2b", "ollama:qwen3-vl:8b"),
}


@dataclass(frozen=True)
class RouteDecision:
    tier: str  # "fast" | "frontier" | "demo"
    provider_spec: str
    reason: str


def choose_model_tier(
    request_text: str,
    *,
    configured_providers: list[str],
    retry_count: int = 0,
    has_dense_elements: bool = False,
) -> RouteDecision:
    """Choose between fast/cheap and frontier vision models based on request complexity & retries."""
    available = [p for p in configured_providers if p in TIER_PAIRS]
    if not available:
        return RouteDecision(tier="demo", provider_spec="fake:demo", reason="no cloud/local provider configured")

    primary = available[0]
    fast_spec, frontier_spec = TIER_PAIRS[primary]

    text = (request_text or "").strip()
    if retry_count >= 1:
        return RouteDecision(tier="frontier", provider_spec=frontier_spec, reason=f"escalated after retry #{retry_count}")

    if len(text) > 140 or _COMPLEX_INTENT_RX.search(text):
        return RouteDecision(tier="frontier", provider_spec=frontier_spec, reason="complex multi-step or synthesis request")

    if has_dense_elements and len(text.split()) > 12:
        return RouteDecision(tier="frontier", provider_spec=frontier_spec, reason="dense screen with nuanced prompt")

    return RouteDecision(tier="fast", provider_spec=fast_spec, reason="routine desktop action (70-85% lower cost)")
