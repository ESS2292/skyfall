"""Tests for Skyfall v2 Tiered Smart Model Router."""

from freefall.smart_router import choose_model_tier


def test_smart_router_picks_fast_tier_for_simple_requests():
    d = choose_model_tier("click the export button", configured_providers=["openai", "anthropic"])
    assert d.tier == "fast"
    assert d.provider_spec == "openai:gpt-6-luna"


def test_smart_router_escalates_on_complex_or_multi_step_intent():
    d = choose_model_tier(
        "Compare the Q3 revenue numbers in Chrome and then build a summary spreadsheet in Excel",
        configured_providers=["anthropic"],
    )
    assert d.tier == "frontier"
    assert d.provider_spec == "anthropic:claude-sonnet-5.5"


def test_smart_router_escalates_on_retry():
    d = choose_model_tier("click Save", configured_providers=["gemini"], retry_count=1)
    assert d.tier == "frontier"
    assert d.provider_spec == "gemini:gemini-4-neon"


def test_smart_router_falls_back_to_demo_when_unconfigured():
    d = choose_model_tier("click OK", configured_providers=[])
    assert d.tier == "demo"
    assert d.provider_spec == "fake:demo"
