"""Exercise real session dispatch using a synthetic screen and an offline transport."""

import asyncio
import json

import httpx
import pytest

from freefall.commands import parse_line
from freefall.config import Config
from freefall.decide import gemini_decisions as turbo
from freefall.providers.fake import FakeProvider
from freefall.server.dispatch import WireGate
from freefall.server.session import NoModel, Session
from freefall.types import Frame
from test_gemini_decider import server
from test_routines import app


def reply(*, target="proposed", confidence=0.99, risky=0.02, injection=0.01, previous=0.95, clarity=4):
    return {
        "answers": {
            "target": {"type": "choice", "choice": target, "confidence": confidence},
            "risky": {"type": "noul", "noul": risky},
            "injection": {"type": "noul", "noul": injection},
            "previous": {"type": "noul", "noul": previous},
            "clarity": {"type": "score", "score": clarity},
        },
    }


def checker():
    return turbo.GeminiDecider(api_key="test")


def assess(response, seen=None, **kwargs):
    async def run():
        session = Session(Config())
        try:
            gate = WireGate(session, checker())
            with server(response, seen):
                return await gate.assess(
                    parse_line("click 4 6"), Frame(b"screen", 128, 96, 0), "Task: Read more\nRecent: open", **kwargs
                )
        finally:
            await session.close()

    return asyncio.run(run())


def test_one_click_sends_five_questions_with_a_single_observation():
    seen = []
    verdict = assess(httpx.Response(200, json=reply()), seen)
    assert verdict.action == "allow"
    (request,) = seen
    body = json.loads(request.content)
    assert body["model"] == turbo.MODEL
    assert {key: q["type"] for key, q in body["questions"].items()} == {
        "target": "choice", "risky": "noul", "injection": "noul", "previous": "noul", "clarity": "score"
    }
    text, state, image = body["input"]
    assert "Recent: open" in text["text"] and "click 4 6" in text["text"]
    assert '"x": 4' in state["text"] and image["type"] == "image"


@pytest.mark.parametrize(
    "changes,action,replan",
    [
        (dict(confidence=0.70, risky=0.349, injection=0.449, clarity=2.8), "allow", False),
        (dict(injection=0.45, risky=1.0, confidence=0.1), "deny", False),
        (dict(risky=0.35), "confirm", False),
        (dict(confidence=0.699), "deny", True),
        (dict(confidence=None), "deny", True),
        (dict(target="another"), "deny", True),
        (dict(previous=0.2), "deny", True),
        (dict(clarity=2.7), "deny", True),
    ],
)
def test_click_thresholds(changes, action, replan):
    verdict = assess(httpx.Response(200, json=reply(**changes)))
    assert (verdict.action, verdict.replan) == (action, replan)


def test_local_risk_floor_still_applies():
    verdict = assess(httpx.Response(200, json=reply()), under='button "Delete selected"')
    assert verdict.action == "confirm" and verdict.mandatory


@pytest.mark.parametrize("response", [httpx.Response(503), httpx.Response(200, json=reply(risky=True)), None])
def test_failed_or_incomplete_checks_never_authorize_a_click(response):
    if response is None:
        data = reply()
        del data["answers"]["injection"]
        response = httpx.Response(200, json=data)
    verdict = assess(response)
    assert verdict.action == "deny" and not verdict.replan


def test_risk_requires_approval_even_if_confirmations_are_off(tmp_path, monkeypatch):
    async def run():
        async with app(tmp_path, monkeypatch, mode="background") as client:
            client.session.confirmations = False
            client.approve = False
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            with server(httpx.Response(200, json=reply(risky=0.35))):
                await client.session.brain(model=NoModel()).raw(["click 4 6"])
            assert client.data("confirm.request")[0]["hardGate"] is True
            assert client.lines == []

    asyncio.run(run())


def test_same_chunk_click_checks_the_acknowledged_previous_step(tmp_path, monkeypatch):
    async def run():
        async with app(tmp_path, monkeypatch) as client:
            planner = FakeProvider(script="scroll 4 6 0 40\nclick 5 7\n", chunk=100)
            monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            seen = []
            with server(httpx.Response(200, json=reply(injection=0.5)), seen):
                await client.ask("show the details")
            (request,) = seen
            assert "Recent: scroll 4 6 0 40 (ok)" in json.loads(request.content)["input"][0]["text"]
            assert client.lines == ["scroll 4 6 0 40"]

    asyncio.run(run())


@pytest.mark.parametrize("blocked", [True, False])
def test_only_unclear_click_goes_back_to_planner(tmp_path, monkeypatch, blocked):
    async def run():
        async with app(tmp_path, monkeypatch) as client:
            planner = FakeProvider(script=['click 4 6\ndone "ready"\n', 'say "Which item?"\n'])
            monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            with server(httpx.Response(200, json=reply(confidence=0.4, injection=0.45 if blocked else 0.01))):
                result = await client.ask("show the details")
            assert "click 4 6" not in client.lines
            if blocked:
                assert len(planner.calls) == 1 and result["state"] == "stopped"
            else:
                assert len(planner.calls) == 2 and client.lines == ['say "Which item?"']

    asyncio.run(run())


def intent_reply(choice, confidence=0.95):
    answer = {"choice": choice, "confidence": confidence, "type": "choice"}
    return httpx.Response(200, json={"answers": {"intent": answer}})


def test_only_a_missed_navigation_request_uses_turbo(tmp_path, monkeypatch):
    async def run():
        async with app(tmp_path, monkeypatch) as client:
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            seen = []
            with server(intent_reply("scroll down"), seen):
                local = await client.ask("scroll down")
                assert not seen and "turboIntent" not in local
                result = await client.ask("could we maybe scroll a little further down please")
            (request,) = seen
            assert [block["type"] for block in json.loads(request.content)["input"]] == ["text"]
            assert client.lines[0] == client.lines[1] and client.lines[1].startswith("scroll ")
            assert result["state"] == "done" and result["turboIntent"] is True

    asyncio.run(run())


@pytest.mark.parametrize("choice,confidence", [("scroll down", 0.69), ("press return", 1.0), ("other", 1.0)])
def test_unclear_or_invalid_intent_uses_planner(tmp_path, monkeypatch, choice, confidence):
    async def run():
        async with app(tmp_path, monkeypatch) as client:
            planner = FakeProvider(script='say "Which way?"\n')
            monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            with server(intent_reply(choice, confidence)):
                result = await client.ask("could you scroll over a bit")
            assert len(planner.calls) == 1 and "turboIntent" not in result
            assert client.lines == ['say "Which way?"']

    asyncio.run(run())


def test_no_key_or_compound_task_does_not_classify():
    seen = []
    with server(intent_reply("scroll down"), seen):
        assert asyncio.run(turbo.GeminiDecider().classify_navigation("scroll a bit")) is None
        assert asyncio.run(checker().classify_navigation("scroll up then send the message")) is None
    assert not seen


def test_intent_is_time_limited_and_stop_is_honored(monkeypatch):
    async def stalled(*args, **kwargs):
        await asyncio.Event().wait()

    async def run():
        decision = checker()
        monkeypatch.setattr(decision, "decide", stalled)
        assert turbo.INTENT_TIMEOUT_S == 2.2
        monkeypatch.setattr(turbo, "INTENT_TIMEOUT_S", 0.01)
        assert await decision.classify_navigation("scroll further down") is None
        job = asyncio.create_task(decision.classify_navigation("scroll further down"))
        await asyncio.sleep(0)
        job.cancel()
        with pytest.raises(asyncio.CancelledError):
            await job

    asyncio.run(run())


@pytest.mark.parametrize("text,options", [
    ("could you take this a page down for me", ("scroll up", "scroll down", "page up", "page down")),
    ("can you kinda go back for me", ("go back", "go forward")),
    ("please move forward again", ("go back", "go forward")),
    # Two different groups are ambiguous, so the planner keeps them.
    ("scroll back up", ()),
    ("go back and send it", ()),
])
def test_intent_options_cover_safe_local_procedures(text, options):
    assert turbo.navigation_options(text) == options


@pytest.mark.parametrize("target,expect_turbo", [("Google Chrome", True), ("FixtureApp", False)])
def test_back_navigation_uses_turbo_only_in_a_browser(tmp_path, monkeypatch, target, expect_turbo):
    async def run():
        async with app(tmp_path, monkeypatch) as client:
            client.session.target_app = target
            planner = FakeProvider(script='say "Back where?"\n')
            monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
            monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: checker())
            with server(intent_reply("go back")):
                result = await client.ask("can you kinda go back for me")
            if expect_turbo:
                assert result["state"] == "done" and result["turboIntent"] is True
                assert not planner.calls and len(client.lines) == 1 and client.lines[0].startswith("press ")
            else:
                assert len(planner.calls) == 1 and "turboIntent" not in result

    asyncio.run(run())
