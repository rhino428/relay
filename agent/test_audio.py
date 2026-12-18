import asyncio
import importlib.util
import pathlib
import unittest
from types import SimpleNamespace
from unittest import mock

import numpy as np
from aiortc import RTCPeerConnection, RTCSessionDescription
from aiortc.mediastreams import VideoStreamTrack

MODULE_PATH = pathlib.Path(__file__).with_name("agent.py")
SPEC = importlib.util.spec_from_file_location("relay_agent_audio_module", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
relay = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(relay)

AUDIO_VIDEO_OFFER = (
    "v=0\r\n"
    "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
    "a=recvonly\r\n"
    "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
    "a=recvonly\r\n"
)
VIDEO_ONLY_OFFER = (
    "v=0\r\n"
    "m=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
    "a=recvonly\r\n"
)


class SystemAudioTrackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.track = relay.SystemAudioTrack()
        self.track._ensure_capture = lambda: None  # type: ignore[method-assign]

    def tearDown(self) -> None:
        self.track.stop()

    def test_recv_emits_20ms_stereo_s16_frames_and_silence_on_underrun(self) -> None:
        first = bytes((index % 251) for index in range(relay.SystemAudioTrack.FRAME_BYTES))
        self.track._enqueue_pcm(first)
        frame1 = asyncio.run(self.track.recv())
        frame2 = asyncio.run(self.track.recv())
        self.assertEqual(frame1.format.name, "s16")
        self.assertEqual(frame1.layout.name, "stereo")
        self.assertEqual(frame1.samples, 960)
        self.assertEqual(frame1.sample_rate, 48000)
        self.assertEqual(bytes(frame1.planes[0]), first)
        self.assertEqual(frame1.pts, 0)
        self.assertEqual(frame2.pts, 960)
        self.assertEqual(
            bytes(frame2.planes[0]),
            bytes(relay.SystemAudioTrack.FRAME_BYTES),
        )

    def test_queue_drops_oldest_chunks_when_full(self) -> None:
        size = relay.SystemAudioTrack.FRAME_BYTES
        for index in range(relay.SystemAudioTrack.MAX_QUEUED_CHUNKS + 3):
            self.track._enqueue_pcm(bytes([index]) * size)
        self.assertEqual(
            self.track._queue.qsize(), relay.SystemAudioTrack.MAX_QUEUED_CHUNKS
        )
        first = self.track._queue.get_nowait()
        latest = None
        while not self.track._queue.empty():
            latest = self.track._queue.get_nowait()
        self.assertEqual(first[0], 3)
        self.assertIsNotNone(latest)
        self.assertEqual(latest[0], relay.SystemAudioTrack.MAX_QUEUED_CHUNKS + 2)

    def test_next_chunk_keeps_recent_audio_when_queue_builds_up(self) -> None:
        size = relay.SystemAudioTrack.FRAME_BYTES
        for index in range(8):
            self.track._enqueue_pcm(bytes([index]) * size)
        chunk = self.track._next_chunk()
        self.assertEqual(chunk[0], 4)

    def test_pcm_conversion_repeats_mono_and_clips_samples(self) -> None:
        mono = np.array([[0.5], [-0.5], [2.0], [-2.0]], dtype=np.float32)
        pcm = relay._pcm16_from_float(mono, 2)
        samples = np.frombuffer(pcm, dtype=np.int16)
        self.assertEqual(samples.tolist(), [16383, 16383, -16383, -16383, 32767, 32767, -32767, -32767])

    def test_capture_failure_stops_track_and_reports_unavailable(self) -> None:
        events = []
        self.track._on_unavailable = lambda: events.append("down")
        fake_soundcard = SimpleNamespace(
            default_speaker=mock.Mock(side_effect=RuntimeError("no speaker"))
        )
        with (
            mock.patch.object(relay, "_soundcard", fake_soundcard),
            mock.patch.object(relay, "_np", object()),
            mock.patch.object(relay, "log"),
        ):
            self.track._capture_loop()
        self.assertEqual(events, ["down"])
        self.assertEqual(self.track.readyState, "ended")


class AudioOfferDetectionTests(unittest.TestCase):
    def test_detects_audio_sections_that_can_receive(self) -> None:
        self.assertTrue(relay.sdp_accepts_audio(AUDIO_VIDEO_OFFER))
        self.assertFalse(relay.sdp_accepts_audio(VIDEO_ONLY_OFFER))
        self.assertFalse(
            relay.sdp_accepts_audio(
                "v=0\r\nm=audio 0 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n"
            )
        )
        self.assertFalse(
            relay.sdp_accepts_audio(
                "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly\r\n"
            )
        )
        self.assertTrue(
            relay.sdp_accepts_audio(
                "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n"
                "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n"
            )
        )


class RelayAudioOfferTests(unittest.TestCase):
    def _run_offer(self, offer_sdp: str):
        created = []

        class FakeAudio(relay.SystemAudioTrack):
            def __init__(self, *args, **kwargs) -> None:
                super().__init__(*args, **kwargs)
                self.stopped = False
                created.append(self)

            def stop(self) -> None:
                self.stopped = True
                super().stop()

        class CollectingPC:
            def __init__(self) -> None:
                self.handlers = {}
                self.tracks = []
                self.localDescription = SimpleNamespace(sdp="answer-sdp")
                self.connectionState = "new"

            def on(self, name: str):
                def decorator(fn):
                    self.handlers[name] = fn
                    return fn

                return decorator

            def addTrack(self, track) -> None:
                self.tracks.append(track)

            async def setRemoteDescription(self, description) -> None:
                self.remote = description

            async def createAnswer(self):
                return "answer"

            async def setLocalDescription(self, answer) -> None:
                self.local = answer

            async def close(self) -> None:
                pass

        class FakeVideo:
            def __init__(self, monitor_index, fps, max_width, max_height) -> None:
                self.region = {"left": 0, "top": 0, "width": 640, "height": 360}
                self.target_size = (640, 360)
                self.fps = fps
                self.stopped = False

            def stop(self) -> None:
                self.stopped = True

        class FakeInput:
            def __init__(self, region) -> None:
                self.region = region

            def release_all(self) -> None:
                pass

        agent = relay.RelayAgent.__new__(relay.RelayAgent)
        agent.name = "Test PC"
        agent.server_url = "http://127.0.0.1:8787"
        agent.monitor_index = 1
        agent.start_fps = 60
        agent.max_width = 1920
        agent.max_height = 1080
        agent.ice_servers = []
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
        agent._last_client_seen = 0.0
        agent.send_ws = mock.AsyncMock()
        agent.set_presence = mock.AsyncMock()
        agent._show_control_notice = lambda: None
        agent._spawn = lambda coro: (coro.close() or SimpleNamespace(done=lambda: True))

        pc = CollectingPC()
        patches = (
            mock.patch.object(relay, "RTCPeerConnection", lambda *a, **k: pc),
            mock.patch.object(relay, "RTCConfiguration", lambda **kw: None),
            mock.patch.object(relay, "RTCSessionDescription", lambda **kw: SimpleNamespace(**kw)),
            mock.patch.object(relay, "ScreenTrack", FakeVideo),
            mock.patch.object(relay, "InputController", FakeInput),
            mock.patch.object(relay, "SystemAudioTrack", FakeAudio),
            mock.patch.object(relay, "_soundcard", object()),
            mock.patch.object(relay, "_np", object()),
        )
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        asyncio.run(agent.handle_offer("web-1", offer_sdp))
        return agent, pc, created

    def test_offer_with_audio_adds_sound_track_and_stops_it_on_close(self) -> None:
        agent, pc, created = self._run_offer(AUDIO_VIDEO_OFFER)
        self.assertEqual(len(pc.tracks), 2)
        self.assertIs(agent.audio_track, created[0])
        self.assertFalse(created[0].stopped)
        asyncio.run(agent.close_peer(notify=False, release_presence=False))
        self.assertTrue(created[0].stopped)

    def test_video_only_offer_adds_no_sound_track(self) -> None:
        agent, pc, created = self._run_offer(VIDEO_ONLY_OFFER)
        self.assertEqual(len(pc.tracks), 1)
        self.assertEqual(created, [])
        self.assertIsNone(agent.audio_track)
        asyncio.run(agent.close_peer(notify=False, release_presence=False))


class DummyVideo(VideoStreamTrack):
    pass


class RealNegotiationTests(unittest.TestCase):
    async def _negotiate(self, include_audio: bool) -> tuple[bool, str]:
        offerer = RTCPeerConnection()
        answerer = RTCPeerConnection()
        track = None
        try:
            if include_audio:
                offerer.addTransceiver("audio", "recvonly")
            offerer.addTransceiver("video", "recvonly")
            offerer.createDataChannel("control")
            await offerer.setLocalDescription(await offerer.createOffer())
            offer_sdp = offerer.localDescription.sdp
            self.assertEqual(relay.sdp_accepts_audio(offer_sdp), include_audio)

            answerer.addTrack(DummyVideo())
            if relay.sdp_accepts_audio(offer_sdp):
                track = relay.SystemAudioTrack()
                track._ensure_capture = lambda: None  # type: ignore[method-assign]
                answerer.addTrack(track)
            await answerer.setRemoteDescription(
                RTCSessionDescription(sdp=offer_sdp, type="offer")
            )
            await answerer.setLocalDescription(await answerer.createAnswer())
            answer_sdp = answerer.localDescription.sdp
            await offerer.setRemoteDescription(
                RTCSessionDescription(sdp=answer_sdp, type="answer")
            )
            return include_audio, answer_sdp
        finally:
            if track is not None:
                track.stop()
            await answerer.close()
            await offerer.close()

    def test_audio_video_offer_negotiates_sendonly_audio(self) -> None:
        include_audio, answer = asyncio.run(self._negotiate(True))
        self.assertTrue(include_audio)
        m_lines = [line.split()[0] for line in answer.splitlines() if line.startswith("m=")]
        self.assertEqual(m_lines, ["m=audio", "m=video", "m=application"])
        self.assertIn("a=sendonly", answer.splitlines())

    def test_legacy_video_only_offer_negotiates_without_audio(self) -> None:
        include_audio, answer = asyncio.run(self._negotiate(False))
        self.assertFalse(include_audio)
        m_lines = [line.split()[0] for line in answer.splitlines() if line.startswith("m=")]
        self.assertEqual(m_lines, ["m=video", "m=application"])


if __name__ == "__main__":
    unittest.main()
