#!/usr/bin/env python3
"""Relay host agent.

Runs on the home PC. It captures the selected screen, streams it to a browser
over WebRTC, and applies mouse, keyboard and scroll input from the browser.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import ctypes
import getpass
import gzip
import hashlib
import io
import json
import math
import os
import platform
import queue
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import quote, urlparse

import aiortc.codecs as _aiortc_codecs
import av
import mss
from aiortc import (
    RTCConfiguration,
    RTCIceServer,
    RTCPeerConnection,
    RTCSessionDescription,
    VideoStreamTrack,
)
from aiortc.codecs.vpx import Vp8Encoder as _BaseVp8Encoder
from aiortc.mediastreams import (
    VIDEO_CLOCK_RATE,
    VIDEO_TIME_BASE,
    AudioStreamTrack,
    MediaStreamError,
    convert_timebase,
)
from PIL import Image

try:  # fast pixel conversion for the screen capture path
    import numpy as _np
except Exception:  # pragma: no cover - optional dependency
    _np = None

if sys.platform == "win32":
    try:  # Windows speaker loopback (WASAPI) for PC sound output
        import soundcard as _soundcard
    except Exception:  # pragma: no cover - optional dependency
        _soundcard = None
else:
    _soundcard = None

try:  # Windows Desktop Duplication capture (much faster than GDI)
    import dxcam as _dxcam
except Exception:  # pragma: no cover - non-Windows or optional dependency
    _dxcam = None


def _harden_dxcam_release() -> None:
    """Fix dxcam double-releasing COM pointers on Windows.

    dxcam calls .Release() on a comtypes pointer and then drops it. The
    comtypes wrapper calls Release() again in __del__, which corrupts COM
    reference counts and can log an access violation when a session closes.
    """
    if _dxcam is None:
        return
    try:
        from dxcam.core.dxgi_duplicator import DXGIDuplicator
        from dxcam.core.stagesurf import StageSurface
    except Exception:
        return
    if getattr(DXGIDuplicator, "_relay_safe_release", False):
        return

    def release_duplicator(self: Any) -> None:
        if self.duplicator is None:
            return
        try:
            self.release_frame()
        except Exception:
            pass
        try:
            if getattr(self, "texture", None) is not None:
                self.texture = None
        except Exception:
            pass
        # Clear the wrapper and let comtypes Release it once from __del__.
        self.duplicator = None

    def release_stage_surface(self: Any) -> None:
        try:
            if getattr(self, "interface", None) is not None:
                self.interface = None
        except Exception:
            pass
        try:
            if getattr(self, "texture", None) is not None:
                self.texture = None
        except Exception:
            pass
        try:
            self.width = 0
            self.height = 0
        except Exception:
            pass

    try:
        DXGIDuplicator.release = release_duplicator  # type: ignore[method-assign]
        StageSurface.release = release_stage_surface  # type: ignore[method-assign]
        DXGIDuplicator._relay_safe_release = True  # type: ignore[attr-defined]
        StageSurface._relay_safe_release = True  # type: ignore[attr-defined]
    except Exception:
        pass


if _dxcam is not None:
    _harden_dxcam_release()
from pynput.keyboard import Controller as KeyboardController
from pynput.keyboard import KeyCode
from pynput.mouse import Button
from pynput.mouse import Controller as MouseController

try:
    from control_notice import (
        hide_control_notice,
        show_control_notice,
        shutdown_control_notice,
    )
except ImportError:  # imported as the agent.agent package
    from .control_notice import (
        hide_control_notice,
        show_control_notice,
        shutdown_control_notice,
    )

try:  # optional virtual Xbox controller (needs ViGEmBus on Windows)
    import vgamepad as _vgamepad
except Exception:  # pragma: no cover - the dependency is optional
    _vgamepad = None

try:  # websockets >= 13
    from websockets.asyncio.client import connect as ws_connect
except ImportError:  # websockets 12
    from websockets import connect as ws_connect

VERSION = "0.1.0"
MIN_FPS = 5
MAX_FPS = 60
DISCONNECTED_GRACE_SECONDS = 6.0
NTFY_HEARTBEAT_SECONDS = 35.0

# Browser key codes that need the Windows extended-key flag.
EXTENDED_VKS = {
    33,
    34,
    35,
    36,
    37,
    38,
    39,
    40,
    44,
    45,
    46,
    91,
    92,
    93,
    106,
    109,
    110,
    111,
    144,
    145,
}
MODIFIER_VKS = {16: 160, 17: 162, 18: 164}  # generic -> left-hand VK

# Keyboard/mouse fallback for the on-screen Xbox controller.
FALLBACK_GAMEPAD_KEYS = {
    0: 32,  # A -> Space
    1: 8,  # B -> Backspace
    2: 82,  # X -> R
    3: 69,  # Y -> E
    4: 81,  # LB -> Q
    5: 70,  # RB -> F
    8: 9, 9: 27,  # View -> Tab, Menu -> Esc
    12: 38, 13: 40, 14: 37, 15: 39,  # D-pad -> arrows
}
FALLBACK_GAMEPAD_MOUSE = {6: 0, 7: 2}  # LT -> left click, RT -> right click


def make_key_code(vk: int) -> KeyCode:
    mapped = MODIFIER_VKS.get(vk, vk)
    if platform.system() == "Windows" and vk in EXTENDED_VKS:
        try:
            return KeyCode.from_vk(mapped, _flags=1)
        except Exception:
            pass
    return KeyCode.from_vk(mapped)


class AuthError(Exception):
    """The relay server rejected our access key."""


def log(message: str) -> None:
    print(f"[relay] {message}", flush=True)


def normalize_relay_key(key: str) -> str:
    return "".join(
        char
        for char in key.strip().upper()
        if ("A" <= char <= "Z") or ("0" <= char <= "9")
    )


def ntfy_topic_for_key(key: str) -> str:
    normalized = normalize_relay_key(key)
    digest = hashlib.sha256(f"relay-v1:{normalized}".encode("utf-8")).hexdigest()
    return f"relay-{digest[:32]}"


def ntfy_topic_for_pairing_code(code: str) -> str:
    normalized = normalize_relay_key(code)
    digest = hashlib.sha256(
        f"relay-device-v1:{normalized}".encode("utf-8")
    ).hexdigest()
    return f"relay-d-{digest[:32]}"


def encode_ntfy_envelope(envelope: dict[str, Any]) -> str:
    raw = json.dumps(envelope, separators=(",", ":")).encode("utf-8")
    compressed = gzip.compress(raw)
    encoded = base64.urlsafe_b64encode(compressed).decode("ascii").rstrip("=")
    return f"gz.{encoded}"


def decode_ntfy_envelope(payload: Any) -> Optional[dict[str, Any]]:
    if not isinstance(payload, str):
        return None
    try:
        if payload.startswith("gz."):
            encoded = payload[3:]
            encoded += "=" * (-len(encoded) % 4)
            raw = gzip.decompress(base64.urlsafe_b64decode(encoded.encode("ascii")))
        elif payload.startswith("js."):
            encoded = payload[3:]
            encoded += "=" * (-len(encoded) % 4)
            raw = base64.urlsafe_b64decode(encoded.encode("ascii"))
        else:
            return None
        value = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if (
        not isinstance(value, dict)
        or value.get("v") != 1
        or value.get("k") not in ("hello", "register", "signal")
        or not isinstance(value.get("from"), str)
    ):
        return None
    return value


def is_admin() -> bool:
    if platform.system() != "Windows":
        return False
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


# ---------------------------------------------------------------------------
# System information
# ---------------------------------------------------------------------------


def enable_dpi_awareness() -> None:
    """Keep capture pixels and mouse pixels in the same coordinate space."""
    if platform.system() != "Windows":
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)  # per-monitor aware
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def os_label() -> str:
    system = platform.system()
    if system == "Windows":
        try:
            build = sys.getwindowsversion().build  # type: ignore[attr-defined]
            return "Windows 11" if build >= 22000 else "Windows 10"
        except Exception:
            return "Windows"
    if system == "Darwin":
        version = platform.mac_ver()[0]
        return f"macOS {version}".strip()
    return f"{system} {platform.release()}".strip()


def cpu_label() -> str:
    if platform.system() == "Windows":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                value, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                name = " ".join(str(value).split())
                if name:
                    return name[:80]
        except Exception:
            pass
    raw = platform.processor() or os.environ.get("PROCESSOR_IDENTIFIER", "")
    return " ".join(str(raw).split())[:80]


def gpu_label() -> str:
    if platform.system() != "Windows":
        return ""
    # Read the display driver name from the registry first: it takes about
    # 3 ms instead of ~0.5 s for a PowerShell process at every startup.
    try:
        import winreg

        class_path = (
            r"SYSTEM\CurrentControlSet\Control\Class"
            "\\"
            r"{4d36e968-e325-11ce-bfc1-08002be10318}"
        )
        names: list[str] = []
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, class_path) as key:
            index = 0
            while True:
                try:
                    subkey = winreg.EnumKey(key, index)
                except OSError:
                    break
                index += 1
                if not subkey.isdigit():
                    continue
                try:
                    with winreg.OpenKey(key, subkey) as adapter:
                        value, _ = winreg.QueryValueEx(adapter, "DriverDesc")
                        name = " ".join(str(value).split())
                        if name and name not in names:
                            names.append(name)
                except OSError:
                    continue
        if names:
            real = [
                name
                for name in names
                if not any(
                    token in name.lower()
                    for token in ("virtual", "remote", "basic display")
                )
            ]
            return (real[0] if real else names[0])[:80]
    except Exception:
        pass
    try:
        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        result = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "(Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name)",
            ],
            capture_output=True,
            text=True,
            timeout=6,
            creationflags=creation_flags,
        )
        return " ".join(result.stdout.split())[:80]
    except Exception:
        return ""


class _MemoryStatusEx(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


def memory_gb() -> int:
    if platform.system() == "Windows":
        try:
            status = _MemoryStatusEx()
            status.dwLength = ctypes.sizeof(_MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return int(round(status.ullTotalPhys / (1024**3)))
        except Exception:
            pass
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        return int(round(pages * page_size / (1024**3)))
    except Exception:
        return 0


def load_device_id() -> str:
    home = Path(os.environ.get("RELAY_HOME", str(Path.home() / ".relay")))
    path = home / "device_id"
    try:
        existing = path.read_text(encoding="utf-8").strip()
        if existing and len(existing) <= 64:
            return existing
    except OSError:
        pass

    device_id = f"pc-{uuid.uuid4().hex[:12]}"
    try:
        home.mkdir(parents=True, exist_ok=True)
        path.write_text(device_id, encoding="utf-8")
    except OSError:
        pass
    return device_id


def fit_size(width: int, height: int, max_width: int, max_height: int) -> tuple[int, int]:
    scale = 1.0
    if max_width > 0:
        scale = min(scale, max_width / width)
    if max_height > 0:
        scale = min(scale, max_height / height)
    out_w = max(2, int(round(width * scale / 2)) * 2)
    out_h = max(2, int(round(height * scale / 2)) * 2)
    return out_w, out_h


def pick_monitor(sct: mss.mss, index: int) -> dict[str, int]:
    monitors = sct.monitors
    total = len(monitors) - 1
    if total < 1:
        raise RuntimeError("No screen was found to capture.")
    if index <= 0:
        index = 1
    if index > total:
        raise RuntimeError(
            f"Monitor {index} does not exist. This PC has {total} monitor(s)."
        )
    monitor = monitors[index]
    return {
        "left": int(monitor["left"]),
        "top": int(monitor["top"]),
        "width": int(monitor["width"]),
        "height": int(monitor["height"]),
    }


# ---------------------------------------------------------------------------
# Text-field detection (Windows UI Automation)
# ---------------------------------------------------------------------------

_UIA_LOCK = threading.Lock()
_UIA_MODULE: Any = None


def _load_uia() -> Any:
    global _UIA_MODULE
    if _UIA_MODULE is None:
        try:
            import uiautomation as uia

            _UIA_MODULE = uia
        except Exception:
            _UIA_MODULE = False
    return _UIA_MODULE or None


def _uia_is_editable(control: Any, uia: Any, max_depth: int = 5) -> bool:
    node = control
    for _ in range(max_depth):
        if node is None:
            return False
        try:
            kind = node.ControlTypeName
        except Exception:
            return False
        if kind in ("EditControl", "ComboBoxControl"):
            try:
                if not bool(node.IsEnabled):
                    return False
                pattern = node.GetPattern(uia.PatternId.ValuePattern)
                if pattern is not None and bool(pattern.IsReadOnly):
                    return False
                return True
            except Exception:
                return False
        if kind == "DocumentControl":
            try:
                class_name = str(node.ClassName or "")
            except Exception:
                class_name = ""
            if any(
                token in class_name
                for token in ("RichEdit", "Scintilla", "_WwG", "Edit")
            ):
                try:
                    return bool(node.IsEnabled)
                except Exception:
                    return False
            return False
        try:
            node = node.GetParentControl()
        except Exception:
            return False
    return False


def _editable_at_point(
    region: dict[str, int], x: float, y: float
) -> bool:
    if platform.system() != "Windows":
        return False
    uia = _load_uia()
    if uia is None:
        return False
    try:
        with _UIA_LOCK, uia.UIAutomationInitializerInThread():
            left = int(region["left"])
            top = int(region["top"])
            nx = max(0.0, min(1.0, float(x)))
            ny = max(0.0, min(1.0, float(y)))
            px = left + int(round(nx * max(1, int(region["width"]) - 1)))
            py = top + int(round(ny * max(1, int(region["height"]) - 1)))
            control = uia.ControlFromPoint(px, py)
            return _uia_is_editable(control, uia)
    except Exception:
        return False


def _editable_focus() -> bool:
    if platform.system() != "Windows":
        return False
    uia = _load_uia()
    if uia is None:
        return False
    try:
        with _UIA_LOCK, uia.UIAutomationInitializerInThread():
            control = uia.GetFocusedControl()
            return _uia_is_editable(control, uia)
    except Exception:
        return False


# ---------------------------------------------------------------------------
# Screen capture
# ---------------------------------------------------------------------------



class LowLatencyVp8Encoder(_BaseVp8Encoder):
    """Realtime VP8 encoder tuned for low delay and high frame rate."""

    MIN_BITRATE = 150_000
    MAX_BITRATE = 4_000_000
    DEFAULT_BITRATE = 1_500_000

    def __init__(self) -> None:
        super().__init__()
        self.target_bitrate = self.DEFAULT_BITRATE

    @property
    def target_bitrate(self) -> int:
        return getattr(self, "_Vp8Encoder__target_bitrate", self.DEFAULT_BITRATE)

    @target_bitrate.setter
    def target_bitrate(self, bitrate: int) -> None:
        self._Vp8Encoder__target_bitrate = max(
            self.MIN_BITRATE, min(int(bitrate), self.MAX_BITRATE)
        )

    def encode(
        self, frame: Any, force_keyframe: bool = False
    ) -> tuple[list[bytes], int]:
        if frame.format.name != "yuv420p":
            frame = frame.reformat(format="yuv420p")

        if self.codec and (
            frame.width != self.codec.width
            or frame.height != self.codec.height
            or abs(self.target_bitrate - self.codec.bit_rate) / self.codec.bit_rate
            > 0.1
        ):
            self.codec = None

        if force_keyframe:
            frame.pict_type = av.video.frame.PictureType.I

        if self.codec is None:
            codec = av.CodecContext.create("libvpx", "w")
            codec.width = frame.width
            codec.height = frame.height
            codec.bit_rate = self.target_bitrate
            codec.pix_fmt = "yuv420p"
            codec.gop_size = 3000
            codec.qmin = 2
            codec.qmax = 56
            codec.options = {
                "bufsize": str(self.target_bitrate),
                # Faster realtime preset: tuned for 60 FPS on a 4-core PC.
                "cpu-used": "6",
                "deadline": "realtime",
                "lag-in-frames": "0",
                "minrate": str(self.target_bitrate),
                "maxrate": str(self.target_bitrate),
                "noise-sensitivity": "4",
                "overshoot-pct": "15",
                "partitions": "0",
                "static-thresh": "1",
                "undershoot-pct": "100",
            }
            codec.thread_count = max(2, min(4, os.cpu_count() or 2))
            self.codec = codec

        data_to_send = b""
        for package in self.codec.encode(frame):
            data_to_send += bytes(package)

        payloads = self._packetize(data_to_send, self.picture_id)
        timestamp = convert_timebase(frame.pts, frame.time_base, VIDEO_TIME_BASE)
        self.picture_id = (self.picture_id + 1) % (1 << 15)
        return payloads, timestamp


# aiortc looks up Vp8Encoder by name when it creates a video sender.
_aiortc_codecs.Vp8Encoder = LowLatencyVp8Encoder


def sdp_accepts_audio(sdp: str) -> bool:
    """Return True when the browser offer has an audio section that can receive."""
    for section in sdp.split("m=")[1:]:
        lines = section.splitlines()
        header = lines[0].split() if lines else []
        if len(header) < 2 or header[0] != "audio" or header[1] == "0":
            continue
        direction = {
            line.strip() for line in lines[1:] if line.strip().startswith("a=")
        }
        if "a=sendonly" in direction or "a=inactive" in direction:
            continue
        return True
    return False


def _pcm16_from_float(data: Any, channels: int = 2) -> bytes:
    """Convert float audio samples in [-1, 1] to interleaved s16 PCM."""
    if _np is None:
        return b""
    array = _np.asarray(data, dtype=_np.float32)
    if array.ndim == 1:
        array = array.reshape(-1, 1)
    if array.shape[1] == 1 and channels > 1:
        array = _np.repeat(array, channels, axis=1)
    elif array.shape[1] > channels:
        array = array[:, :channels]
    pcm = (_np.clip(array, -1.0, 1.0) * 32767.0).astype(_np.int16)
    return pcm.tobytes()


class SystemAudioTrack(AudioStreamTrack):
    """Stream the PC speaker output as 48 kHz stereo audio.

    Windows WASAPI loopback records the default speaker in a background
    thread. The WebRTC sender pulls 20 ms s16 frames from a short queue.
    """

    SAMPLE_RATE = 48000
    CHANNELS = 2
    SAMPLES_PER_FRAME = 960  # 20 ms
    FRAME_BYTES = SAMPLES_PER_FRAME * CHANNELS * 2
    MAX_QUEUED_CHUNKS = 8

    def __init__(self, on_unavailable: Optional[Callable[[], None]] = None) -> None:
        super().__init__()
        self._on_unavailable = on_unavailable
        self._queue: "queue.Queue[bytes]" = queue.Queue(
            maxsize=self.MAX_QUEUED_CHUNKS
        )
        self._stop_event = threading.Event()
        self._capture_lock = threading.Lock()
        self._capture_started = False
        self._thread: Optional[threading.Thread] = None
        self._pending = bytearray()
        self._pts = 0
        self._next_time: Optional[float] = None

    def _ensure_capture(self) -> None:
        with self._capture_lock:
            if self._capture_started or self.readyState != "live":
                return
            self._capture_started = True
            self._thread = threading.Thread(
                target=self._capture_loop,
                name="relay-audio-capture",
                daemon=True,
            )
            self._thread.start()

    def _enqueue_pcm(self, chunk: bytes) -> None:
        try:
            self._queue.put_nowait(chunk)
            return
        except queue.Full:
            pass
        try:
            self._queue.get_nowait()
        except queue.Empty:
            pass
        try:
            self._queue.put_nowait(chunk)
        except queue.Full:
            pass

    def _capture_loop(self) -> None:
        if _soundcard is None or _np is None:
            return
        buffer = bytearray()
        try:
            speaker = _soundcard.default_speaker()
            if speaker is None:
                raise RuntimeError("no output device")
            microphone = _soundcard.get_microphone(
                id=str(speaker.name), include_loopback=True
            )
            with microphone.recorder(
                samplerate=self.SAMPLE_RATE,
                channels=self.CHANNELS,
                blocksize=self.SAMPLES_PER_FRAME,
            ) as recorder:
                while not self._stop_event.is_set() and self.readyState == "live":
                    data = recorder.record(numframes=self.SAMPLES_PER_FRAME)
                    if data is None:
                        continue
                    buffer.extend(_pcm16_from_float(data, self.CHANNELS))
                    while len(buffer) >= self.FRAME_BYTES:
                        chunk = bytes(buffer[: self.FRAME_BYTES])
                        del buffer[: self.FRAME_BYTES]
                        self._enqueue_pcm(chunk)
        except Exception as exc:
            if not self._stop_event.is_set():
                log(f"Sound capture unavailable ({exc.__class__.__name__}).")
                self._mark_unavailable()

    def _mark_unavailable(self) -> None:
        self.stop()
        callback = self._on_unavailable
        if callback is not None:
            try:
                callback()
            except Exception:
                pass

    def _next_chunk(self) -> bytes:
        if not self._pending:
            # Drop stale audio when the sender paused, so sound stays current.
            while self._queue.qsize() > 4:
                try:
                    self._queue.get_nowait()
                except queue.Empty:
                    break
        while len(self._pending) < self.FRAME_BYTES:
            try:
                self._pending.extend(self._queue.get_nowait())
            except queue.Empty:
                break
        if len(self._pending) >= self.FRAME_BYTES:
            chunk = bytes(self._pending[: self.FRAME_BYTES])
            del self._pending[: self.FRAME_BYTES]
            return chunk
        return bytes(self.FRAME_BYTES)

    async def recv(self) -> av.AudioFrame:
        if self.readyState != "live":
            raise MediaStreamError
        self._ensure_capture()
        now = time.monotonic()
        if self._next_time is None:
            self._next_time = now
        wait = self._next_time - now
        if wait > 0:
            await asyncio.sleep(wait)
        self._next_time += self.SAMPLES_PER_FRAME / self.SAMPLE_RATE
        if time.monotonic() - self._next_time > 0.2:
            self._next_time = time.monotonic()
        frame = av.AudioFrame(
            format="s16", layout="stereo", samples=self.SAMPLES_PER_FRAME
        )
        frame.planes[0].update(self._next_chunk())
        frame.sample_rate = self.SAMPLE_RATE
        frame.pts = self._pts
        frame.time_base = Fraction(1, self.SAMPLE_RATE)
        self._pts += self.SAMPLES_PER_FRAME
        return frame

    def stop(self) -> None:
        self._stop_event.set()
        super().stop()


class ScreenTrack(VideoStreamTrack):
    kind = "video"

    def __init__(
        self,
        monitor_index: int,
        fps: int,
        max_width: int,
        max_height: int,
    ) -> None:
        super().__init__()
        with mss.mss() as probe:
            self._region = pick_monitor(probe, monitor_index)
        self._monitor_index = monitor_index if monitor_index > 0 else 1
        self._fps = max(MIN_FPS, min(MAX_FPS, fps))
        self._target_size = fit_size(
            self._region["width"],
            self._region["height"],
            max_width,
            max_height,
        )
        self.frames_sent = 0
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="relay-capture"
        )
        self._capture_ready = False
        self._cam: Any = None
        self._cam_streaming = False
        self._sct: Any = None
        self._last_array: Any = None
        self._start_time: Optional[float] = None
        self._next_deadline = 0.0
        self._last_timestamp = 0
        self._pending: Any = None

    @property
    def region(self) -> dict[str, int]:
        return self._region

    @property
    def target_size(self) -> tuple[int, int]:
        return self._target_size

    @property
    def fps(self) -> int:
        return self._fps

    def apply_fps(self, fps: int) -> None:
        self._fps = max(MIN_FPS, min(MAX_FPS, int(fps)))

    def _init_capture(self) -> None:
        self._capture_ready = True
        if _dxcam is not None and sys.platform == "win32":
            cam = None
            try:
                cam = _dxcam.create(
                    output_idx=max(0, self._monitor_index - 1),
                    output_color="BGRA",
                    max_buffer_len=4,
                )
                # A background capture thread takes frames on a steady timer and
                # keeps only the newest one. Calling grab() directly can pause
                # for 15-55 ms when the desktop has not changed, which makes the
                # stream stutter even though encoding is fast enough for 60 fps.
                if cam is not None and hasattr(cam, "start"):
                    cam.start(target_fps=MAX_FPS, video_mode=True)
                    deadline = time.perf_counter() + 0.4
                    first = None
                    while time.perf_counter() < deadline:
                        first = cam.grab(copy=True, new_frame_only=False)
                        if first is not None:
                            break
                        time.sleep(0.005)
                    if first is not None:
                        self._cam = cam
                        self._cam_streaming = True
                        self._last_array = first
                        return
                elif cam is not None:
                    self._cam = cam
                    return
            except Exception:
                pass
            if cam is not None:
                try:
                    cam.release()
                except Exception:
                    pass
            self._cam = None
            self._cam_streaming = False
        try:
            self._sct = mss.mss()
        except Exception:
            self._sct = None

    def _capture_frame(self) -> av.VideoFrame:
        """Capture and convert on a worker thread so the event loop stays free."""
        if not self._capture_ready:
            self._init_capture()

        array = None
        if self._cam is not None:
            try:
                current = self._cam.grab(
                    copy=self._cam_streaming, new_frame_only=False
                )
                if current is not None:
                    self._last_array = current
                array = self._last_array
            except Exception:
                cam = self._cam
                self._cam = None
                self._cam_streaming = False
                try:
                    cam.release()
                except Exception:
                    pass
                array = None

        if array is None:
            if self._sct is None:
                try:
                    self._sct = mss.mss()
                except Exception:
                    self._sct = None
            if self._sct is not None:
                raw = self._sct.grab(self._region)
                if _np is not None:
                    array = _np.frombuffer(raw.bgra, dtype=_np.uint8).reshape(
                        raw.size[1], raw.size[0], 4
                    )
                else:
                    image = Image.frombytes(
                        "RGB", raw.size, raw.bgra, "raw", "BGRX"
                    )
                    if image.size != self._target_size:
                        image = image.resize(
                            self._target_size, Image.Resampling.BILINEAR
                        )
                    return av.VideoFrame.from_image(image)

        if array is None:
            raise MediaStreamError

        frame = av.VideoFrame.from_ndarray(array, format="bgra")
        if (frame.width, frame.height) != self._target_size:
            return frame.reformat(
                width=self._target_size[0],
                height=self._target_size[1],
                format="yuv420p",
            )
        return frame.reformat(format="yuv420p")

    async def next_timestamp(self) -> tuple[int, Any]:
        """Pace frames in real time and skip missed slots instead of bursting."""
        if self.readyState != "live":
            raise MediaStreamError
        # time.monotonic() on Windows only ticks every 15.6 ms. Use the
        # high-resolution performance counter and a thread sleep so 60 fps
        # frames land near their deadline instead of in 15/31 ms steps.
        now = time.perf_counter()
        if self._start_time is None:
            self._start_time = now
            self._next_deadline = now
        else:
            self._next_deadline += 1.0 / max(1, self._fps)
            if self._next_deadline < now:
                self._next_deadline = now
        wait = self._next_deadline - now
        if wait > 0:
            await asyncio.to_thread(time.sleep, wait)
        stamp = time.perf_counter()
        timestamp = int((stamp - self._start_time) * VIDEO_CLOCK_RATE)
        if timestamp <= self._last_timestamp:
            timestamp = self._last_timestamp + 1
        self._last_timestamp = timestamp
        return timestamp, VIDEO_TIME_BASE

    async def recv(self) -> av.VideoFrame:
        if self.readyState != "live":
            raise MediaStreamError

        loop = asyncio.get_running_loop()
        if self._pending is None:
            self._pending = asyncio.wrap_future(
                self._executor.submit(self._capture_frame), loop=loop
            )
        pending = self._pending
        try:
            pts, time_base = await self.next_timestamp()
            frame = await pending
        except Exception:
            self._pending = None
            raise
        self._pending = None

        # Start the next capture before returning. It then runs in parallel
        # with the VP8 encoder for this frame, which keeps the frame rate high.
        if self.readyState == "live":
            try:
                self._pending = asyncio.wrap_future(
                    self._executor.submit(self._capture_frame), loop=loop
                )
            except RuntimeError:
                self._pending = None

        frame.pts = pts
        frame.time_base = time_base
        self.frames_sent += 1
        return frame

    def _release_capture(self) -> None:
        cam, sct = self._cam, self._sct
        self._cam = None
        self._cam_streaming = False
        self._sct = None
        if cam is not None:
            try:
                cam.release()
            except Exception:
                pass
        if sct is not None:
            try:
                sct.close()
            except Exception:
                pass

    def stop(self) -> None:
        try:
            future = self._executor.submit(self._release_capture)
            future.result(timeout=1.0)
        except Exception:
            pass
        self._executor.shutdown(wait=False)
        super().stop()


# ---------------------------------------------------------------------------
# Mouse and keyboard injection
# ---------------------------------------------------------------------------


BUTTONS = {
    0: Button.left,
    1: Button.middle,
    2: Button.right,
}

_WIN_MOVE = 0x0001
_WIN_LEFTDOWN = 0x0002
_WIN_LEFTUP = 0x0004
_WIN_RIGHTDOWN = 0x0008
_WIN_RIGHTUP = 0x0010
_WIN_MIDDLEDOWN = 0x0020
_WIN_MIDDLEUP = 0x0040
_WIN_WHEEL = 0x0800
_WIN_HWHEEL = 0x1000
_WIN_VIRTUALDESK = 0x4000
_WIN_ABSOLUTE = 0x8000
_WIN_BUTTON_FLAGS = {
    Button.left: (_WIN_LEFTDOWN, _WIN_LEFTUP),
    Button.right: (_WIN_RIGHTDOWN, _WIN_RIGHTUP),
    Button.middle: (_WIN_MIDDLEDOWN, _WIN_MIDDLEUP),
}
_WHEEL_DELTA = 120
_IS_WINDOWS = platform.system() == "Windows"
_WindowsMouseInput: Any = None
_SEND_INPUT: Any = None
_USER32: Any = None
_WIN_INPUT_SIZE = 0


def _normalize_absolute(
    px: int, py: int, bounds: tuple[int, int, int, int]
) -> tuple[int, int]:
    left, top, width, height = bounds
    width = max(1, int(width))
    height = max(1, int(height))
    nx = int(round((float(px) - left) * 65535.0 / max(1, width - 1)))
    ny = int(round((float(py) - top) * 65535.0 / max(1, height - 1)))
    return max(0, min(65535, nx)), max(0, min(65535, ny))


if _IS_WINDOWS:

    class _WinMouseInput(ctypes.Structure):
        _fields_ = [
            ("dx", ctypes.c_int32),
            ("dy", ctypes.c_int32),
            ("mouseData", ctypes.c_uint32),
            ("dwFlags", ctypes.c_uint32),
            ("time", ctypes.c_uint32),
            ("dwExtraInfo", ctypes.c_void_p),
        ]

    class _WinInputUnion(ctypes.Union):
        _fields_ = [("mi", _WinMouseInput)]

    class _WinInput(ctypes.Structure):
        _fields_ = [("type", ctypes.c_uint32), ("u", _WinInputUnion)]

    class _WinPoint(ctypes.Structure):
        _fields_ = [("x", ctypes.c_int32), ("y", ctypes.c_int32)]

    class _WinRect(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_int32),
            ("top", ctypes.c_int32),
            ("right", ctypes.c_int32),
            ("bottom", ctypes.c_int32),
        ]

    class _WinCursorInfo(ctypes.Structure):
        _fields_ = [
            ("cbSize", ctypes.c_uint32),
            ("flags", ctypes.c_uint32),
            ("hCursor", ctypes.c_void_p),
            ("ptScreenPos", _WinPoint),
        ]

    _USER32 = ctypes.windll.user32
    _USER32.GetSystemMetrics.argtypes = (ctypes.c_int,)
    _USER32.GetSystemMetrics.restype = ctypes.c_int
    _USER32.GetClipCursor.argtypes = (ctypes.POINTER(_WinRect),)
    _USER32.GetClipCursor.restype = ctypes.c_int
    _USER32.GetCursorInfo.argtypes = (ctypes.POINTER(_WinCursorInfo),)
    _USER32.GetCursorInfo.restype = ctypes.c_int
    _SEND_INPUT = _USER32.SendInput
    _SEND_INPUT.argtypes = (
        ctypes.c_uint32,
        ctypes.POINTER(_WinInput),
        ctypes.c_int,
    )
    _SEND_INPUT.restype = ctypes.c_uint32
    _WIN_INPUT_SIZE = ctypes.sizeof(_WinInput)

    class _WindowsMouseInput:
        """Injects mouse input into the Windows input stream.

        SendInput events reach games that ignore SetCursorPos (for example
        Roblox). Relative moves use raw mouse motion and do not clamp to the
        screen edge.
        """

        def send(self, flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> bool:
            event = _WinInput()
            event.type = 0  # INPUT_MOUSE
            event.u.mi.dx = int(dx)
            event.u.mi.dy = int(dy)
            event.u.mi.mouseData = int(data) & 0xFFFFFFFF
            event.u.mi.dwFlags = int(flags) & 0xFFFFFFFF
            event.u.mi.time = 0
            event.u.mi.dwExtraInfo = None
            try:
                sent = _SEND_INPUT(1, ctypes.byref(event), _WIN_INPUT_SIZE)
            except Exception:
                return False
            return int(sent) == 1

        def bounds(self) -> tuple[int, int, int, int]:
            width = int(_USER32.GetSystemMetrics(78))
            height = int(_USER32.GetSystemMetrics(79))
            if width <= 0 or height <= 0:
                return (
                    0,
                    0,
                    max(1, int(_USER32.GetSystemMetrics(0))),
                    max(1, int(_USER32.GetSystemMetrics(1))),
                )
            return (
                int(_USER32.GetSystemMetrics(76)),
                int(_USER32.GetSystemMetrics(77)),
                width,
                height,
            )

        def captured(self) -> bool:
            info = _WinCursorInfo()
            info.cbSize = ctypes.sizeof(_WinCursorInfo)
            if _USER32.GetCursorInfo(ctypes.byref(info)):
                if (int(info.flags) & 0x0001) == 0:
                    return True
            rect = _WinRect()
            if _USER32.GetClipCursor(ctypes.byref(rect)):
                screen_w = max(1, int(_USER32.GetSystemMetrics(0)))
                screen_h = max(1, int(_USER32.GetSystemMetrics(1)))
                clip_w = int(rect.right) - int(rect.left)
                clip_h = int(rect.bottom) - int(rect.top)
                if clip_w > 0 and clip_h > 0:
                    if clip_w * 2 < screen_w or clip_h * 2 < screen_h:
                        return True
            return False


class InputController:
    def __init__(
        self,
        region: dict[str, int],
        mouse: Any = None,
        keyboard: Any = None,
        enable_virtual_gamepad: bool = True,
        native_mouse: Any = None,
    ) -> None:
        self._mouse = mouse if mouse is not None else MouseController()
        self._keyboard = keyboard if keyboard is not None else KeyboardController()
        if native_mouse is None and mouse is None and _IS_WINDOWS:
            native_mouse = _WindowsMouseInput()
        self._native_mouse = native_mouse
        self._move_lock = threading.Lock()
        self._last_absolute: Optional[tuple[int, int, float]] = None
        self._relative_remainder = (0.0, 0.0)
        self._region = region
        self._keys: set[int] = set()
        self._buttons: set[int] = set()
        self._gp_buttons: set[int] = set()
        self._gp_keys: set[int] = set()
        self._gp_stick_keys: set[int] = set()
        self._gp_mouse_buttons: set[int] = set()
        self._gp_left = (0.0, 0.0)
        self._gp_right = (0.0, 0.0)
        self._gp_virtual: Any = None
        self._gp_look_thread: Optional[threading.Thread] = None
        self._gp_look_stop = threading.Event()
        self._gp_lock = threading.Lock()
        if enable_virtual_gamepad:
            self._setup_virtual_gamepad()

    def _setup_virtual_gamepad(self) -> None:
        if _vgamepad is None:
            log("Virtual Xbox controller library not installed; using keyboard/mouse fallback.")
            return
        try:
            self._gp_virtual = _vgamepad.VX360Gamepad()
            log("Virtual Xbox controller ready.")
        except Exception as exc:
            log(
                "Virtual Xbox controller unavailable "
                f"({exc.__class__.__name__}); using keyboard/mouse fallback."
            )
            self._gp_virtual = None

    def _absolute_point(self, x: float, y: float) -> tuple[int, int]:
        left = self._region["left"]
        top = self._region["top"]
        width = max(1, self._region["width"] - 1)
        height = max(1, self._region["height"] - 1)
        nx = max(0.0, min(1.0, float(x)))
        ny = max(0.0, min(1.0, float(y)))
        return left + int(round(nx * width)), top + int(round(ny * height))

    def _native_captured(self) -> bool:
        native = self._native_mouse
        if native is None:
            return False
        try:
            return bool(native.captured())
        except Exception:
            return False

    def _send_native_relative_pixels(self, dx: float, dy: float) -> None:
        native = self._native_mouse
        if native is None:
            return
        ax = self._relative_remainder[0] + float(dx)
        ay = self._relative_remainder[1] + float(dy)
        step_x = int(ax)
        step_y = int(ay)
        self._relative_remainder = (ax - step_x, ay - step_y)
        if step_x != 0 or step_y != 0:
            native.send(_WIN_MOVE, step_x, step_y, 0)

    def _move_native_absolute_pixels(self, px: int, py: int) -> None:
        native = self._native_mouse
        if native is None:
            return
        now = time.monotonic()
        if self._native_captured():
            # A game has locked and hidden the cursor. Absolute positions do
            # not turn the camera there, so turn the movement into raw
            # relative motion.
            previous = self._last_absolute
            if previous is not None:
                last_x, last_y, last_at = previous
                dx = px - last_x
                dy = py - last_y
                elapsed = now - last_at
                region_w = max(1, int(self._region["width"]))
                region_h = max(1, int(self._region["height"]))
                if (
                    0.0 <= elapsed <= 0.3
                    and (dx != 0 or dy != 0)
                    and abs(dx) <= region_w * 0.5
                    and abs(dy) <= region_h * 0.5
                ):
                    self._send_native_relative_pixels(dx, dy)
            self._last_absolute = (px, py, now)
            return
        self._last_absolute = (px, py, now)
        bounds_fn = getattr(native, "bounds", None)
        if callable(bounds_fn):
            bounds = bounds_fn()
        else:
            bounds = (0, 0, int(self._region["width"]), int(self._region["height"]))
        nx, ny = _normalize_absolute(px, py, bounds)
        native.send(_WIN_MOVE | _WIN_ABSOLUTE | _WIN_VIRTUALDESK, nx, ny, 0)

    def _mouse_button_event(self, target: Any, pressed: bool) -> None:
        native = self._native_mouse
        if native is not None:
            flags = _WIN_BUTTON_FLAGS.get(target)
            if flags is not None:
                native.send(flags[0] if pressed else flags[1], 0, 0, 0)
                return
        if pressed:
            self._mouse.press(target)
        else:
            self._mouse.release(target)

    def move_absolute(self, x: float, y: float) -> None:
        px, py = self._absolute_point(x, y)
        if self._native_mouse is None:
            self._mouse.position = (px, py)
            return
        with self._move_lock:
            self._move_native_absolute_pixels(px, py)

    def move_relative(self, dx: float, dy: float) -> None:
        if self._native_mouse is not None:
            px = float(dx) * self._region["width"]
            py = float(dy) * self._region["height"]
            with self._move_lock:
                self._last_absolute = None
                self._send_native_relative_pixels(px, py)
            return
        current_x, current_y = self._mouse.position
        left = self._region["left"]
        top = self._region["top"]
        right = left + self._region["width"] - 1
        bottom = top + self._region["height"] - 1
        next_x = int(round(current_x + float(dx) * self._region["width"]))
        next_y = int(round(current_y + float(dy) * self._region["height"]))
        self._mouse.position = (
            max(left, min(right, next_x)),
            max(top, min(bottom, next_y)),
        )

    def button(
        self,
        button: int,
        pressed: bool,
        x: Optional[float] = None,
        y: Optional[float] = None,
    ) -> None:
        target = BUTTONS.get(button)
        if target is None:
            return
        if pressed:
            if x is not None and y is not None:
                self.move_absolute(x, y)
            self._mouse_button_event(target, True)
            self._buttons.add(button)
        else:
            try:
                self._mouse_button_event(target, False)
            finally:
                self._buttons.discard(button)

    def scroll(self, dx: int, dy: int) -> None:
        if self._native_mouse is not None:
            dx_steps = int(dx)
            dy_steps = int(dy)
            with self._move_lock:
                if dy_steps:
                    self._native_mouse.send(
                        _WIN_WHEEL, 0, 0, dy_steps * _WHEEL_DELTA
                    )
                if dx_steps:
                    self._native_mouse.send(
                        _WIN_HWHEEL, 0, 0, dx_steps * _WHEEL_DELTA
                    )
            return
        self._mouse.scroll(int(dx), int(dy))

    def type_text(self, text: str) -> None:
        if text:
            self._keyboard.type(text)

    def key(self, vk: int, pressed: bool) -> None:
        if vk <= 0 or vk > 255:
            return
        code = make_key_code(vk)
        if pressed:
            if vk in self._keys:
                return
            self._keyboard.press(code)
            self._keys.add(vk)
        else:
            if vk in self._keys:
                self._keyboard.release(code)
                self._keys.discard(vk)
            else:
                try:
                    self._keyboard.release(code)
                except Exception:
                    pass

    def release_all(self) -> None:
        self.gamepad_release()
        for button in list(self._buttons):
            target = BUTTONS.get(button)
            if target is None:
                continue
            try:
                self._mouse_button_event(target, False)
            except Exception:
                pass
        self._buttons.clear()

        for vk in list(self._keys):
            try:
                self._keyboard.release(make_key_code(vk))
            except Exception:
                pass
        self._keys.clear()

    # -- on-screen Xbox controller -----------------------------------------

    def _virtual_button(self, index: int, pressed: bool) -> None:
        gamepad = self._gp_virtual
        if gamepad is None or _vgamepad is None:
            return
        if index == 6:
            gamepad.left_trigger(255 if pressed else 0)
            gamepad.update()
            return
        if index == 7:
            gamepad.right_trigger(255 if pressed else 0)
            gamepad.update()
            return
        buttons = _vgamepad.XUSB_BUTTON
        mapping = {
            0: buttons.XUSB_GAMEPAD_A,
            1: buttons.XUSB_GAMEPAD_B,
            2: buttons.XUSB_GAMEPAD_X,
            3: buttons.XUSB_GAMEPAD_Y,
            4: buttons.XUSB_GAMEPAD_LEFT_SHOULDER,
            5: buttons.XUSB_GAMEPAD_RIGHT_SHOULDER,
            8: buttons.XUSB_GAMEPAD_BACK,
            9: buttons.XUSB_GAMEPAD_START,
            12: buttons.XUSB_GAMEPAD_DPAD_UP,
            13: buttons.XUSB_GAMEPAD_DPAD_DOWN,
            14: buttons.XUSB_GAMEPAD_DPAD_LEFT,
            15: buttons.XUSB_GAMEPAD_DPAD_RIGHT,
        }
        button = mapping.get(index)
        if button is None:
            return
        if pressed:
            gamepad.press_button(button=button)
        else:
            gamepad.release_button(button=button)
        gamepad.update()

    def _fallback_key(self, vk: int, pressed: bool) -> None:
        code = make_key_code(vk)
        if pressed:
            if vk in self._gp_keys or vk in self._keys:
                return
            self._keyboard.press(code)
            self._gp_keys.add(vk)
            return
        if vk not in self._gp_keys:
            return
        self._gp_keys.discard(vk)
        if vk in self._keys:
            return
        try:
            self._keyboard.release(code)
        except Exception:
            pass

    def _fallback_mouse_button(self, index: int, pressed: bool) -> None:
        button = FALLBACK_GAMEPAD_MOUSE.get(index)
        if button is None:
            return
        target = BUTTONS.get(button)
        if target is None:
            return
        if pressed:
            if index in self._gp_mouse_buttons:
                return
            self._gp_mouse_buttons.add(index)
            if button in self._buttons:
                return
            self._mouse_button_event(target, True)
            return
        if index not in self._gp_mouse_buttons:
            return
        self._gp_mouse_buttons.discard(index)
        if button in self._buttons:
            return
        try:
            self._mouse_button_event(target, False)
        except Exception:
            pass

    def _fallback_button(self, index: int, pressed: bool) -> None:
        if index in FALLBACK_GAMEPAD_MOUSE:
            self._fallback_mouse_button(index, pressed)
            return
        vk = FALLBACK_GAMEPAD_KEYS.get(index)
        if vk is None:
            return
        if pressed:
            if index in self._gp_buttons:
                return
            self._gp_buttons.add(index)
            self._fallback_key(vk, True)
            return
        if index not in self._gp_buttons:
            return
        self._gp_buttons.discard(index)
        self._fallback_key(vk, False)

    def _fallback_left_stick(self, x: float, y: float) -> None:
        deadzone = 0.32
        desired: set[int] = set()
        if y < -deadzone:
            desired.add(87)  # W
        if y > deadzone:
            desired.add(83)  # S
        if x < -deadzone:
            desired.add(65)  # A
        if x > deadzone:
            desired.add(68)  # D
        for vk in list(self._gp_stick_keys - desired):
            self._gp_stick_keys.discard(vk)
            self._fallback_key(vk, False)
        for vk in list(desired - self._gp_stick_keys):
            self._gp_stick_keys.add(vk)
            self._fallback_key(vk, True)

    def _look_step(self, dt: float) -> None:
        x, y = self._gp_right

        def axis(value: float) -> float:
            deadzone = 0.18
            if abs(value) <= deadzone:
                return 0.0
            return math.copysign(
                (abs(value) - deadzone) / (1.0 - deadzone), value
            )

        dx = axis(x) * 1.05 * dt
        dy = axis(y) * 1.05 * dt
        if dx != 0.0 or dy != 0.0:
            self.move_relative(dx, dy)

    def _look_loop(self, stop: threading.Event) -> None:
        last = time.perf_counter()
        while not stop.is_set():
            now = time.perf_counter()
            dt = max(0.001, min(0.05, now - last))
            last = now
            self._look_step(dt)
            stop.wait(1 / 60)

    def _ensure_look_thread(self) -> None:
        with self._gp_lock:
            if self._gp_look_thread is not None and self._gp_look_thread.is_alive():
                return
            self._gp_look_stop = threading.Event()
            thread = threading.Thread(
                target=self._look_loop,
                args=(self._gp_look_stop,),
                daemon=True,
            )
            self._gp_look_thread = thread
            thread.start()

    def apply_gamepad(self, message: dict[str, Any]) -> None:
        kind = message.get("k")
        if kind == "b":
            index = message.get("i")
            if not isinstance(index, (int, float)):
                return
            pressed = bool(message.get("v"))
            if self._gp_virtual is not None:
                self._virtual_button(int(index), pressed)
            else:
                self._fallback_button(int(index), pressed)
            return
        if kind == "a":
            index = message.get("i")
            x = max(-1.0, min(1.0, float(message.get("x", 0) or 0)))
            y = max(-1.0, min(1.0, float(message.get("y", 0) or 0)))
            if index == 0:
                self._gp_left = (x, y)
                if self._gp_virtual is not None:
                    self._gp_virtual.left_joystick(
                        x_value=int(round(x * 32767)),
                        y_value=int(round(-y * 32767)),
                    )
                    self._gp_virtual.update()
                else:
                    self._fallback_left_stick(x, y)
            elif index == 2:
                self._gp_right = (x, y)
                if self._gp_virtual is not None:
                    self._gp_virtual.right_joystick(
                        x_value=int(round(x * 32767)),
                        y_value=int(round(-y * 32767)),
                    )
                    self._gp_virtual.update()
                elif abs(x) > 0.18 or abs(y) > 0.18:
                    self._ensure_look_thread()
            return
        if kind == "release":
            self.gamepad_release()

    def gamepad_release(self) -> None:
        self._gp_look_stop.set()
        with self._gp_lock:
            self._gp_look_thread = None
        self._gp_left = (0.0, 0.0)
        self._gp_right = (0.0, 0.0)
        for vk in list(self._gp_stick_keys):
            self._gp_stick_keys.discard(vk)
            self._fallback_key(vk, False)
        for index in list(self._gp_buttons):
            self._fallback_button(index, False)
        for vk in list(self._gp_keys):
            self._fallback_key(vk, False)
        for index in list(self._gp_mouse_buttons):
            self._fallback_mouse_button(index, False)
        if self._gp_virtual is not None:
            try:
                reset = getattr(self._gp_virtual, "reset", None)
                if callable(reset):
                    reset()
                else:
                    self._gp_virtual.left_joystick(x_value=0, y_value=0)
                    self._gp_virtual.right_joystick(x_value=0, y_value=0)
                    self._gp_virtual.left_trigger(0)
                    self._gp_virtual.right_trigger(0)
                self._gp_virtual.update()
            except Exception:
                pass

    def apply_mouse(self, message: dict[str, Any]) -> None:
        kind = message.get("k")
        if kind == "mm":
            self.move_absolute(float(message.get("x", 0)), float(message.get("y", 0)))
        elif kind == "mr":
            self.move_relative(float(message.get("dx", 0)), float(message.get("dy", 0)))
        elif kind == "md":
            x = message.get("x")
            y = message.get("y")
            self.button(
                int(message.get("b", 0)),
                True,
                None if x is None else float(x),
                None if y is None else float(y),
            )
        elif kind == "mu":
            self.button(int(message.get("b", 0)), False)
        elif kind == "mw":
            self.scroll(int(message.get("dx", 0)), int(message.get("dy", 0)))


# ---------------------------------------------------------------------------
# Relay agent
# ---------------------------------------------------------------------------


def _encode_relay_frame(frame: av.VideoFrame) -> tuple[str, int, int]:
    """Encode one relay-stream frame as a base64 JPEG data payload."""
    image = frame.to_image()
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=55)
    if buffer.tell() > 450_000:
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=35)
    payload = base64.b64encode(buffer.getvalue()).decode("ascii")
    return payload, image.width, image.height


class RelayAgent:
    def __init__(self, args: argparse.Namespace, key: str, device_id: str) -> None:
        self.server_url = args.server.rstrip("/")
        self.transport = str(getattr(args, "transport", "both") or "both").strip().lower()
        if self.transport not in ("ws", "ntfy", "both"):
            self.transport = "both"
        self.use_ws = self.transport in ("ws", "both")
        self.use_ntfy = self.transport in ("ntfy", "both")
        self.ntfy_mode = self.transport == "ntfy"
        self.ntfy_base = (
            str(
                getattr(args, "ntfy_server", "")
                or os.environ.get("RELAY_NTFY_SERVER")
                or "https://ntfy.envs.net"
            )
            .strip()
            .rstrip("/")
        )
        self.ntfy_topic = ntfy_topic_for_key(key) if self.use_ntfy else ""
        self.ntfy_device_topic = ""
        self.key = key
        self.device_id = device_id
        self.monitor_index = args.monitor
        self.start_fps = max(MIN_FPS, min(MAX_FPS, args.fps))
        self.max_width = max(0, args.width)
        self.max_height = max(0, args.height)

        with mss.mss() as probe:
            self.monitor = pick_monitor(probe, self.monitor_index)
        self.stream_size = fit_size(
            self.monitor["width"],
            self.monitor["height"],
            self.max_width,
            self.max_height,
        )

        hostname = socket.gethostname()
        self.name = (args.name or hostname or "Home PC").strip()[:48]
        self.gpu = gpu_label()
        self.device = {
            "id": self.device_id,
            "name": self.name,
            "os": os_label(),
            "hostname": hostname,
            "version": VERSION,
            "cpu": cpu_label(),
            "gpu": self.gpu,
            "cores": os.cpu_count() or 1,
            "memoryGb": memory_gb(),
            "screen": {
                "width": self.monitor["width"],
                "height": self.monitor["height"],
            },
            "stream": {
                "width": self.stream_size[0],
                "height": self.stream_size[1],
                "fps": self.start_fps,
            },
        }

        self.ws: Any = None
        self.ntfy_ws: Any = None
        self.ntfy_device_ws: Any = None
        self._ntfy_device_task: Optional[asyncio.Task[Any]] = None
        self._ntfy_member_ws: dict[str, Any] = {}
        self._ntfy_member_tasks: dict[str, asyncio.Task[Any]] = {}
        self.active_transport: Optional[str] = None
        self._client_transports: dict[str, str] = {}
        self._client_topics: dict[str, str] = {}
        self._last_client_seen = 0.0
        self._ntfy_publish_lock: Optional[asyncio.Lock] = None
        self.ice_servers: list[dict[str, Any]] = []
        if self.use_ntfy:
            self.ice_servers = [
                {
                    "urls": [
                        "stun:stun.l.google.com:19302",
                        "stun:stun.cloudflare.com:3478",
                    ]
                }
            ]
            turn_urls = [
                value.strip()
                for value in (os.environ.get("RELAY_TURN_URL") or "").split(",")
                if value.strip()
            ]
            if turn_urls:
                self.ice_servers.append(
                    {
                        "urls": turn_urls,
                        "username": os.environ.get("RELAY_TURN_USERNAME", ""),
                        "credential": os.environ.get("RELAY_TURN_CREDENTIAL", ""),
                    }
                )
        self.pc: Optional[RTCPeerConnection] = None
        self.channel: Any = None
        self.video_track: Optional[ScreenTrack] = None
        self.audio_track: Optional[SystemAudioTrack] = None
        self._audio_failed = False
        self.input: Optional[InputController] = None
        self.active_client: Optional[str] = None
        self.ws_mode = False
        self._ws_task: Optional[asyncio.Task[Any]] = None
        self._ws_ack = asyncio.Event()
        self._busy = False
        self._closing_peer = False
        self._tasks: set[asyncio.Task[Any]] = set()
        self._last_input_warning = 0.0
        self._last_input_log = 0.0
        self._uia_warmed = False
        self._failed_connects = 0
        self.pairing_code: Optional[str] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._console_thread: Optional[threading.Thread] = None

    # -- networking ---------------------------------------------------------

    def ws_url(self) -> str:
        raw = self.server_url if "://" in self.server_url else f"http://{self.server_url}"
        parsed = urlparse(raw)
        scheme = "wss" if parsed.scheme in ("https", "wss") else "ws"
        host = parsed.netloc or parsed.path
        base_path = parsed.path.rstrip("/") if parsed.netloc else ""
        return (
            f"{scheme}://{host}{base_path}/ws"
            f"?role=agent&key={quote(self.key, safe='')}"
        )

    def ntfy_ws_url_for(self, topic: str) -> str:
        base = self.ntfy_base
        if base.startswith("https://"):
            base = "wss://" + base[len("https://") :]
        elif base.startswith("http://"):
            base = "ws://" + base[len("http://") :]
        return f"{base}/{quote(topic, safe='')}/ws"

    def ntfy_ws_url(self) -> str:
        return self.ntfy_ws_url_for(self.ntfy_topic)

    def _publish_ntfy(self, encoded: str) -> None:
        request = urllib.request.Request(
            f"{self.ntfy_base}/{quote(self.ntfy_topic, safe='')}",
            data=encoded.encode("utf-8"),
            headers={"Content-Type": "text/plain; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=12) as response:
            response.read(1024)

    def _publish_ntfy_topic(self, encoded: str, topic: Optional[str] = None) -> None:
        active = (topic or getattr(self, "ntfy_topic", "")).strip()
        if not active or active == getattr(self, "ntfy_topic", ""):
            self._publish_ntfy(encoded)
            return
        request = urllib.request.Request(
            f"{self.ntfy_base}/{quote(active, safe='')}",
            data=encoded.encode("utf-8"),
            headers={"Content-Type": "text/plain; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=12) as response:
            response.read(1024)

    def _ws_enabled(self) -> bool:
        return bool(getattr(self, "use_ws", not getattr(self, "ntfy_mode", False)))

    def _ntfy_enabled(self) -> bool:
        return bool(getattr(self, "use_ntfy", getattr(self, "ntfy_mode", False)))

    def _remember_client_transport(self, client_id: str, transport: str) -> None:
        transports = getattr(self, "_client_transports", None)
        if not isinstance(transports, dict):
            transports = {}
            self._client_transports = transports
        transports[client_id] = transport

    def _transport_for_client(self, target: Any) -> str:
        transports = getattr(self, "_client_transports", None)
        if isinstance(target, str) and isinstance(transports, dict):
            if target in transports:
                return transports[target]
        if (
            isinstance(target, str)
            and getattr(self, "active_client", None) == target
            and getattr(self, "active_transport", None)
        ):
            return str(self.active_transport)
        return "ws" if self._ws_enabled() else "ntfy"

    def _ntfy_topic_for_client(self, target: Any) -> str:
        topics = getattr(self, "_client_topics", None)
        if isinstance(target, str) and isinstance(topics, dict):
            topic = topics.get(target)
            if isinstance(topic, str) and topic:
                return topic
        return str(getattr(self, "ntfy_topic", "") or "")

    async def _send_ws_socket(self, payload: dict[str, Any]) -> None:
        if not self._ws_enabled():
            return
        ws = getattr(self, "ws", None)
        if ws is None:
            return
        try:
            await ws.send(json.dumps(payload))
        except Exception:
            pass

    async def _send_ntfy_payload(
        self, payload: dict[str, Any], only_topic: Optional[str] = None
    ) -> None:
        if not self._ntfy_enabled():
            return
        kind = payload.get("type")
        envelope: Optional[dict[str, Any]] = None
        if kind == "signal":
            envelope = {
                "v": 1,
                "k": "signal",
                "from": self.device_id,
                "to": payload.get("target"),
                "data": payload.get("data"),
            }
        elif kind in ("register", "presence"):
            envelope = {
                "v": 1,
                "k": "register",
                "from": self.device_id,
                "data": {
                    "device": payload.get("device") or self.device,
                    "busy": (
                        bool(payload.get("busy"))
                        if kind == "presence"
                        else bool(self._busy)
                    ),
                    "iceServers": self.ice_servers,
                },
            }
        if envelope is None:
            return
        encoded = encode_ntfy_envelope(envelope)
        if len(encoded.encode("utf-8")) > 3900:
            log("Signal message is too large for the relay.")
            return
        topics: list[str] = []
        if envelope.get("k") == "signal":
            topics.append(self._ntfy_topic_for_client(envelope.get("to")))
        elif only_topic:
            topics.append(only_topic)
        else:
            primary_topic = str(getattr(self, "ntfy_topic", "") or "")
            topics.append(primary_topic)
            device_topic = str(getattr(self, "ntfy_device_topic", "") or "")
            if (
                device_topic
                and device_topic != primary_topic
                and getattr(self, "ntfy_device_ws", None) is not None
            ):
                topics.append(device_topic)
            member_sockets = getattr(self, "_ntfy_member_ws", None)
            if isinstance(member_sockets, dict):
                for member_topic, member_ws in list(member_sockets.items()):
                    if (
                        member_ws is not None
                        and member_topic
                        and member_topic not in topics
                    ):
                        topics.append(member_topic)
        lock = getattr(self, "_ntfy_publish_lock", None)
        if lock is None:
            lock = asyncio.Lock()
            self._ntfy_publish_lock = lock
        for topic in topics:
            for attempt in range(4):
                try:
                    async with lock:
                        await asyncio.to_thread(
                            self._publish_ntfy_topic, encoded, topic
                        )
                    break
                except Exception as exc:
                    code = getattr(exc, "code", None)
                    retryable = code is None or code == 429 or (
                        isinstance(code, int) and code >= 500
                    )
                    if retryable and attempt < 3:
                        # ntfy allows 60 requests per 5 minutes and refills
                        # one every five seconds. Wait long enough for a token
                        # before dropping an offer or answer.
                        delay = 2.0 * (attempt + 1)
                        if code == 429:
                            retry_after = 0.0
                            headers = getattr(exc, "headers", None)
                            if headers is not None:
                                try:
                                    retry_after = float(
                                        headers.get("Retry-After") or 0
                                    )
                                except (TypeError, ValueError):
                                    retry_after = 0.0
                            delay = min(12.0, max(5.5, retry_after))
                        await asyncio.sleep(delay)
                        continue
                    now = time.monotonic()
                    if now - getattr(self, "_last_publish_warning", 0.0) > 5.0:
                        self._last_publish_warning = now
                        suffix = f" ({code})" if code else ""
                        log(
                            f"Relay publish warning: {exc.__class__.__name__}{suffix}"
                        )
                    break

    async def send_ws(self, payload: dict[str, Any]) -> None:
        """Send to the right signaling leg for each message or client."""
        kind = payload.get("type")
        if kind == "signal":
            if self._transport_for_client(payload.get("target")) == "ntfy":
                await self._send_ntfy_payload(payload)
            else:
                await self._send_ws_socket(payload)
            return
        if kind in ("register", "presence"):
            if self._ws_enabled():
                await self._send_ws_socket(payload)
            if self._ntfy_enabled():
                await self._send_ntfy_payload(payload)
            return
        if kind in ("pairingCodeRequest", "stopSession"):
            await self._send_ws_socket(payload)
            return
        if self._ws_enabled():
            await self._send_ws_socket(payload)
        elif self._ntfy_enabled():
            await self._send_ntfy_payload(payload)

    async def set_presence(self, busy: bool) -> None:
        if self._busy == busy:
            return
        self._busy = busy
        if self._ws_enabled() and getattr(self, "ws", None) is not None:
            await self._send_ws_socket({"type": "presence", "busy": busy})
        if self._ntfy_enabled() and (
            getattr(self, "ntfy_ws", None) is not None
            or getattr(self, "ntfy_device_ws", None) is not None
        ):
            await self._send_ntfy_payload({"type": "presence", "busy": busy})

    # -- host pairing and console controls ---------------------------------

    def show_pairing_code(self, code: str) -> None:
        value = code.strip()
        if not value:
            return
        self.pairing_code = value
        self._update_ntfy_device_topic(value)
        log("")
        log("+----------------------------------------------+")
        log(f"|  {self.name[:18]:<18} pairing code: {value:<8} |")
        log("+----------------------------------------------+")
        log("  Enter this code on the Relay website to pair this PC.")
        log("  Type N + Enter for a new code (ends access for old pairings).")
        log("  Type S + Enter to stop the active browser session.")
        log("")

    def _update_ntfy_device_topic(self, pairing_code: str) -> None:
        if not self._ntfy_enabled():
            return
        new_topic = (
            ntfy_topic_for_pairing_code(pairing_code) if pairing_code.strip() else ""
        )
        if new_topic == getattr(self, "ntfy_device_topic", ""):
            return
        self.ntfy_device_topic = new_topic
        old_task = getattr(self, "_ntfy_device_task", None)
        if old_task is not None and not old_task.done():
            old_task.cancel()
        self._ntfy_device_task = None
        self.ntfy_device_ws = None
        if not new_topic:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._ntfy_device_task = loop.create_task(
            self._run_ntfy_topic_loop(new_topic, primary=False)
        )

    def set_ntfy_member_topics(self, topics: Any) -> None:
        """Listen on ntfy topics that signed-in members use for discovery."""
        if not self._ntfy_enabled() or not isinstance(topics, list):
            return
        primary = str(getattr(self, "ntfy_topic", "") or "")
        device_topic = str(getattr(self, "ntfy_device_topic", "") or "")
        wanted = {
            value.strip()
            for value in topics
            if isinstance(value, str)
            and value.strip()
            and value.strip() not in (primary, device_topic)
        }
        tasks = getattr(self, "_ntfy_member_tasks", None)
        if not isinstance(tasks, dict):
            tasks = {}
            self._ntfy_member_tasks = tasks
        sockets = getattr(self, "_ntfy_member_ws", None)
        if not isinstance(sockets, dict):
            sockets = {}
            self._ntfy_member_ws = sockets
        for topic in list(tasks.keys()):
            if topic in wanted:
                continue
            task = tasks.pop(topic)
            sockets.pop(topic, None)
            if not task.done():
                task.cancel()
        if not wanted:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        for topic in sorted(wanted):
            existing = tasks.get(topic)
            if existing is not None and not existing.done():
                continue
            tasks[topic] = loop.create_task(self._run_ntfy_member_loop(topic))

    async def _send_pairing_code_request(self) -> None:
        if not self._ws_enabled():
            log("Pairing codes need the Normal relay connection (ws).")
            return
        if self.ws is None:
            log("Not connected to the relay yet. Try again in a moment.")
            return
        await self._send_ws_socket({"type": "pairingCodeRequest"})

    async def _stop_session_action(self) -> None:
        if self.active_client is None:
            log("No browser session is active.")
        else:
            log("Stopping the active browser session...")
            await self.close_peer(notify=True, release_presence=True)
        if self._ws_enabled() and self.ws is not None:
            await self._send_ws_socket({"type": "stopSession"})

    def _run_on_loop(self, coro: Any, fallback_message: str) -> None:
        loop = self._loop
        if loop is None or not loop.is_running():
            log(fallback_message)
            if hasattr(coro, "close"):
                coro.close()
            return
        try:
            asyncio.run_coroutine_threadsafe(coro, loop)
        except Exception:
            log(fallback_message)

    def request_new_pairing_code(self) -> None:
        self._run_on_loop(
            self._send_pairing_code_request(),
            "Not connected to the relay yet. Try again in a moment.",
        )

    def stop_session_from_console(self) -> None:
        self._run_on_loop(
            self._stop_session_action(),
            "Not connected to the relay yet.",
        )

    def handle_console_command(self, raw: str) -> None:
        command = raw.strip().lower()
        if command in ("n", "new", "code"):
            self.request_new_pairing_code()
        elif command in ("s", "stop"):
            self.stop_session_from_console()
        elif command in ("?", "h", "help"):
            log("Commands: N + Enter = new pairing code, S + Enter = stop session.")

    def _console_loop(self) -> None:
        stream = sys.stdin
        if stream is None:
            return
        try:
            while True:
                line = stream.readline()
                if line == "":
                    break
                self.handle_console_command(line)
        except Exception:
            return

    def start_console(self) -> None:
        if self._console_thread is not None:
            return
        thread = threading.Thread(
            target=self._console_loop,
            name="relay-console",
            daemon=True,
        )
        self._console_thread = thread
        thread.start()

    def send_client_event(self, payload: dict[str, Any]) -> None:
        if self.active_client is None:
            return
        if self.ws_mode:
            self._spawn(self._send_signal(payload))
        else:
            self.send_channel(payload)

    async def _send_signal(self, payload: dict[str, Any]) -> None:
        target = self.active_client
        if target is None:
            return
        await self.send_ws({"type": "signal", "target": target, "data": payload})

    async def _probe_editable_point(
        self, client_id: str, x: float, y: float, seq: Any = None
    ) -> None:
        editable = await asyncio.to_thread(_editable_at_point, self.monitor, x, y)
        if self.active_client == client_id:
            self.send_client_event(
                {
                    "type": "editable",
                    "source": "point",
                    "seq": seq,
                    "editable": editable,
                }
            )

    async def _probe_editable_focus(self, client_id: str) -> None:
        await asyncio.sleep(0.12)
        if self.active_client != client_id:
            return
        editable = await asyncio.to_thread(_editable_focus)
        if self.active_client == client_id:
            self.send_client_event(
                {"type": "editable", "source": "focus", "editable": editable}
            )

    def warm_uia(self) -> None:
        if platform.system() != "Windows" or self._uia_warmed:
            return
        self._uia_warmed = True
        self._spawn(asyncio.to_thread(_editable_focus))

    def _spawn(self, coro: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    # -- session lifecycle --------------------------------------------------

    def _rtc_ice_servers(self) -> list[RTCIceServer]:
        servers: list[RTCIceServer] = []
        for server in self.ice_servers:
            urls = server.get("urls")
            if not urls:
                continue
            kwargs: dict[str, Any] = {"urls": urls}
            if server.get("username"):
                kwargs["username"] = server["username"]
            if server.get("credential"):
                kwargs["credential"] = server["credential"]
            try:
                servers.append(RTCIceServer(**kwargs))
            except Exception as exc:
                log(f"ICE server skipped: {exc}")
        return servers

    async def handle_offer(
        self, client_id: str, sdp: str, transport: str = "ws"
    ) -> None:
        self._remember_client_transport(client_id, transport)
        # A new offer always replaces the old session (retry or takeover).
        # Do not send "bye" to the same browser that is replacing its own link.
        notify = self.active_client is not None and self.active_client != client_id
        await self.close_peer(notify=notify, release_presence=False)

        try:
            pc = RTCPeerConnection(
                RTCConfiguration(iceServers=self._rtc_ice_servers())
            )
        except Exception as exc:
            log(f"Could not create peer connection: {exc}")
            await self.send_ws(
                {
                    "type": "signal",
                    "target": client_id,
                    "data": {"type": "bye", "reason": "Could not start the session."},
                }
            )
            return

        try:
            track = ScreenTrack(
                self.monitor_index,
                self.start_fps,
                self.max_width,
                self.max_height,
            )
            input_controller = InputController(track.region)
            self._audio_failed = False
            audio_track: Optional[SystemAudioTrack] = None
            loop = asyncio.get_running_loop()

            def audio_failed() -> None:
                self._audio_failed = True
                if not loop.is_closed():
                    loop.call_soon_threadsafe(self._notify_audio_unavailable)

            if sdp_accepts_audio(sdp) and _soundcard is not None and _np is not None:
                try:
                    audio_track = SystemAudioTrack(on_unavailable=audio_failed)
                except Exception as exc:
                    log(f"Sound capture unavailable ({exc.__class__.__name__}).")
        except Exception as exc:
            await pc.close()
            log(f"Could not start capture: {exc}")
            await self.send_ws(
                {
                    "type": "signal",
                    "target": client_id,
                    "data": {"type": "bye", "reason": f"Capture failed: {exc}"},
                }
            )
            return

        self.pc = pc
        self.video_track = track
        self.audio_track = audio_track
        self.input = input_controller
        self.active_client = client_id
        self.active_transport = transport
        self.ws_mode = False
        self._closing_peer = False
        self._last_client_seen = time.monotonic()
        self._spawn(self._watch_client_presence(client_id, pc))

        @pc.on("datachannel")
        def on_datachannel(channel: Any) -> None:
            if pc is not self.pc:
                return
            self.channel = channel
            self._notify_audio_unavailable()

            @channel.on("message")
            def on_message(message: Any) -> None:
                if isinstance(message, str):
                    self.on_control_message(message)

            @channel.on("close")
            def on_close() -> None:
                if pc is self.pc and not self._closing_peer:
                    self._spawn(
                        self.close_peer(notify=False, release_presence=True)
                    )

        @pc.on("connectionstatechange")
        def on_connectionstatechange() -> None:
            state = pc.connectionState
            if pc is not self.pc:
                return
            if state in ("failed", "closed"):
                self._spawn(self.close_peer(notify=False, release_presence=True))
            elif state == "disconnected":
                self._spawn(self._close_if_disconnected(pc))
            elif state == "connected":
                log("Peer link connected.")

        pc.addTrack(track)
        if audio_track is not None:
            pc.addTrack(audio_track)

        try:
            await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type="offer"))
            answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
        except Exception as exc:
            log(f"WebRTC negotiation failed: {exc}")
            await self.close_peer(notify=False, release_presence=True)
            return

        if pc is not self.pc or pc.localDescription is None:
            return

        self._show_control_notice()
        await self.send_ws(
            {
                "type": "signal",
                "target": client_id,
                "data": {"type": "answer", "sdp": pc.localDescription.sdp},
            }
        )
        await self.set_presence(True)
        sound_note = " Sound is enabled." if audio_track is not None else ""
        log(
            f"Browser connected. Streaming {track.target_size[0]}x{track.target_size[1]} "
            f"at up to {track.fps} fps. Input is live.{sound_note}"
        )

    async def handle_ws_stream(
        self, client_id: str, requested_fps: Any = None
    ) -> None:
        """Stream frames through the relay WebSocket when WebRTC cannot connect."""
        self._remember_client_transport(client_id, self._transport_for_client(client_id))
        if (
            self._transport_for_client(client_id) == "ntfy"
            or not self._ws_enabled()
            or self.ws is None
        ):
            await self.send_ws(
                {
                    "type": "signal",
                    "target": client_id,
                    "data": {
                        "type": "bye",
                        "reason": "Video could not connect on this network.",
                    },
                }
            )
            return
        # Switching the same browser from WebRTC to the relay stream must not
        # send it a fake "bye". That used to show "Session ended" on the phone.
        notify = self.active_client is not None and self.active_client != client_id
        await self.close_peer(notify=notify, release_presence=False)

        fps = self.start_fps
        if isinstance(requested_fps, (int, float)):
            fps = int(requested_fps)
        fps = max(MIN_FPS, min(fps, 15))

        try:
            track = ScreenTrack(
                self.monitor_index, fps, self.max_width, self.max_height
            )
            input_controller = InputController(track.region)
        except Exception as exc:
            log(f"Could not start capture: {exc}")
            await self.send_ws(
                {
                    "type": "signal",
                    "target": client_id,
                    "data": {"type": "bye", "reason": f"Capture failed: {exc}"},
                }
            )
            return

        self.video_track = track
        self.audio_track = None
        self.input = input_controller
        self.active_client = client_id
        self.active_transport = "ws"
        self.ws_mode = True
        self._last_client_seen = time.monotonic()
        self._ws_ack.clear()
        self._ws_task = self._spawn(self._ws_frame_loop(client_id, track))
        self._spawn(self._watch_client_presence(client_id))
        self._show_control_notice()
        await self.set_presence(True)
        log(
            f"Browser connected via relay stream. Streaming {track.target_size[0]}x{track.target_size[1]} "
            f"at up to {track.fps} fps. Input is live."
        )

    async def _ws_frame_loop(self, client_id: str, track: ScreenTrack) -> None:
        try:
            while (
                self.ws is not None
                and self.active_client == client_id
                and self.video_track is track
            ):
                try:
                    frame = await track.recv()
                except MediaStreamError:
                    break
                if (
                    self.ws is None
                    or self.active_client != client_id
                    or self.video_track is not track
                ):
                    break

                # JPEG conversion and base64 are CPU-heavy. Keep them off the
                # event loop so keyboard, mouse and pings stay responsive.
                payload, width, height = await asyncio.to_thread(
                    _encode_relay_frame, frame
                )

                self._ws_ack.clear()
                await self.send_ws(
                    {
                        "type": "signal",
                        "target": client_id,
                        "data": {
                            "type": "frame",
                            "image": payload,
                            "width": width,
                            "height": height,
                        },
                    }
                )
                try:
                    await asyncio.wait_for(self._ws_ack.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    pass
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log(f"Relay stream stopped: {exc.__class__.__name__}")
        finally:
            if (
                self.ws_mode
                and self.active_client == client_id
                and self.video_track is track
            ):
                await self.close_peer(notify=False, release_presence=True)

    def _show_control_notice(self) -> None:
        show_control_notice(getattr(self, "monitor", None))

    def _hide_control_notice(self) -> None:
        hide_control_notice()

    async def _close_if_disconnected(self, pc: Any) -> None:
        try:
            await asyncio.sleep(DISCONNECTED_GRACE_SECONDS)
        except asyncio.CancelledError:
            raise
        if pc is self.pc and pc.connectionState in (
            "disconnected",
            "failed",
            "closed",
        ):
            await self.close_peer(notify=False, release_presence=True)

    async def _watch_client_presence(
        self, client_id: str, pc: Optional[Any] = None
    ) -> None:
        # A Chromebook tab can vanish without sending "bye" when Wi-Fi drops.
        # Free the PC when its heartbeats stop so it does not stay busy forever.
        while True:
            await asyncio.sleep(5.0)
            if self.active_client != client_id:
                return
            if pc is not None and self.pc is not pc:
                return
            now = time.monotonic()
            # Hidden tabs can throttle timers to about once a minute, so
            # allow two missed pings before freeing the PC.
            if now - getattr(self, "_last_client_seen", now) > 120.0:
                await self.close_peer(notify=False, release_presence=True)
                return

    async def close_peer(self, notify: bool, release_presence: bool = True) -> None:
        self._hide_control_notice()
        pc = self.pc
        channel = self.channel
        track = self.video_track
        audio_track = getattr(self, "audio_track", None)
        controller = self.input
        target = self.active_client
        self._audio_failed = False
        if pc is None and track is None and audio_track is None and controller is None:
            if release_presence:
                await self.set_presence(False)
            return

        self._closing_peer = True
        ws_task = self._ws_task
        self.pc = None
        self.channel = None
        self.video_track = None
        self.audio_track = None
        self.input = None
        self.active_client = None
        self.active_transport = None
        self.ws_mode = False
        self._ws_task = None
        self._ws_ack.set()
        if (
            ws_task is not None
            and ws_task is not asyncio.current_task()
            and not ws_task.done()
        ):
            ws_task.cancel()

        if controller is not None:
            try:
                controller.release_all()
            except Exception:
                pass

        if channel is not None:
            try:
                channel.close()
            except Exception:
                pass

        if track is not None:
            try:
                track.stop()
            except Exception:
                pass

        if audio_track is not None:
            try:
                audio_track.stop()
            except Exception:
                pass

        if pc is not None:
            try:
                await pc.close()
            except Exception:
                pass

        self._closing_peer = False

        if notify and target:
            await self.send_ws(
                {
                    "type": "signal",
                    "target": target,
                    "data": {"type": "bye", "reason": "The session ended on the host."},
                }
            )

        if release_presence:
            await self.set_presence(False)

        if pc is not None or track is not None:
            log("Session closed.")

    # -- browser control messages ------------------------------------------

    def _notify_audio_unavailable(self) -> None:
        if getattr(self, "_audio_failed", False) and self.pc is not None:
            self.send_channel({"type": "audio", "available": False})

    def send_channel(self, payload: dict[str, Any]) -> None:
        channel = self.channel
        if channel is None:
            return
        try:
            if getattr(channel, "readyState", None) == "open":
                channel.send(json.dumps(payload))
        except Exception:
            pass

    def _warn_input(self, exc: Exception) -> None:
        now = time.monotonic()
        if now - self._last_input_warning > 5.0:
            self._last_input_warning = now
            log(f"Input warning: {exc}")

    def apply_control(self, message: dict[str, Any], reply: Any = None) -> None:
        kind = message.get("t")
        if kind == "p":
            self._last_client_seen = time.monotonic()
            if reply is not None:
                reply({"t": "p", "ts": message.get("ts")})
            return

        if kind == "diag":
            log(f"Client info: {str(message.get('v', ''))[:120]}")
            return

        if kind == "probe":
            x = message.get("x")
            y = message.get("y")
            client = self.active_client
            if (
                client is not None
                and isinstance(x, (int, float))
                and isinstance(y, (int, float))
            ):
                self._spawn(
                    self._probe_editable_point(
                        client, float(x), float(y), message.get("seq")
                    )
                )
            return

        controller = self.input
        if controller is None:
            return

        if kind in ("m", "k", "gp", "release"):
            now = time.monotonic()
            if now - getattr(self, "_last_input_log", 0.0) > 2.0:
                self._last_input_log = now
                detail = message.get("k") or message.get("vk") or ""
                log(f"Input received: {kind}/{detail}")

        try:
            if kind == "m":
                controller.apply_mouse(message)
                if message.get("k") == "mu" and message.get("b") == 0:
                    client = self.active_client
                    if client is not None:
                        self._spawn(self._probe_editable_focus(client))
            elif kind == "k":
                action = message.get("k")
                if action == "text":
                    text = message.get("text")
                    if isinstance(text, str) and text:
                        controller.type_text(text)
                else:
                    vk = message.get("vk")
                    if isinstance(vk, (int, float)):
                        controller.key(int(vk), action == "kd")
            elif kind == "gp":
                controller.apply_gamepad(message)
            elif kind == "release":
                controller.release_all()
            elif kind == "s":
                track = self.video_track
                fps = message.get("fps")
                if track is not None and isinstance(fps, (int, float)):
                    next_fps = int(fps)
                    if self.ws_mode:
                        next_fps = min(next_fps, 15)
                    track.apply_fps(next_fps)
                    log(f"Frame cap set to {track.fps} fps.")
        except Exception as exc:
            self._warn_input(exc)

    def on_control_message(self, raw: str) -> None:
        try:
            message = json.loads(raw)
        except Exception:
            return
        if isinstance(message, dict):
            self.apply_control(message, self.send_channel)

    # -- websocket loop -----------------------------------------------------

    async def handle_ntfy_event(self, raw: Any, topic: Optional[str] = None) -> None:
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", "ignore")
        if not isinstance(raw, str):
            return
        try:
            frame = json.loads(raw)
        except Exception:
            return
        if not isinstance(frame, dict) or frame.get("event") != "message":
            return
        envelope = decode_ntfy_envelope(frame.get("message"))
        if not envelope or envelope.get("from") == self.device_id:
            return
        kind = envelope.get("k")
        if kind == "hello":
            reply_topic = topic or str(getattr(self, "ntfy_topic", "") or "")
            await self._send_ntfy_payload(
                {"type": "register", "device": self.device},
                only_topic=reply_topic,
            )
            return
        if kind == "signal" and envelope.get("to") == self.device_id:
            data = envelope.get("data")
            sender = envelope.get("from")
            if isinstance(data, dict) and isinstance(sender, str):
                self._remember_client_transport(sender, "ntfy")
                topics = getattr(self, "_client_topics", None)
                if not isinstance(topics, dict):
                    topics = {}
                    self._client_topics = topics
                outgoing_topic = topic or str(getattr(self, "ntfy_topic", "") or "")
                if outgoing_topic:
                    topics[sender] = outgoing_topic
                await self.handle_message(
                    json.dumps({"type": "signal", "from": sender, "data": data}),
                    transport="ntfy",
                )

    async def handle_message(self, raw: Any, transport: str = "ws") -> None:
        if isinstance(raw, bytes):
            return
        try:
            message = json.loads(raw)
        except Exception:
            return
        if not isinstance(message, dict):
            return

        kind = message.get("type")
        if kind == "welcome":
            servers = message.get("iceServers")
            if isinstance(servers, list):
                self.ice_servers = [s for s in servers if isinstance(s, dict)]
                if self._ntfy_enabled() and (
                    getattr(self, "ntfy_ws", None) is not None
                    or getattr(self, "ntfy_device_ws", None) is not None
                ):
                    await self._send_ntfy_payload(
                        {"type": "register", "device": self.device}
                    )
        elif kind == "ntfyTopics":
            self.set_ntfy_member_topics(message.get("topics"))
        elif kind == "pairingCode":
            code = message.get("code")
            if isinstance(code, str):
                self.show_pairing_code(code)
        elif kind == "error":
            if message.get("code") == "unauthorized":
                raise AuthError(
                    "The relay server did not accept the access key. Check --key or RELAY_ACCESS_KEY."
                )
        elif kind == "signal":
            client_id = str(message.get("from") or "")
            data = message.get("data")
            if not client_id or not isinstance(data, dict):
                return
            self._remember_client_transport(client_id, transport)
            if client_id == self.active_client:
                self._last_client_seen = time.monotonic()
            signal_type = data.get("type")
            if signal_type == "offer":
                sdp = data.get("sdp")
                if isinstance(sdp, str) and sdp:
                    await self.handle_offer(client_id, sdp, transport=transport)
            elif signal_type == "stream":
                await self.handle_ws_stream(client_id, data.get("fps"))
            elif signal_type == "bye":
                if client_id == self.active_client:
                    await self.close_peer(notify=False, release_presence=True)
            elif client_id == self.active_client:
                if signal_type == "ack":
                    if self.ws_mode:
                        self._ws_ack.set()
                elif signal_type == "control":
                    payload = {
                        key: value
                        for key, value in data.items()
                        if key != "type"
                    }
                    self.apply_control(payload)
                elif signal_type == "ping" and self.ws_mode:
                    await self.send_ws(
                        {
                            "type": "signal",
                            "target": client_id,
                            "data": {"type": "pong", "ts": data.get("ts")},
                        }
                    )

    async def run(self) -> int:
        self._loop = asyncio.get_running_loop()
        self.start_console()
        log(f"Relay agent v{VERSION}")
        log(f"Device   {self.name}")
        system_line = (
            f"System   {self.device['os']}  |  {self.device['cores']} cores  |  "
            f"{self.device['memoryGb']} GB RAM"
        )
        log(system_line)
        if self.device["gpu"]:
            log(f"GPU      {self.device['gpu']}")
        log(
            f"Screen   {self.monitor['width']}x{self.monitor['height']} -> "
            f"{self.stream_size[0]}x{self.stream_size[1]} @ {self.start_fps} fps"
        )
        if self._ws_enabled() and self._ntfy_enabled():
            relay_label = (
                f"{self.ws_url().split('?')[0]} + {self.ntfy_base} (Chromebook relay)"
            )
        elif self._ntfy_enabled():
            relay_label = f"{self.ntfy_base} (ntfy relay)"
        else:
            relay_label = self.ws_url().split("?")[0]
        log(f"Relay    {relay_label}")
        log(
            "Privilege  "
            + (
                "administrator"
                if is_admin()
                else "standard user (admin windows like Task Manager may block input)"
            )
        )
        log("Waiting for a browser to connect. Keep this window open. Press Ctrl+C to stop.")
        log("Console: type N + Enter for a new pairing code, S + Enter to stop the session.")

        ntfy_task: Optional[asyncio.Task[Any]] = None
        try:
            if self._ws_enabled() and self._ntfy_enabled():
                ntfy_task = asyncio.create_task(self._run_ntfy_loop())
                return await self._run_ws_loop()
            if self._ws_enabled():
                return await self._run_ws_loop()
            return await self._run_ntfy_loop()
        finally:
            if ntfy_task is not None and not ntfy_task.done():
                ntfy_task.cancel()
                try:
                    await ntfy_task
                except (asyncio.CancelledError, Exception):
                    pass
            device_task = getattr(self, "_ntfy_device_task", None)
            if device_task is not None and not device_task.done():
                device_task.cancel()
                try:
                    await device_task
                except (asyncio.CancelledError, Exception):
                    pass
            member_tasks = getattr(self, "_ntfy_member_tasks", None)
            if isinstance(member_tasks, dict):
                pending = list(member_tasks.values())
                member_tasks.clear()
                for task in pending:
                    if not task.done():
                        task.cancel()
                for task in pending:
                    try:
                        await task
                    except (asyncio.CancelledError, Exception):
                        pass
                member_sockets = getattr(self, "_ntfy_member_ws", None)
                if isinstance(member_sockets, dict):
                    member_sockets.clear()
            await self.close_peer(notify=False, release_presence=False)

    async def _ntfy_heartbeat_loop(self) -> None:
        while True:
            await asyncio.sleep(NTFY_HEARTBEAT_SECONDS)
            if (
                getattr(self, "ntfy_ws", None) is None
                and getattr(self, "ntfy_device_ws", None) is None
            ):
                return
            await self._send_ntfy_payload(
                {"type": "register", "device": self.device}
            )

    async def _run_ws_loop(self) -> int:
        backoff = 2.0
        while True:
            try:
                async with ws_connect(
                    self.ws_url(),
                    max_size=4 * 1024 * 1024,
                    ping_interval=20,
                    ping_timeout=20,
                    close_timeout=3,
                ) as ws:
                    self.ws = ws
                    backoff = 2.0
                    self._failed_connects = 0
                    await self._send_ws_socket(
                        {"type": "register", "device": self.device}
                    )
                    log(f"Connected to relay at {self.server_url}. PC is online.")
                    self.warm_uia()
                    async for raw in ws:
                        await self.handle_message(raw)
            except AuthError as exc:
                log(str(exc))
                return 2
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                code = getattr(getattr(exc, "rcvd", None), "code", None)
                if code == 4001:
                    log(
                        "The relay server did not accept the access key. "
                        "Check --key or RELAY_ACCESS_KEY."
                    )
                    return 2
                if code == 4002:
                    log(
                        "Another Relay agent is already running for this PC. "
                        "Stop the old agent, then start this one again."
                    )
                    return 3
                self._failed_connects += 1
                if self._failed_connects == 1 or self._failed_connects % 5 == 0:
                    log(
                        f"Relay connection lost ({exc.__class__.__name__}). "
                        f"Retrying in {backoff:.0f}s..."
                    )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 1.5, 12.0)
            finally:
                self.ws = None
                if getattr(self, "active_transport", None) != "ntfy":
                    await self.close_peer(notify=False, release_presence=False)

    async def _run_ntfy_loop(self) -> int:
        return await self._run_ntfy_topic_loop(self.ntfy_topic, primary=True)

    async def _run_ntfy_member_loop(self, topic: str) -> None:
        backoff = 2.0
        while True:
            sockets = getattr(self, "_ntfy_member_ws", None)
            ws: Any = None
            try:
                async with ws_connect(
                    self.ntfy_ws_url_for(topic),
                    max_size=4 * 1024 * 1024,
                    ping_interval=20,
                    ping_timeout=20,
                    close_timeout=3,
                ) as ws:
                    tasks = getattr(self, "_ntfy_member_tasks", None)
                    if (
                        not isinstance(tasks, dict)
                        or tasks.get(topic) is not asyncio.current_task()
                    ):
                        return
                    if isinstance(sockets, dict):
                        sockets[topic] = ws
                    backoff = 2.0
                    await self._send_ntfy_payload(
                        {"type": "register", "device": self.device},
                        only_topic=topic,
                    )
                    async for raw in ws:
                        await self.handle_ntfy_event(raw, topic=topic)
            except asyncio.CancelledError:
                raise
            except Exception:
                await asyncio.sleep(backoff)
                backoff = min(backoff * 1.5, 12.0)
            finally:
                if isinstance(sockets, dict) and sockets.get(topic) is ws:
                    sockets.pop(topic, None)

    async def _run_ntfy_topic_loop(self, topic: str, primary: bool) -> int:
        backoff = 2.0
        failed_connects = 0
        while True:
            heartbeat_task: Optional[asyncio.Task[Any]] = None
            ws: Any = None
            try:
                async with ws_connect(
                    self.ntfy_ws_url_for(topic),
                    max_size=4 * 1024 * 1024,
                    ping_interval=20,
                    ping_timeout=20,
                    close_timeout=3,
                ) as ws:
                    if primary:
                        self.ntfy_ws = ws
                    else:
                        if getattr(self, "ntfy_device_topic", "") != topic:
                            return 0
                        self.ntfy_device_ws = ws
                    backoff = 2.0
                    failed_connects = 0
                    await self._send_ntfy_payload(
                        {"type": "register", "device": self.device}
                    )
                    if primary:
                        if self._ws_enabled():
                            log(f"Chromebook relay online at {self.ntfy_base}.")
                        else:
                            log(f"Connected to relay at {self.ntfy_base}. PC is online.")
                        heartbeat_task = asyncio.create_task(self._ntfy_heartbeat_loop())
                    async for raw in ws:
                        await self.handle_ntfy_event(raw, topic=topic)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                failed_connects += 1
                if primary and (failed_connects == 1 or failed_connects % 5 == 0):
                    log(
                        f"Chromebook relay connection lost ({exc.__class__.__name__}). "
                        f"Retrying in {backoff:.0f}s..."
                    )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 1.5, 12.0)
            finally:
                if heartbeat_task is not None:
                    heartbeat_task.cancel()
                    try:
                        await heartbeat_task
                    except (asyncio.CancelledError, Exception):
                        pass
                if primary:
                    if getattr(self, "ntfy_ws", None) is ws:
                        self.ntfy_ws = None
                elif getattr(self, "ntfy_device_ws", None) is ws:
                    self.ntfy_device_ws = None


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def load_local_env() -> None:
    """Load RELAY_* settings from the nearest .env file."""
    candidates: list[Path] = []
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir / ".env", exe_dir.parent / ".env"])
    candidates.append(Path.cwd() / ".env")

    for path in candidates:
        try:
            lines = path.resolve().read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for raw in lines:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, value = line.split("=", 1)
            name = name.strip()
            if not name.startswith("RELAY_"):
                continue
            if name != "RELAY_ACCESS_KEY" and name in os.environ:
                continue
            os.environ[name] = value.strip().strip('"').strip("'")
        return


def pause_on_error() -> None:
    if not getattr(sys, "frozen", False) or "--no-pause" in sys.argv:
        return
    try:
        if sys.stdin and sys.stdin.isatty():
            input("Press Enter to close...")
    except Exception:
        pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Relay host agent - stream this PC to your Relay website."
    )
    parser.add_argument(
        "--server",
        default=os.environ.get("RELAY_SERVER", "http://localhost:8787"),
        help="Relay server URL (default: http://localhost:8787)",
    )
    parser.add_argument(
        "--key",
        default=os.environ.get("RELAY_ACCESS_KEY"),
        help="Access key from the relay server (or set RELAY_ACCESS_KEY)",
    )
    parser.add_argument(
        "--transport",
        choices=["both", "ws", "ntfy"],
        default="both",
        help=(
            "Signaling transport: both (default), ws (Normal relay only), "
            "or ntfy (Chromebook relay only)"
        ),
    )
    parser.add_argument(
        "--ntfy-server",
        default=os.environ.get("RELAY_NTFY_SERVER", "https://ntfy.envs.net"),
        help="ntfy relay base URL (default: https://ntfy.envs.net)",
    )
    parser.add_argument(
        "--name",
        default=os.environ.get("RELAY_DEVICE_NAME"),
        help="Name shown in the website (default: this PC's hostname)",
    )
    parser.add_argument(
        "--monitor",
        type=int,
        default=int(os.environ.get("RELAY_MONITOR", "1")),
        help="Monitor number to share, 1 = primary (default: 1)",
    )
    parser.add_argument(
        "--fps",
        type=int,
        default=int(os.environ.get("RELAY_FPS", "60")),
        help="Starting frame rate, 5-60 (default: 60)",
    )
    parser.add_argument(
        "--width",
        type=int,
        default=int(os.environ.get("RELAY_MAX_WIDTH", "1920")),
        help="Maximum stream width, 0 = native (default: 1920)",
    )
    parser.add_argument(
        "--height",
        type=int,
        default=int(os.environ.get("RELAY_MAX_HEIGHT", "1080")),
        help="Maximum stream height, 0 = native (default: 1080)",
    )
    parser.add_argument("--no-pause", action="store_true", help=argparse.SUPPRESS)
    return parser.parse_args()


def resolve_key(cli_key: Optional[str]) -> str:
    key = (cli_key or "").strip()
    if key:
        return key
    if sys.stdin.isatty():
        try:
            return getpass.getpass("Access key: ").strip()
        except Exception:
            try:
                return input("Access key: ").strip()
            except EOFError:
                return ""
    return ""


def ws_parts(server_url: str) -> tuple[str, str, str]:
    raw = server_url if "://" in server_url else f"http://{server_url}"
    parsed = urlparse(raw)
    scheme = "wss" if parsed.scheme in ("https", "wss") else "ws"
    host = parsed.netloc or parsed.path
    base_path = parsed.path.rstrip("/") if parsed.netloc else ""
    return scheme, host, base_path


async def device_is_online(server_url: str, key: str, device_id: str) -> bool:
    scheme, host, base_path = ws_parts(server_url)
    url = f"{scheme}://{host}{base_path}/ws?role=web&key={quote(key, safe='')}"
    try:
        async with ws_connect(url, open_timeout=4, close_timeout=1) as ws:
            raw = await asyncio.wait_for(ws.recv(), timeout=4)
            message = json.loads(raw)
            if not isinstance(message, dict):
                return False
            devices = message.get("devices")
            if not isinstance(devices, list):
                return False
            for device in devices:
                if isinstance(device, dict) and device.get("id") == device_id:
                    return bool(device.get("online", True))
    except Exception:
        return False
    return False


def main() -> int:
    enable_dpi_awareness()
    load_local_env()
    args = parse_args()
    key = resolve_key(args.key)
    if not key:
        print(
            "No access key given. Pass --key, set RELAY_ACCESS_KEY, "
            "or type the key when asked.",
            file=sys.stderr,
        )
        pause_on_error()
        return 2

    device_id = load_device_id()
    try:
        already_online = (
            False
            if getattr(args, "transport", "both") == "ntfy"
            else asyncio.run(device_is_online(args.server, key, device_id))
        )
    except Exception:
        already_online = False
    if already_online:
        if getattr(sys, "frozen", False):
            log("Relay agent is already running in the background for this PC.")
            log(f"Your PC is online at {args.server}.")
            log(
                "Stop the old background agent first if you want this window to host instead."
            )
            pause_on_error()
            return 0
        if not is_admin():
            # A supervisor may start this copy while an elevated agent is hosting.
            # Stay alive as a standby instead of fighting for the device slot.
            log("Another Relay agent is already hosting this PC. Standing by.")
            while True:
                time.sleep(5)
                try:
                    if not asyncio.run(
                        device_is_online(args.server, key, device_id)
                    ):
                        log("The other Relay agent stopped. Taking over.")
                        break
                except Exception:
                    pass

    try:
        agent = RelayAgent(args, key, device_id)
    except Exception as exc:
        print(f"Could not start Relay agent: {exc}", file=sys.stderr)
        pause_on_error()
        return 1

    try:
        code = asyncio.run(agent.run())
    except KeyboardInterrupt:
        print()
        log("Stopped.")
        code = 0
    finally:
        shutdown_control_notice()
    if code != 0:
        pause_on_error()
    return code


if __name__ == "__main__":
    raise SystemExit(main())
