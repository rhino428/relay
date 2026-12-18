import base64
import io
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

import av
import numpy as np
from PIL import Image

import agent as agent_module
from agent import ScreenTrack, _encode_relay_frame


class FakeCamera:
    def __init__(self, first=None, fail_start=False):
        self.first = first
        self.fail_start = fail_start
        self.started = None
        self.stopped = False
        self.released = False
        self.grabs: list[tuple[bool, bool]] = []

    def start(self, target_fps=60, video_mode=False):
        if self.fail_start:
            raise RuntimeError("no capture")
        self.started = (target_fps, video_mode)

    def grab(self, copy=True, new_frame_only=True):
        self.grabs.append((copy, new_frame_only))
        return self.first

    def stop(self):
        self.stopped = True

    def release(self):
        self.stop()
        self.released = True


class FakeSct:
    monitors = [{}, {"left": 0, "top": 0, "width": 4, "height": 4}]

    def grab(self, region):
        raw = np.zeros((4, 4, 4), dtype=np.uint8)
        return SimpleNamespace(
            bgra=raw.tobytes(), size=(4, 4)
        )

    def close(self):
        pass


def make_track() -> ScreenTrack:
    track = ScreenTrack.__new__(ScreenTrack)
    track._monitor_index = 1
    track._target_size = (4, 4)
    track._region = {"left": 0, "top": 0, "width": 4, "height": 4}
    track._capture_ready = False
    track._cam = None
    track._cam_streaming = False
    track._sct = None
    track._last_array = None
    return track


class StreamingCaptureTests(unittest.TestCase):
    def test_dxcam_streaming_uses_background_thread_and_copies_frames(self) -> None:
        frame = np.full((4, 4, 4), 200, dtype=np.uint8)
        cam = FakeCamera(first=frame)
        track = make_track()
        with mock.patch.object(agent_module, "_dxcam", SimpleNamespace(create=lambda **kw: cam)), mock.patch.object(
            agent_module, "mss", SimpleNamespace(mss=lambda: FakeSct())
        ):
            track._init_capture()
            self.assertTrue(track._cam_streaming)
            self.assertEqual(cam.started, (agent_module.MAX_FPS, True))
            self.assertTrue(cam.grabs and cam.grabs[0] == (True, False))
            captured = track._capture_frame()
            self.assertEqual((captured.width, captured.height), (4, 4))
            self.assertEqual(cam.grabs[-1], (True, False))
            track._release_capture()
            self.assertTrue(cam.stopped)
            self.assertTrue(cam.released)

    def test_dxcam_start_failure_falls_back_to_mss(self) -> None:
        cam = FakeCamera(fail_start=True)
        track = make_track()
        with mock.patch.object(agent_module, "_dxcam", SimpleNamespace(create=lambda **kw: cam)):
            track._init_capture()
        self.assertFalse(track._cam_streaming)
        self.assertIsNone(track._cam)
        self.assertTrue(cam.released)
        self.assertIsNotNone(track._sct)
        captured = track._capture_frame()
        self.assertEqual((captured.width, captured.height), (4, 4))
        track._release_capture()


class RelayFrameEncodingTests(unittest.TestCase):
    def test_relay_frame_is_base64_jpeg_with_matching_size(self) -> None:
        pixels = np.zeros((36, 64, 4), dtype=np.uint8)
        pixels[:, :, 0] = 40
        pixels[:, :, 1] = 90
        pixels[:, :, 2] = 180
        frame = av.VideoFrame.from_ndarray(pixels, format="bgra")
        payload, width, height = _encode_relay_frame(frame)
        self.assertEqual((width, height), (64, 36))
        image = Image.open(io.BytesIO(base64.b64decode(payload)))
        self.assertEqual(image.format, "JPEG")
        self.assertEqual(image.size, (64, 36))


if __name__ == "__main__":
    unittest.main()
