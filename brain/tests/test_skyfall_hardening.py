"""Regression tests for Skyfall's audited security, performance, and Browser CDP upgrades."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from freefall.act import ax
from freefall.cdp.browser import CDPError, _build_act_js, assert_loopback_url, discover_targets
from freefall.clock import SessionClock
from freefall.providers import anthropic as anthropic_provider
from freefall.providers import openai_responses
from freefall.providers.base import Message
from freefall.telemetry import Telemetry, read_run


class _FakeAS:
    kAXValueCGPointType = 1
    kAXValueCGSizeType = 2

    def __init__(self, attrs: dict[str, object]):
        self.attrs = attrs
        self.requested: list[str] = []

    def AXUIElementCopyAttributeValue(self, _elem, name, _none):
        self.requested.append(name)
        if name in self.attrs:
            return (0, self.attrs[name])
        return (-1, None)


def test_ax_never_reads_value_on_secure_text_field():
    fake = _FakeAS(
        {
            "AXRole": "AXTextField",
            "AXSubrole": "AXSecureTextField",
            "AXTitle": "Password",
            "AXValue": "super-secret-password-123",
        }
    )
    el = ax._describe(fake, object())
    assert el.is_secure is True
    assert el.value == ""
    assert el.title == ""
    assert el.label() == "SecureTextField"
    assert "AXValue" not in fake.requested


def test_ax_reads_normal_text_field_safely():
    fake = _FakeAS(
        {
            "AXRole": "AXButton",
            "AXSubrole": "",
            "AXTitle": "Submit",
        }
    )
    el = ax._describe(fake, object())
    assert el.is_secure is False
    assert el.title == "Submit"
    assert el.label() == "Button 'Submit'"


def test_telemetry_redacts_secrets_and_typed_text(tmp_path: Path):
    tel = Telemetry(tmp_path, SessionClock(), session_id="sec-test", enabled=True)
    try:
        tel.event(
            "command",
            line='type "my-secret-passphrase"',
            note="Bearer sk-test-1234567890abcdef",
            nested={"cmd": 'type "hello"', "token": "AIzaSyD123456789012345678901234567890"},
        )
    finally:
        tel.close()

    rows = read_run(tmp_path / "sec-test.jsonl")
    assert len(rows) == 1
    row = rows[0]
    assert row["line"] == "type [redacted]"
    assert "my-secret-passphrase" not in json.dumps(row)
    assert "sk-test-1234567890abcdef" not in json.dumps(row)
    assert "AIzaSyD123456789012345678901234567890" not in json.dumps(row)
    assert row["nested"]["cmd"] == "type [redacted]"


def test_anthropic_payload_sets_ephemeral_cache_control():
    payload = anthropic_provider.build_payload(
        "claude-haiku-5.5",
        [Message("system", "You control a desktop."), Message("user", "Click OK")],
        images=(),
        max_tokens=400,
    )
    assert isinstance(payload["system"], list)
    assert payload["system"][0]["type"] == "text"
    assert payload["system"][0]["text"] == "You control a desktop."
    assert payload["system"][0]["cache_control"] == {"type": "ephemeral"}


def test_openai_responses_uses_pooled_http_client():
    called_urls: list[str] = []

    class _FakeResp:
        is_success = True
        status_code = 200
        headers = {"content-type": "text/event-stream"}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def aiter_lines(self):
            yield 'data: {"type":"response.output_text.delta","delta":"scroll down"}'
            yield 'data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}'

    class _FakeClient:
        def stream(self, method, url, **kwargs):
            called_urls.append(url)
            return _FakeResp()

    fake_client = _FakeClient()
    prov = openai_responses.OpenAIResponses("gpt-6-luna", api_key="sk-fake-1234567890", base_url="https://api.openai.com/v1")

    async def _run():
        chunks = []
        with patch.object(openai_responses, "_pooled_client", return_value=fake_client) as mock_pool:
            async for chunk in prov.stream([Message("user", "scroll down")]):
                chunks.append(chunk)
            assert mock_pool.call_count == 1
        return chunks

    assert asyncio.run(_run()) == ["scroll down"]
    assert called_urls == ["https://api.openai.com/v1/responses"]


def test_cdp_assert_loopback_rejects_remote_and_credentials():
    assert assert_loopback_url("http://127.0.0.1:9222/json/list") == "http://127.0.0.1:9222/json/list"
    assert assert_loopback_url("ws://localhost:9222/devtools/page/1") == "ws://localhost:9222/devtools/page/1"
    with pytest.raises(CDPError):
        assert_loopback_url("http://192.168.1.50:9222/json/list")
    with pytest.raises(CDPError):
        assert_loopback_url("ws://evil.example.com:9222/devtools/page/1")
    with pytest.raises(CDPError):
        assert_loopback_url("http://user:pass@127.0.0.1:9222/json/list")
    with pytest.raises(CDPError):
        assert_loopback_url("file:///etc/passwd")


def test_cdp_act_js_blocks_password_fields():
    js = _build_act_js("fill", 3, "hello")
    assert "password_field_blocked" in js
    assert "one-time-code" in js


def test_cdp_discover_rejects_non_loopback_host():
    with pytest.raises(CDPError):
        asyncio.run(discover_targets(9222, host="8.8.8.8"))
