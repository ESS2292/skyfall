"""Google Gemini / Antigravity Neural Voice TTS (`gemini-3.8-flash-tts`).

Synthesizes spoken Skyfall replies into raw 24 kHz mono PCM16LE audio using the
same prebuilt Gemini voice personas used by Antigravity (`Kore`, `Puck`, `Zephyr`,
`Aoede`, `Charon`, `Fenrir`).
"""

from __future__ import annotations

import base64
from typing import Any

import httpx

from ..providers._http import _safe_error_text, client

DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts"
DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
ANTIGRAVITY_VOICES: tuple[str, ...] = ("Kore", "Puck", "Zephyr", "Aoede", "Charon", "Fenrir")


def normalize_voice(voice_name: str | None) -> str:
    raw = (voice_name or "").strip()
    for v in ANTIGRAVITY_VOICES:
        if v.lower() == raw.lower():
            return v
    return "Kore"


def build_tts_payload(text: str, voice_name: str = "Kore") -> dict[str, Any]:
    clean = " ".join(str(text or "").split())[:600]
    voice = normalize_voice(voice_name)
    return {
        "contents": [{"role": "user", "parts": [{"text": clean}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {"voiceName": voice},
                }
            },
        },
    }


def extract_pcm_from_response(data: dict[str, Any]) -> tuple[bytes, int]:
    """Extract raw PCM16LE bytes and sample rate from a Gemini TTS JSON response."""
    for cand in data.get("candidates") or []:
        content = cand.get("content") or {}
        for part in content.get("parts") or []:
            inline = part.get("inlineData") or part.get("inline_data") or {}
            b64 = inline.get("data")
            if isinstance(b64, str) and b64:
                mime = str(inline.get("mimeType") or inline.get("mime_type") or "")
                rate = 24000
                if "rate=" in mime:
                    try:
                        rate = int(mime.split("rate=", 1)[1].split(";", 1)[0])
                    except ValueError:
                        rate = 24000
                return base64.b64decode(b64), rate
    return b"", 24000


async def synthesize_gemini_tts(
    text: str,
    *,
    api_key: str,
    voice_name: str = "Kore",
    model: str = DEFAULT_TTS_MODEL,
    base_url: str = DEFAULT_BASE_URL,
) -> tuple[bytes, int]:
    if not api_key:
        raise RuntimeError("No Gemini API key configured for Gemini TTS.")
    payload = build_tts_payload(text, voice_name=voice_name)
    url = f"{base_url.rstrip('/')}/models/{model}:generateContent"
    resp = await client(base_url).post(
        url,
        headers={"x-goog-api-key": api_key, "content-type": "application/json"},
        json=payload,
        timeout=httpx.Timeout(20.0),
    )
    if resp.status_code >= 400:
        raise RuntimeError(f"Gemini TTS HTTP {resp.status_code}: {_safe_error_text(resp.content, 200)}")
    pcm, rate = extract_pcm_from_response(resp.json())
    if not pcm:
        raise RuntimeError("Gemini TTS returned no audio bytes.")
    return pcm, rate
