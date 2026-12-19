"""Provider registry: "vendor:model" -> Provider instance (lazy imports)."""

from __future__ import annotations

import importlib
import inspect
from typing import Any

from ..config import Config, ConfigError, split_spec
from .base import Frame, Message, Provider, ProviderError, StreamTiming, ToolSpec

__all__ = ["get_provider", "VENDORS", "Provider", "Message", "Frame", "ToolSpec", "StreamTiming", "ProviderError"]

# vendor alias -> module name inside freefall.providers
VENDORS: dict[str, str] = {
    "openai": "openai_responses",
    "openai-responses": "openai_responses",
    "openai-realtime": "openai_realtime",
    "realtime": "openai_realtime",
    "anthropic": "anthropic",
    "claude": "anthropic",
    "gemini": "gemini",
    "google": "gemini",
    "gemini-live": "gemini_live",
    "gemini-computer-use": "gemini_computer_use",
    "openrouter": "openrouter",
    "deepseek": "deepseek",
    "vercel": "vercel",
    "openai-compatible": "openai_compatible",
    "ollama": "openai_compatible",
    "lmstudio": "openai_compatible",
    "vllm": "openai_compatible",
    "chatgpt": "chatgpt",
    "codex": "chatgpt",
    "claude-sub": "claude_sub",
    "copilot-sub": "copilot_sub",
    "gemini-sub": "gemini_sub",
    "google-sub": "gemini_sub",
    "agy": "agy_sub",
    "antigravity": "agy_sub",
    "fake": "fake",
}

_DEFAULT_MODEL_VENDORS = frozenset(
    {
        "fake",
        "chatgpt",
        "codex",
        "claude-sub",
        "copilot-sub",
        "gemini-sub",
        "google-sub",
        "agy",
        "antigravity",
    }
)


def instantiate(module: Any, suffix: str, rest: str, config: Config, **extra: Any) -> Any:
    """Call module.create(rest, config) or fall back to a `*<suffix>` class."""
    create = getattr(module, "create", None)
    if callable(create):
        return create(rest, config, **extra) if extra else create(rest, config)
    for _, cls in inspect.getmembers(module, inspect.isclass):
        if cls.__module__ == module.__name__ and cls.__name__.endswith(suffix):
            params = inspect.signature(cls).parameters
            kwargs: dict[str, Any] = {}
            if "model" in params:
                kwargs["model"] = rest
            if "config" in params:
                kwargs["config"] = config
            kwargs.update({k: v for k, v in extra.items() if k in params})
            return cls(**kwargs)
    raise ValueError(f"{module.__name__} has no create() or *{suffix} class")


def get_provider(spec: str, config: Config | None = None) -> Provider:
    config = config or Config()
    vendor, model = split_spec(spec)
    mod_name = VENDORS.get(vendor)
    if mod_name is None:
        raise ConfigError(f"unknown provider vendor {vendor!r}; known: {', '.join(sorted(VENDORS))}")
    if not model and vendor not in _DEFAULT_MODEL_VENDORS:  # default plan models
        raise ConfigError(f"provider spec {spec!r} needs a model, e.g. {vendor}:<model>")
    try:
        module = importlib.import_module(f"{__name__}.{mod_name}")
    except ModuleNotFoundError as exc:
        raise ConfigError(f"provider {vendor!r} is not available in this build ({exc.name})") from exc
    extra = {"vendor": vendor} if mod_name in ("openai_compatible", "gemini_sub") else {}
    return instantiate(module, "Provider", model, config, **extra)
