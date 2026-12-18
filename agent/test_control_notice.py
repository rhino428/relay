import asyncio
import contextlib
import io
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import agent as agent_module
from agent import RelayAgent
from control_notice import ControlNotice, _clamp_notice_position, _notice_bounds


class FakeWS:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, raw: str) -> None:
        self.sent.append(json.loads(raw))


class FakePC:
    def __init__(self) -> None:
        self.handlers: dict = {}
        self.localDescription = SimpleNamespace(sdp="answer-sdp")
        self.connectionState = "new"
        self.closed = False

    def on(self, name: str):
        def decorator(fn):
            self.handlers[name] = fn
            return fn

        return decorator

    def addTrack(self, track) -> None:
        self.track = track

    async def setRemoteDescription(self, description) -> None:
        self.remote = description

    async def createAnswer(self):
        return "answer"

    async def setLocalDescription(self, answer) -> None:
        self.local = answer
        self.localDescription = SimpleNamespace(sdp="answer-sdp")

    async def close(self) -> None:
        self.closed = True


class FakeTrack:
    def __init__(self, monitor_index, fps, max_width, max_height) -> None:
        self.region = {"left": 0, "top": 0, "width": 640, "height": 360}
        self.target_size = (640, 360)
        self.fps = fps
        self.stopped = False

    def apply_fps(self, fps) -> None:
        self.fps = fps

    def stop(self) -> None:
        self.stopped = True


class FakeInput:
    def __init__(self, region) -> None:
        self.region = region
        self.released = False

    def release_all(self) -> None:
        self.released = True


class DummyTask:
    def done(self) -> bool:
        return True

    def cancel(self) -> None:
        pass


def make_agent() -> RelayAgent:
    agent = RelayAgent.__new__(RelayAgent)
    agent.name = "Test PC"
    agent.server_url = "http://127.0.0.1:8787"
    agent.ntfy_mode = False
    agent.ntfy_base = ""
    agent.ntfy_topic = ""
    agent.device_id = "pc-test"
    agent.key = "test-key"
    agent.monitor_index = 1
    agent.start_fps = 60
    agent.max_width = 1920
    agent.max_height = 1080
    agent.ice_servers = []
    agent.ws = FakeWS()
    agent.pc = None
    agent.channel = None
    agent.video_track = None
    agent.input = None
    agent.active_client = None
    agent.ws_mode = False
    agent._ws_task = None
    agent._ws_ack = asyncio.Event()
    agent._busy = False
    agent._closing_peer = False
    agent._tasks = set()
    agent._loop = None
    agent.monitor = {"left": 0, "top": 0, "width": 1360, "height": 768}
    return agent


class ControlNoticeSessionTests(unittest.TestCase):
    def test_offer_shows_notice_and_bye_hides_it(self) -> None:
        agent = make_agent()
        agent.monitor = {"left": -1920, "top": 0, "width": 1920, "height": 1080}
        calls: list[str] = []
        shown: list = []
        created: list[FakePC] = []

        def make_pc(*args, **kwargs):
            pc = FakePC()
            created.append(pc)
            return pc

        patches = [
            mock.patch.object(agent_module, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(agent_module, "RTCPeerConnection", make_pc),
            mock.patch.object(
                agent_module, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)
            ),
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(
                agent_module,
                "show_control_notice",
                side_effect=lambda *a, **k: (shown.append(a[0] if a else None), calls.append("show")),
            ),
            mock.patch.object(
                agent_module,
                "hide_control_notice",
                side_effect=lambda: calls.append("hide"),
            ),
        ]
        with contextlib.ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            with contextlib.redirect_stdout(io.StringIO()):
                asyncio.run(agent.handle_offer("web-1", "offer-sdp"))
                self.assertEqual(agent.active_client, "web-1")
                self.assertEqual(calls[-1], "show")
                self.assertEqual(
                    shown,
                    [{"left": -1920, "top": 0, "width": 1920, "height": 1080}],
                )
                self.assertTrue(created[-1].closed is False)

                asyncio.run(
                    agent.handle_message(
                        json.dumps(
                            {
                                "type": "signal",
                                "from": "web-1",
                                "data": {"type": "bye"},
                            }
                        )
                    )
                )
                self.assertIsNone(agent.active_client)
                self.assertEqual(calls[-1], "hide")

    def test_takeover_shows_notice_again_for_new_browser(self) -> None:
        agent = make_agent()
        calls: list[str] = []

        def make_pc(*args, **kwargs):
            return FakePC()

        patches = [
            mock.patch.object(agent_module, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(agent_module, "RTCPeerConnection", make_pc),
            mock.patch.object(
                agent_module, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)
            ),
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(
                agent_module,
                "show_control_notice",
                side_effect=lambda *a, **k: calls.append("show"),
            ),
            mock.patch.object(
                agent_module,
                "hide_control_notice",
                side_effect=lambda: calls.append("hide"),
            ),
        ]
        with contextlib.ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            with contextlib.redirect_stdout(io.StringIO()):
                asyncio.run(agent.handle_offer("web-1", "offer-one"))
                calls.clear()
                asyncio.run(agent.handle_offer("web-2", "offer-two"))
                self.assertEqual(agent.active_client, "web-2")
                self.assertEqual(calls[0], "hide")
                self.assertEqual(calls[-1], "show")

    def test_relay_stream_shows_notice_and_close_hides_it(self) -> None:
        agent = make_agent()
        calls: list[str] = []

        def fake_spawn(coro):
            coro.close()
            return DummyTask()

        agent._spawn = fake_spawn  # type: ignore[method-assign]
        patches = [
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(
                agent_module,
                "show_control_notice",
                side_effect=lambda *a, **k: calls.append("show"),
            ),
            mock.patch.object(
                agent_module,
                "hide_control_notice",
                side_effect=lambda: calls.append("hide"),
            ),
        ]
        with contextlib.ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            with contextlib.redirect_stdout(io.StringIO()):
                asyncio.run(agent.handle_ws_stream("web-stream", 10))
                self.assertEqual(agent.active_client, "web-stream")
                self.assertTrue(agent.ws_mode)
                self.assertEqual(calls[-1], "show")
                asyncio.run(agent.close_peer(notify=False, release_presence=True))
                self.assertIsNone(agent.active_client)
                self.assertEqual(calls[-1], "hide")

    def test_close_peer_hides_notice_even_when_already_clear(self) -> None:
        agent = make_agent()
        calls: list[str] = []
        with mock.patch.object(
            agent_module,
            "hide_control_notice",
            side_effect=lambda: calls.append("hide"),
        ):
            asyncio.run(agent.close_peer(notify=False, release_presence=True))
        self.assertEqual(calls, ["hide"])

    def test_disconnected_peer_closes_session_and_hides_notice(self) -> None:
        agent = make_agent()
        pc = FakePC()
        pc.connectionState = "disconnected"
        agent.pc = pc
        agent.video_track = FakeTrack(1, 60, 1920, 1080)
        agent.input = FakeInput({"left": 0, "top": 0, "width": 640, "height": 360})
        calls: list[str] = []
        with mock.patch.object(agent_module, "DISCONNECTED_GRACE_SECONDS", 0.01), mock.patch.object(
            agent_module,
            "hide_control_notice",
            side_effect=lambda: calls.append("hide"),
        ), contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(agent._close_if_disconnected(pc))
        self.assertIsNone(agent.pc)
        self.assertTrue(pc.closed)
        self.assertIn("hide", calls)

    def test_reconnected_peer_stays_open(self) -> None:
        agent = make_agent()
        pc = FakePC()
        pc.connectionState = "disconnected"
        agent.pc = pc
        calls: list[str] = []
        with mock.patch.object(agent_module, "DISCONNECTED_GRACE_SECONDS", 0.05), mock.patch.object(
            agent_module,
            "hide_control_notice",
            side_effect=lambda: calls.append("hide"),
        ), contextlib.redirect_stdout(io.StringIO()):
            async def run_cycle() -> None:
                task = asyncio.create_task(agent._close_if_disconnected(pc))
                await asyncio.sleep(0.01)
                pc.connectionState = "connected"
                await task

            asyncio.run(run_cycle())
        self.assertIs(agent.pc, pc)
        self.assertFalse(pc.closed)
        self.assertEqual(calls, [])


class ControlNoticeBoundsTests(unittest.TestCase):
    def test_primary_screen_starts_at_left_corner(self) -> None:
        self.assertEqual(_notice_bounds(None, 230, 54, 1360), (12, 12))

    def test_selected_monitor_starts_at_left_corner(self) -> None:
        monitor = {"left": 0, "top": 0, "width": 1920, "height": 1080}
        self.assertEqual(_notice_bounds(monitor, 230, 54, 1360), (12, 12))

    def test_right_hand_monitor_left_corner(self) -> None:
        monitor = {"left": 1920, "top": 0, "width": 1920, "height": 1080}
        self.assertEqual(_notice_bounds(monitor, 230, 54, 1360), (1932, 12))

    def test_left_hand_negative_monitor_left_corner(self) -> None:
        monitor = {"left": -1360, "top": 0, "width": 1360, "height": 768}
        self.assertEqual(_notice_bounds(monitor, 230, 54, 1360), (-1348, 12))

    def test_short_monitor_centers_notice(self) -> None:
        monitor = {"left": 100, "top": 50, "width": 800, "height": 70}
        self.assertEqual(_notice_bounds(monitor, 230, 65, 1360), (112, 52))

    def test_drag_position_stays_inside_desktop(self) -> None:
        bounds = (0, 0, 1360, 768)
        self.assertEqual(_clamp_notice_position(300, 220, 230, 54, bounds), (300, 220))
        self.assertEqual(_clamp_notice_position(-40, -10, 230, 54, bounds), (0, 0))
        self.assertEqual(_clamp_notice_position(2000, 900, 230, 54, bounds), (1130, 714))

    def test_drag_position_handles_negative_monitors(self) -> None:
        bounds = (-1920, 0, 1920, 1080)
        self.assertEqual(
            _clamp_notice_position(-1800, 500, 230, 54, bounds), (-1800, 500)
        )
        self.assertEqual(_clamp_notice_position(-3000, 500, 230, 54, bounds), (-1920, 500))


class ControlNoticeStateTests(unittest.TestCase):
    def test_notice_defaults_to_left_corner_and_has_move_hint(self) -> None:
        from control_notice import NOTICE_SUBTITLE

        self.assertIn("Drag", NOTICE_SUBTITLE)

    def test_hide_before_show_does_not_start_window(self) -> None:
        notice = ControlNotice()
        notice.hide()
        self.assertIsNone(notice._thread)
        notice.shutdown()
        self.assertIsNone(notice._thread)

    def test_show_after_shutdown_does_not_start_window(self) -> None:
        notice = ControlNotice()
        notice.shutdown()
        notice.show()
        self.assertIsNone(notice._thread)
        self.assertFalse(notice._desired)


if __name__ == "__main__":
    unittest.main()
