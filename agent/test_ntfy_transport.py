import asyncio
import hashlib
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import agent as agent_module
from agent import (
    RelayAgent,
    decode_ntfy_envelope,
    encode_ntfy_envelope,
    ntfy_topic_for_key,
    ntfy_topic_for_pairing_code,
)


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
        pass


class FakeTrack:
    def __init__(self, monitor_index, fps, max_width, max_height) -> None:
        self.region = {"left": 0, "top": 0, "width": 640, "height": 360}
        self.target_size = (640, 360)
        self.fps = fps

    def stop(self) -> None:
        pass


class FakeInput:
    def __init__(self, region) -> None:
        self.region = region

    def release_all(self) -> None:
        pass


def make_dual_agent() -> tuple[RelayAgent, list[str]]:
    agent = RelayAgent.__new__(RelayAgent)
    agent.name = "Dual Test PC"
    agent.server_url = "http://127.0.0.1:8787"
    agent.transport = "both"
    agent.use_ws = True
    agent.use_ntfy = True
    agent.ntfy_mode = False
    agent.ntfy_base = "https://ntfy.envs.net"
    agent.ntfy_topic = ntfy_topic_for_key("test-key")
    agent.device_id = "pc-dual-test"
    agent.device = {
        "id": "pc-dual-test",
        "name": "Dual Test PC",
        "os": "Windows 11",
        "hostname": "dual",
        "version": "0.1.0",
        "cpu": "Test CPU",
        "gpu": "",
        "cores": 4,
        "memoryGb": 8,
        "screen": {"width": 1920, "height": 1080},
        "stream": {"width": 1920, "height": 1080, "fps": 60},
    }
    agent.key = "test-key"
    agent.monitor_index = 1
    agent.start_fps = 60
    agent.max_width = 1920
    agent.max_height = 1080
    agent.ice_servers = [{"urls": ["stun:stun.l.google.com:19302"]}]
    agent.ws = FakeWS()
    agent.ntfy_ws = FakeWS()
    agent.pc = None
    agent.channel = None
    agent.video_track = None
    agent.input = None
    agent.active_client = None
    agent.active_transport = None
    agent.ws_mode = False
    agent._ws_task = None
    agent._ws_ack = asyncio.Event()
    agent._busy = False
    agent._closing_peer = False
    agent._tasks = set()
    agent._client_transports = {}
    agent._ntfy_publish_lock = None
    agent._last_publish_warning = 0.0
    agent._loop = None
    agent.monitor = {"left": 0, "top": 0, "width": 1360, "height": 768}
    published: list[str] = []
    agent._publish_ntfy = lambda encoded: published.append(encoded)
    return agent, published


def decode_all(published: list[str]) -> list[dict]:
    return [env for env in (decode_ntfy_envelope(item) for item in published) if env]


class NtfyTransportTests(unittest.TestCase):
    def test_topic_and_envelope_match_the_browser_format(self) -> None:
        normalized = "TESTKEY"
        expected = hashlib.sha256(f"relay-v1:{normalized}".encode("utf-8")).hexdigest()[:32]
        self.assertEqual(ntfy_topic_for_key("test-key"), f"relay-{expected}")
        self.assertEqual(
            ntfy_topic_for_key(" Test-Key "),
            ntfy_topic_for_key("testkey"),
        )
        expected_device = hashlib.sha256(
            b"relay-device-v1:ABCD2345"
        ).hexdigest()[:32]
        self.assertEqual(
            ntfy_topic_for_pairing_code("abcd-2345"),
            f"relay-d-{expected_device}",
        )
        self.assertEqual(
            ntfy_topic_for_pairing_code("ABCD-2345"),
            ntfy_topic_for_pairing_code("abcd2345"),
        )

        payload = encode_ntfy_envelope(
            {
                "v": 1,
                "k": "signal",
                "from": "pc-dual-test",
                "to": "web-1",
                "data": {"type": "bye"},
            }
        )
        decoded = decode_ntfy_envelope(payload)
        self.assertIsNotNone(decoded)
        self.assertEqual(decoded["k"], "signal")
        self.assertEqual(decoded["to"], "web-1")

    def test_hello_answers_on_ntfy_without_sending_ws_register(self) -> None:
        agent, published = make_dual_agent()
        frame = {
            "event": "message",
            "message": encode_ntfy_envelope(
                {"v": 1, "k": "hello", "from": "browser-1"}
            ),
        }
        asyncio.run(agent.handle_ntfy_event(json.dumps(frame)))
        envelopes = decode_all(published)
        self.assertEqual(len(envelopes), 1)
        self.assertEqual(envelopes[0]["k"], "register")
        self.assertEqual(envelopes[0]["from"], "pc-dual-test")
        self.assertEqual(envelopes[0]["data"]["device"]["id"], "pc-dual-test")
        self.assertEqual(
            envelopes[0]["data"]["iceServers"],
            [{"urls": ["stun:stun.l.google.com:19302"]}],
        )
        self.assertEqual(agent.ws.sent, [])

    def test_pairing_code_topic_carries_cross_account_signals(self) -> None:
        agent, _published = make_dual_agent()
        patches = [
            mock.patch.object(agent_module, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(agent_module, "RTCPeerConnection", lambda *a, **k: FakePC()),
            mock.patch.object(
                agent_module, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)
            ),
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(agent_module, "show_control_notice", lambda *a, **k: None),
            mock.patch.object(agent_module, "hide_control_notice", lambda *a, **k: None),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)

        agent.show_pairing_code("ABCD-2345")
        device_topic = ntfy_topic_for_pairing_code("ABCD-2345")
        self.assertEqual(agent.ntfy_device_topic, device_topic)
        calls: list[tuple[str, str]] = []
        agent.ntfy_device_ws = object()
        agent._publish_ntfy_topic = (
            lambda encoded, topic=None: calls.append(
                (topic or agent.ntfy_topic, encoded)
            )
        )

        hello = {
            "event": "message",
            "message": encode_ntfy_envelope(
                {"v": 1, "k": "hello", "from": "browser-other-code"}
            ),
        }
        asyncio.run(agent.handle_ntfy_event(json.dumps(hello), topic=device_topic))
        hello_topics = {topic for topic, _ in calls}
        # Reply on the topic that asked, so one hello costs one ntfy request.
        self.assertEqual(hello_topics, {device_topic})

        calls.clear()
        offer = {
            "event": "message",
            "message": encode_ntfy_envelope(
                {
                    "v": 1,
                    "k": "signal",
                    "from": "browser-other-code",
                    "to": "pc-dual-test",
                    "data": {"type": "offer", "sdp": "offer-sdp"},
                }
            ),
        }
        asyncio.run(agent.handle_ntfy_event(json.dumps(offer), topic=device_topic))
        decoded = [
            (topic, decode_ntfy_envelope(encoded))
            for topic, encoded in calls
        ]
        answers = [
            (topic, env)
            for topic, env in decoded
            if env
            and env.get("k") == "signal"
            and env.get("to") == "browser-other-code"
            and env.get("data", {}).get("type") == "answer"
        ]
        self.assertTrue(answers)
        self.assertTrue(all(topic == device_topic for topic, _env in answers))

    def test_ntfy_offer_gets_answer_and_bye_over_ntfy(self) -> None:
        agent, published = make_dual_agent()
        patches = [
            mock.patch.object(agent_module, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(agent_module, "RTCPeerConnection", lambda *a, **k: FakePC()),
            mock.patch.object(
                agent_module, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)
            ),
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(agent_module, "show_control_notice", lambda *a, **k: None),
            mock.patch.object(agent_module, "hide_control_notice", lambda *a, **k: None),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)

        frame = {
            "event": "message",
            "message": encode_ntfy_envelope(
                {
                    "v": 1,
                    "k": "signal",
                    "from": "browser-ntfy",
                    "to": "pc-dual-test",
                    "data": {"type": "offer", "sdp": "offer-sdp"},
                }
            ),
        }
        asyncio.run(agent.handle_ntfy_event(json.dumps(frame)))
        self.assertEqual(agent.active_client, "browser-ntfy")
        self.assertEqual(agent.active_transport, "ntfy")
        self.assertTrue(agent._busy)

        envelopes = decode_all(published)
        signals = [env for env in envelopes if env["k"] == "signal"]
        self.assertTrue(signals)
        self.assertEqual(signals[0]["to"], "browser-ntfy")
        self.assertEqual(signals[0]["data"]["type"], "answer")
        self.assertEqual(signals[0]["data"]["sdp"], "answer-sdp")
        self.assertFalse(
            any(
                message.get("type") == "signal"
                and message.get("target") == "browser-ntfy"
                and message.get("data", {}).get("type") == "answer"
                for message in agent.ws.sent
            )
        )
        presence = [env for env in envelopes if env["k"] == "register"]
        self.assertTrue(any(env["data"]["busy"] is True for env in presence))

        asyncio.run(agent.close_peer(notify=True, release_presence=True))
        envelopes = decode_all(published)
        byes = [
            env
            for env in envelopes
            if env["k"] == "signal"
            and env["to"] == "browser-ntfy"
            and env["data"].get("type") == "bye"
        ]
        self.assertEqual(len(byes), 1)

    def test_ws_offer_keeps_answer_on_ws_in_dual_mode(self) -> None:
        agent, published = make_dual_agent()
        patches = [
            mock.patch.object(agent_module, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(agent_module, "RTCPeerConnection", lambda *a, **k: FakePC()),
            mock.patch.object(
                agent_module, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)
            ),
            mock.patch.object(agent_module, "ScreenTrack", FakeTrack),
            mock.patch.object(agent_module, "InputController", FakeInput),
            mock.patch.object(agent_module, "show_control_notice", lambda *a, **k: None),
            mock.patch.object(agent_module, "hide_control_notice", lambda *a, **k: None),
        ]
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)

        asyncio.run(
            agent.handle_message(
                json.dumps(
                    {
                        "type": "signal",
                        "from": "browser-ws",
                        "data": {"type": "offer", "sdp": "offer-sdp"},
                    }
                )
            )
        )
        self.assertEqual(agent.active_client, "browser-ws")
        self.assertEqual(agent.active_transport, "ws")
        ws_answers = [
            message
            for message in agent.ws.sent
            if message.get("type") == "signal"
            and message.get("target") == "browser-ws"
            and message.get("data", {}).get("type") == "answer"
        ]
        self.assertEqual(len(ws_answers), 1)
        ntfy_answers = [
            env
            for env in decode_all(published)
            if env["k"] == "signal"
            and env["to"] == "browser-ws"
            and env["data"].get("type") == "answer"
        ]
        self.assertEqual(ntfy_answers, [])
        # Presence updates still reach both channels.
        self.assertTrue(
            any(m.get("type") == "presence" and m.get("busy") is True for m in agent.ws.sent)
        )
        self.assertTrue(
            any(
                env["k"] == "register" and env["data"]["busy"] is True
                for env in decode_all(published)
            )
        )

    def test_presence_and_heartbeat_broadcast_on_ntfy(self) -> None:
        agent, published = make_dual_agent()
        asyncio.run(agent.set_presence(True))
        asyncio.run(agent.set_presence(False))
        envelopes = decode_all(published)
        self.assertEqual([env["data"]["busy"] for env in envelopes], [True, False])
        self.assertTrue(
            any(m.get("type") == "presence" and m.get("busy") is True for m in agent.ws.sent)
        )
        self.assertTrue(
            any(m.get("type") == "presence" and m.get("busy") is False for m in agent.ws.sent)
        )

        async def run_heartbeat() -> None:
            with mock.patch.object(agent_module, "NTFY_HEARTBEAT_SECONDS", 0.01):
                task = asyncio.create_task(agent._ntfy_heartbeat_loop())
                await asyncio.sleep(0.035)
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

        before = len(published)
        asyncio.run(run_heartbeat())
        self.assertGreater(len(published), before)
        self.assertTrue(all(env["k"] == "register" for env in decode_all(published[before:])))

    def test_rate_limited_publish_waits_for_refill_and_retries(self) -> None:
        agent, _published = make_dual_agent()
        attempts: list[str] = []
        sleeps: list[float] = []

        class RateLimited(Exception):
            code = 429
            headers = {"Retry-After": "1"}

        def publish(encoded: str, topic: str = "") -> None:
            attempts.append(topic)
            if len(attempts) < 3:
                raise RateLimited("limit reached")

        async def fake_sleep(seconds: float) -> None:
            sleeps.append(seconds)

        agent._publish_ntfy_topic = publish
        with mock.patch.object(agent_module.asyncio, "sleep", fake_sleep):
            asyncio.run(
                agent._send_ntfy_payload(
                    {"type": "register", "device": agent.device}
                )
            )
        self.assertEqual(len(attempts), 3)
        self.assertEqual(sleeps, [5.5, 5.5])

    def test_ntfy_stream_request_gets_bye_instead_of_frames(self) -> None:
        agent, published = make_dual_agent()
        asyncio.run(
            agent.handle_message(
                json.dumps(
                    {
                        "type": "signal",
                        "from": "browser-ntfy",
                        "data": {"type": "stream", "fps": 30},
                    }
                ),
                transport="ntfy",
            )
        )
        envelopes = decode_all(published)
        byes = [
            env
            for env in envelopes
            if env["k"] == "signal"
            and env["to"] == "browser-ntfy"
            and env["data"].get("type") == "bye"
        ]
        self.assertEqual(len(byes), 1)
        self.assertEqual(agent.active_client, None)
        self.assertEqual(agent.ws_mode, False)


    def test_member_topics_start_listeners_and_receive_register(self) -> None:
        agent, _published = make_dual_agent()
        member_topic = ntfy_topic_for_key("member-key")

        async def scenario() -> None:
            started: list[str] = []
            cancelled: list[str] = []

            async def fake_member_loop(topic: str) -> None:
                started.append(topic)
                try:
                    await asyncio.sleep(30)
                except asyncio.CancelledError:
                    cancelled.append(topic)
                    raise

            agent._run_ntfy_member_loop = fake_member_loop
            await agent.handle_message(
                json.dumps(
                    {
                        "type": "ntfyTopics",
                        "topics": [member_topic, agent.ntfy_topic],
                    }
                )
            )
            await asyncio.sleep(0)
            self.assertEqual(started, [member_topic])
            self.assertIn(member_topic, agent._ntfy_member_tasks)
            self.assertNotIn(agent.ntfy_topic, agent._ntfy_member_tasks)

            calls: list[tuple[str, str]] = []
            agent._publish_ntfy_topic = (
                lambda encoded, topic=None: calls.append(
                    (topic or agent.ntfy_topic, encoded)
                )
            )
            agent._ntfy_member_ws[member_topic] = object()
            await agent._send_ntfy_payload(
                {"type": "register", "device": agent.device}
            )
            self.assertIn(member_topic, {topic for topic, _ in calls})

            hello = {
                "event": "message",
                "message": encode_ntfy_envelope(
                    {"v": 1, "k": "hello", "from": "browser-member"}
                ),
            }
            calls.clear()
            await agent.handle_ntfy_event(json.dumps(hello), topic=member_topic)
            self.assertEqual({topic for topic, _ in calls}, {member_topic})

            await agent.handle_message(
                json.dumps({"type": "ntfyTopics", "topics": []})
            )
            await asyncio.sleep(0)
            self.assertNotIn(member_topic, agent._ntfy_member_tasks)
            self.assertIn(member_topic, cancelled)

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
