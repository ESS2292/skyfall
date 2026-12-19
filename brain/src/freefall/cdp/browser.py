"""Lane 2: Loopback-only Browser CDP bridge (Chrome / Edge / Brave / Arc).

Security invariants:
- Connects ONLY to literal loopback hosts (127.0.0.1, ::1, localhost).
- Never follows HTTP redirects, ignores proxy env vars (trust_env=False).
- Never reads values from password inputs (`input[type=password]` or autocomplete password).
- Refuses DOM `fill` into password fields.
- Reports bounding boxes of password inputs separately in `password_rects` so screen capture
  can black them out before encoding.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

import httpx
import websockets

from ..config import _is_loopback


class CDPError(RuntimeError):
    """Raised when a CDP target is unreachable, non-loopback, or returns an error."""


@dataclass(frozen=True)
class CDPTarget:
    id: str
    title: str
    url: str
    ws_url: str
    target_type: str = "page"

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "url": self.url,
            "ws_url": self.ws_url,
            "type": self.target_type,
        }


def assert_loopback_url(url: str, *, allowed_schemes: tuple[str, ...] = ("http", "ws")) -> str:
    """Validate that `url` targets a literal loopback host with no credentials."""
    parsed = urlparse(url)
    if parsed.scheme not in allowed_schemes:
        raise CDPError(f"unsupported CDP scheme: {parsed.scheme!r}")
    if parsed.username or parsed.password:
        raise CDPError("credentials in CDP URL are forbidden")
    host = parsed.hostname or ""
    if not host or not _is_loopback(host):
        raise CDPError(f"CDP is restricted to loopback hosts; refused {host!r}")
    return url


_INSPECT_JS = r"""
(() => {
  const MAX = __MAX_ELEMENTS__;
  const isPasswordEl = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'password') return true;
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('password') || ac.includes('one-time-code')) return true;
    }
    return false;
  };

  const passwordRects = [];
  for (const el of document.querySelectorAll('input')) {
    if (!isPasswordEl(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 1 && r.height >= 1) {
      passwordRects.push({
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
    }
  }

  const selector = [
    'button', 'a[href]', 'input', 'textarea', 'select',
    '[role="button"]', '[role="link"]', '[role="tab"]',
    '[role="menuitem"]', '[role="checkbox"]', '[role="switch"]',
    '[contenteditable="true"]'
  ].join(',');

  const elements = [];
  let idx = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= MAX) break;
    if (isPasswordEl(el)) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) continue;
    idx += 1;
    el.setAttribute('data-skyfall-id', String(idx));
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || tag).toLowerCase();
    const rawName = (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.innerText ||
      el.getAttribute('name') ||
      ''
    ).replace(/\s+/g, ' ').trim().slice(0, 96);
    elements.push({
      n: idx,
      role,
      tag,
      name: rawName,
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      cx: Math.round(r.left + r.width / 2),
      cy: Math.round(r.top + r.height / 2),
    });
  }

  return {
    title: document.title || '',
    url: location.href || '',
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
    elements,
    password_rects: passwordRects,
  };
})()
"""


def _build_act_js(action: str, target_id: int, text: str | None) -> str:
    payload = json.dumps({"action": action, "id": int(target_id), "text": text})
    return f"""
(() => {{
  const req = {payload};
  const el = document.querySelector(`[data-skyfall-id="${{req.id}}"]`);
  if (!el) return {{ ok: false, error: 'stale_target' }};
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'input') {{
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (t === 'password' || ac.includes('password') || ac.includes('one-time-code')) {{
      return {{ ok: false, error: 'password_field_blocked' }};
    }}
  }}
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') {{
    return {{ ok: false, error: 'element_disabled' }};
  }}
  el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
  if (req.action === 'focus') {{
    el.focus();
    return {{ ok: true, action: 'focus', id: req.id }};
  }}
  if (req.action === 'click') {{
    el.focus();
    el.click();
    return {{ ok: true, action: 'click', id: req.id }};
  }}
  if (req.action === 'fill') {{
    if (typeof req.text !== 'string') return {{ ok: false, error: 'missing_text' }};
    el.focus();
    if ('value' in el) {{
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, req.text);
      else el.value = req.text;
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
      el.dispatchEvent(new Event('change', {{ bubbles: true }}));
    }} else if (el.isContentEditable) {{
      el.textContent = req.text;
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }} else {{
      return {{ ok: false, error: 'not_editable' }};
    }}
    return {{ ok: true, action: 'fill', id: req.id }};
  }}
  return {{ ok: false, error: 'unsupported_action' }};
}})()
"""


async def discover_targets(port: int = 9222, *, host: str = "127.0.0.1", timeout: float = 2.0) -> list[CDPTarget]:
    """List open page targets from a local Chromium browser running with --remote-debugging-port."""
    if not (1 <= int(port) <= 65535):
        raise CDPError(f"invalid CDP port: {port}")
    url = assert_loopback_url(f"http://{host}:{int(port)}/json/list", allowed_schemes=("http",))
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=False) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            rows = resp.json()
    except Exception as exc:
        raise CDPError(f"no local browser CDP endpoint on {host}:{port}") from exc

    targets: list[CDPTarget] = []
    if not isinstance(rows, list):
        return targets
    for row in rows:
        if not isinstance(row, dict) or row.get("type") != "page":
            continue
        ws_url = row.get("webSocketDebuggerUrl")
        if not isinstance(ws_url, str) or not ws_url:
            continue
        try:
            assert_loopback_url(ws_url, allowed_schemes=("ws",))
        except CDPError:
            continue
        targets.append(
            CDPTarget(
                id=str(row.get("id") or ""),
                title=str(row.get("title") or "")[:160],
                url=str(row.get("url") or "")[:512],
                ws_url=ws_url,
            )
        )
    return targets


async def _cdp_eval(ws_url: str, expression: str, *, timeout: float = 5.0) -> Any:
    safe_ws = assert_loopback_url(ws_url, allowed_schemes=("ws",))
    async with asyncio.timeout(timeout):
        async with websockets.connect(safe_ws, proxy=None, open_timeout=timeout) as ws:
            await ws.send(
                json.dumps(
                    {
                        "id": 1,
                        "method": "Runtime.evaluate",
                        "params": {
                            "expression": expression,
                            "returnByValue": True,
                            "awaitPromise": False,
                        },
                    }
                )
            )
            while True:
                raw = await ws.recv()
                msg = json.loads(raw)
                if msg.get("id") != 1:
                    continue
                if "error" in msg:
                    raise CDPError(str(msg["error"]))
                result = (msg.get("result") or {}).get("result") or {}
                if "exceptionDetails" in (msg.get("result") or {}):
                    raise CDPError("CDP evaluation exception")
                return result.get("value")


async def inspect_page(ws_url: str, *, max_elements: int = 100, timeout: float = 5.0) -> dict[str, Any]:
    """Return interactive DOM elements + password bounding rects for a local browser tab."""
    cap = max(1, min(int(max_elements), 200))
    expr = _INSPECT_JS.replace("__MAX_ELEMENTS__", str(cap))
    val = await _cdp_eval(ws_url, expr, timeout=timeout)
    if not isinstance(val, dict):
        raise CDPError("unexpected CDP inspect payload")
    return val


async def act_element(
    ws_url: str,
    action: str,
    target_id: int,
    *,
    text: str | None = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """Execute a verified DOM action (`click`, `focus`, or `fill`) on a previously inspected element."""
    if action not in ("click", "focus", "fill"):
        raise CDPError(f"unsupported CDP action: {action!r}")
    if target_id < 1:
        raise CDPError("target_id must be >= 1")
    expr = _build_act_js(action, target_id, text)
    val = await _cdp_eval(ws_url, expr, timeout=timeout)
    if not isinstance(val, dict):
        raise CDPError("unexpected CDP act payload")
    return val


class CDPBridge:
    """Stateful convenience wrapper around loopback CDP discovery and page actions."""

    def __init__(self, port: int = 9222, host: str = "127.0.0.1"):
        self.port = port
        self.host = host

    async def tabs(self) -> list[dict[str, Any]]:
        return [t.to_dict() for t in await discover_targets(self.port, host=self.host)]

    async def inspect(self, ws_url: str, *, max_elements: int = 100) -> dict[str, Any]:
        return await inspect_page(ws_url, max_elements=max_elements)

    async def act(self, ws_url: str, action: str, target_id: int, *, text: str | None = None) -> dict[str, Any]:
        return await act_element(ws_url, action, target_id, text=text)
