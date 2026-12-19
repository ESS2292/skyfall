"""Loopback-only Chrome DevTools Protocol (CDP) bridge for Skyfall Lane 2."""

from .browser import (
    CDPBridge,
    CDPError,
    CDPTarget,
    assert_loopback_url,
    discover_targets,
    inspect_page,
    act_element,
)

__all__ = [
    "CDPBridge",
    "CDPError",
    "CDPTarget",
    "assert_loopback_url",
    "discover_targets",
    "inspect_page",
    "act_element",
]
