"""Always-on-top host notice shown while a remote session is active."""

from __future__ import annotations

import atexit
import gc
import os
import sys
import threading
import time
from typing import Any, Optional

NOTICE_TITLE = "Someone is controlling this PC"
NOTICE_SUBTITLE = "Drag to move"
NOTICE_BG = "#111827"
NOTICE_BORDER = "#dc2626"
NOTICE_DOT = "#ef4444"
NOTICE_TEXT = "#ffffff"
NOTICE_MUTED = "#fca5a5"
NOTICE_CORNER_MARGIN = 12

def _notice_bounds(
    monitor: Optional[dict[str, Any]],
    width: int,
    height: int,
    screen_width: int,
) -> tuple[int, int]:
    """Return the top-left position for a notice on the given monitor."""
    left = 0
    top = 0
    mon_width = max(1, int(screen_width))
    mon_height = 0
    if isinstance(monitor, dict):
        try:
            left = int(monitor["left"])
            top = int(monitor["top"])
            mon_width = max(1, int(monitor["width"]))
            mon_height = int(monitor["height"])
        except Exception:
            left = 0
            top = 0
            mon_width = max(1, int(screen_width))
            mon_height = 0
    x = left + (
        NOTICE_CORNER_MARGIN if mon_width > width + NOTICE_CORNER_MARGIN else 0
    )
    y = top + NOTICE_CORNER_MARGIN
    if mon_height > 0 and y + height > top + mon_height:
        y = top + max(0, (mon_height - height) // 2)
    return x, y


def _clamp_notice_position(
    x: int,
    y: int,
    width: int,
    height: int,
    bounds: tuple[int, int, int, int],
) -> tuple[int, int]:
    """Keep the whole notice inside the desktop bounds."""
    left, top, right, bottom = bounds
    max_x = right - width
    max_y = bottom - height
    if max_x < left:
        clamped_x = left
    else:
        clamped_x = max(left, min(int(x), max_x))
    if max_y < top:
        clamped_y = top
    else:
        clamped_y = max(top, min(int(y), max_y))
    return clamped_x, clamped_y


def _virtual_screen_bounds(root: Any = None) -> tuple[int, int, int, int]:
    """Return left, top, right, bottom for all monitors on the desktop."""
    if sys.platform == "win32":
        try:
            import ctypes

            user32 = ctypes.windll.user32
            left = int(user32.GetSystemMetrics(76))
            top = int(user32.GetSystemMetrics(77))
            width = int(user32.GetSystemMetrics(78))
            height = int(user32.GetSystemMetrics(79))
            if width > 0 and height > 0:
                return left, top, left + width, top + height
        except Exception:
            pass
    if root is not None:
        try:
            return (
                0,
                0,
                max(1, int(root.winfo_screenwidth())),
                max(1, int(root.winfo_screenheight())),
            )
        except Exception:
            pass
    return 0, 0, 1920, 1080


def _cursor_position(root: Any) -> tuple[int, int]:
    """Return the mouse pointer position in desktop coordinates."""
    if sys.platform == "win32":
        try:
            import ctypes

            class _Point(ctypes.Structure):
                _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

            point = _Point()
            if ctypes.windll.user32.GetCursorPos(ctypes.byref(point)):
                return int(point.x), int(point.y)
        except Exception:
            pass
    try:
        return int(root.winfo_pointerx()), int(root.winfo_pointery())
    except Exception:
        return 0, 0


# Win32 extended window styles used to keep the notice non-intrusive.
_GWL_EXSTYLE = -20
_WS_EX_TRANSPARENT = 0x00000020
_WS_EX_TOOLWINDOW = 0x00000080
_WS_EX_APPWINDOW = 0x00040000
_WS_EX_NOACTIVATE = 0x08000000

_SWP_NOSIZE = 0x0001
_SWP_NOMOVE = 0x0002
_SWP_NOACTIVATE = 0x0010
_SWP_SHOWWINDOW = 0x0040


def _wrapper_hwnd(root: Any) -> int:
    """Return the top-level HWND for a Tk window on Windows."""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    get_parent = user32.GetParent
    get_parent.argtypes = [wintypes.HWND]
    get_parent.restype = wintypes.HWND
    child = int(root.winfo_id())
    parent = get_parent(wintypes.HWND(child))
    return int(parent) if parent else child


def _get_window_long(hwnd: int, index: int) -> int:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    getter = getattr(user32, "GetWindowLongPtrW", None) or user32.GetWindowLongW
    getter.argtypes = [wintypes.HWND, ctypes.c_int]
    getter.restype = ctypes.c_ssize_t
    return int(getter(wintypes.HWND(hwnd), index))


def _set_window_long(hwnd: int, index: int, value: int) -> None:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    setter = getattr(user32, "SetWindowLongPtrW", None) or user32.SetWindowLongW
    setter.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
    setter.restype = ctypes.c_ssize_t
    setter(wintypes.HWND(hwnd), index, value)


def _apply_notice_style(hwnd: int) -> None:
    """Keep the notice out of the taskbar and stop it taking focus."""
    style = _get_window_long(hwnd, _GWL_EXSTYLE)
    # Mouse clicks must reach the notice so the user can drag it.
    style &= ~_WS_EX_TRANSPARENT
    style |= _WS_EX_TOOLWINDOW | _WS_EX_NOACTIVATE
    style &= ~_WS_EX_APPWINDOW
    _set_window_long(hwnd, _GWL_EXSTYLE, style)


def _set_topmost(hwnd: int, x: Optional[int] = None, y: Optional[int] = None) -> None:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    set_pos = user32.SetWindowPos
    set_pos.argtypes = [
        wintypes.HWND,
        wintypes.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
    ]
    set_pos.restype = wintypes.BOOL
    topmost = wintypes.HWND(-1)
    flags = _SWP_NOSIZE | _SWP_NOACTIVATE | _SWP_SHOWWINDOW
    if x is None or y is None:
        flags |= _SWP_NOMOVE
        x = y = 0
    set_pos(wintypes.HWND(hwnd), topmost, x, y, 0, 0, flags)


def _foreground_window() -> int:
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        user32.GetForegroundWindow.restype = wintypes.HWND
        return int(user32.GetForegroundWindow() or 0)
    except Exception:
        return 0


def _window_pid(hwnd: int) -> int:
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        return int(pid.value)
    except Exception:
        return 0


def _restore_foreground(previous: int) -> None:
    if not previous:
        return
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        set_foreground = user32.SetForegroundWindow
        set_foreground.argtypes = [wintypes.HWND]
        set_foreground.restype = wintypes.BOOL
        set_foreground(wintypes.HWND(previous))
    except Exception:
        pass


def _restore_focus_if_stolen(previous: int) -> None:
    """Return focus to the user's window if Tk took it for the notice."""
    if sys.platform != "win32" or not previous:
        return
    current = _foreground_window()
    if current == previous:
        return
    if _window_pid(current) == os.getpid() and _window_pid(previous) != os.getpid():
        _restore_foreground(previous)


class ControlNotice:
    """Thread-safe owner of the host notice window.

    The Tk window is created on a private daemon thread on first use. The
    thread then stays alive and shows or hides the same window on request.
    This avoids creating Tk objects on different threads across sessions.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._desired = False
        self._shutdown = False
        self._failed = False
        self._monitor: Optional[dict[str, int]] = None
        self._position: Optional[tuple[int, int]] = None
        self._thread: Optional[threading.Thread] = None

    def show(self, monitor: Optional[dict[str, Any]] = None) -> None:
        with self._lock:
            if self._shutdown or self._failed:
                return
            self._desired = True
            if isinstance(monitor, dict):
                try:
                    self._monitor = {
                        "left": int(monitor["left"]),
                        "top": int(monitor["top"]),
                        "width": int(monitor["width"]),
                        "height": int(monitor["height"]),
                    }
                except Exception:
                    self._monitor = None
            else:
                self._monitor = None
            thread = self._thread
            if thread is None or not thread.is_alive():
                thread = threading.Thread(
                    target=self._run,
                    name="relay-control-notice",
                    daemon=True,
                )
                self._thread = thread
                thread.start()

    def hide(self) -> None:
        with self._lock:
            self._desired = False

    def shutdown(self) -> None:
        with self._lock:
            self._desired = False
            self._shutdown = True
            thread = self._thread
        if (
            thread is not None
            and thread.is_alive()
            and thread is not threading.current_thread()
        ):
            thread.join(timeout=2.0)

    def _mark_failed(self, detail: str = "window unavailable") -> None:
        with self._lock:
            first = not self._failed
            self._failed = True
        if first:
            try:
                print(
                    "[relay] Warning: could not show the control notice "
                    f"({detail}).",
                    file=sys.stderr,
                    flush=True,
                )
            except Exception:
                pass

    def _run(self) -> None:
        try:
            import tkinter as tk
        except Exception as exc:
            self._mark_failed(f"tkinter: {exc.__class__.__name__}")
            return

        entry_fg = _foreground_window() if sys.platform == "win32" else 0
        try:
            self._ui_main(tk, entry_fg)
        except Exception:
            pass
        finally:
            # Tk objects must be finalized on the thread that created them.
            # Otherwise Tcl reports "async handler deleted by the wrong thread"
            # when Python exits, which can make the agent return an error code.
            try:
                tk._default_root = None  # type: ignore[attr-defined]
            except Exception:
                pass
            for _ in range(3):
                gc.collect()

    def _ui_main(self, tk: Any, entry_fg: int) -> None:
        root = None
        try:
            root = tk.Tk(className="RelayNotice")
            root.withdraw()
            root.overrideredirect(True)
            root.title(NOTICE_TITLE)
            try:
                root.configure(bg=NOTICE_BORDER, cursor="fleur")
                root.attributes("-topmost", True)
                root.attributes("-alpha", 0.96)
            except Exception:
                pass

            border = tk.Frame(root, bg=NOTICE_BORDER, padx=1, pady=1, cursor="fleur")
            border.pack(fill="both", expand=True)
            card = tk.Frame(border, bg=NOTICE_BG, padx=10, pady=5, cursor="fleur")
            card.pack(fill="both", expand=True)

            dot = tk.Label(
                card,
                text="\u25cf",
                fg=NOTICE_DOT,
                bg=NOTICE_BG,
                font=("Segoe UI", 9),
                cursor="fleur",
            )
            dot.grid(row=0, column=0, rowspan=2, sticky="w", padx=(0, 7))
            title_label = tk.Label(
                card,
                text=NOTICE_TITLE,
                fg=NOTICE_TEXT,
                bg=NOTICE_BG,
                font=("Segoe UI", 9, "bold"),
                cursor="fleur",
            )
            title_label.grid(row=0, column=1, sticky="w")
            subtitle_label = tk.Label(
                card,
                text=NOTICE_SUBTITLE,
                fg=NOTICE_MUTED,
                bg=NOTICE_BG,
                font=("Segoe UI", 8),
                cursor="fleur",
            )
            subtitle_label.grid(row=1, column=1, sticky="w", pady=(1, 0))

            root.update_idletasks()
            width = max(200, int(root.winfo_reqwidth()) + 2)
            height = int(root.winfo_reqheight()) + 2
            _restore_focus_if_stolen(entry_fg)
        except Exception as exc:
            if root is not None:
                try:
                    root.destroy()
                except Exception:
                    pass
            self._mark_failed(f"window: {exc.__class__.__name__}")
            return

        hwnd = 0
        if sys.platform == "win32":
            # Apply no-activate before the first map so Tk does not keep focus
            # away from the window the user is using, but still accepts drags.
            try:
                hwnd = _wrapper_hwnd(root)
                _apply_notice_style(hwnd)
            except Exception:
                hwnd = 0
        visible = False
        last_topmost = 0.0
        after_id: Optional[str] = None
        focus_guard_until = 0.0
        focus_guard_target = 0
        window_x = 0
        window_y = 0
        drag_active = False
        drag_start_cursor = (0, 0)
        drag_start_window = (0, 0)

        def move_window_to(next_x: int, next_y: int) -> None:
            nonlocal window_x, window_y, last_topmost
            nx, ny = _clamp_notice_position(
                next_x,
                next_y,
                width,
                height,
                _virtual_screen_bounds(root),
            )
            window_x, window_y = nx, ny
            with self._lock:
                self._position = (nx, ny)
            try:
                if sys.platform == "win32" and hwnd:
                    _set_topmost(hwnd, nx, ny)
                else:
                    x_part = f"+{nx}" if nx >= 0 else str(nx)
                    y_part = f"+{ny}" if ny >= 0 else str(ny)
                    root.geometry(f"{width}x{height}{x_part}{y_part}")
                last_topmost = time.monotonic()
            except Exception:
                pass

        def show_window() -> None:
            nonlocal hwnd, last_topmost, focus_guard_until, focus_guard_target
            nonlocal window_x, window_y
            with self._lock:
                monitor = dict(self._monitor) if self._monitor else None
                saved_position = self._position
            try:
                screen_width = int(root.winfo_screenwidth())
            except Exception:
                screen_width = 1280
            if saved_position is not None:
                x, y = _clamp_notice_position(
                    saved_position[0],
                    saved_position[1],
                    width,
                    height,
                    _virtual_screen_bounds(root),
                )
            else:
                x, y = _notice_bounds(monitor, width, height, screen_width)
            window_x, window_y = x, y
            previous_fg = entry_fg
            if sys.platform == "win32":
                current = _foreground_window()
                if current and _window_pid(current) != os.getpid():
                    previous_fg = current
            try:
                # Tk negative geometry means offset from the right/bottom edge,
                # so start at 0,0 and move to a negative monitor with Win32.
                geo_x = x if x >= 0 else 0
                geo_y = y if y >= 0 else 0
                root.geometry(f"{width}x{height}+{geo_x}+{geo_y}")
                root.deiconify()
                root.update_idletasks()
                try:
                    root.attributes("-topmost", True)
                except Exception:
                    pass
                if sys.platform == "win32":
                    hwnd = _wrapper_hwnd(root)
                    _apply_notice_style(hwnd)
                    _set_topmost(hwnd, x, y)
                    focus_guard_target = previous_fg
                    focus_guard_until = time.monotonic() + 0.6
                    _restore_focus_if_stolen(previous_fg)
                else:
                    root.lift()
                last_topmost = time.monotonic()
            except Exception:
                # The notice must never stop the host agent from running.
                pass

        def hide_window() -> None:
            nonlocal focus_guard_until
            focus_guard_until = 0.0
            try:
                root.withdraw()
            except Exception:
                pass

        def on_drag_start(event: Any) -> str:
            nonlocal drag_active, drag_start_cursor, drag_start_window
            if not visible:
                return "break"
            drag_active = True
            drag_start_cursor = _cursor_position(root)
            drag_start_window = (window_x, window_y)
            return "break"

        def on_drag_motion(event: Any) -> str:
            if not drag_active:
                return "break"
            cursor_x, cursor_y = _cursor_position(root)
            move_window_to(
                drag_start_window[0] + cursor_x - drag_start_cursor[0],
                drag_start_window[1] + cursor_y - drag_start_cursor[1],
            )
            return "break"

        def on_drag_end(event: Any) -> str:
            nonlocal drag_active
            drag_active = False
            return "break"

        for widget in (root, border, card, dot, title_label, subtitle_label):
            widget.bind("<ButtonPress-1>", on_drag_start)
            widget.bind("<B1-Motion>", on_drag_motion)
            widget.bind("<ButtonRelease-1>", on_drag_end)

        def poll() -> None:
            nonlocal visible, last_topmost, after_id, focus_guard_until
            with self._lock:
                desired = self._desired
                closed = self._shutdown
            if closed:
                try:
                    root.quit()
                except Exception:
                    pass
                return
            if desired and not visible:
                show_window()
                visible = True
            elif not desired and visible:
                hide_window()
                visible = False
            elif visible:
                now = time.monotonic()
                if (
                    sys.platform == "win32"
                    and focus_guard_target
                    and now < focus_guard_until
                ):
                    _restore_focus_if_stolen(focus_guard_target)
                if now - last_topmost >= 0.75:
                    try:
                        if sys.platform == "win32" and hwnd:
                            _set_topmost(hwnd)
                        else:
                            root.lift()
                            root.attributes("-topmost", True)
                    except Exception:
                        pass
                    last_topmost = now
            try:
                delay = 50 if (visible or desired) else 150
                after_id = root.after(delay, poll)
            except Exception:
                after_id = None

        try:
            after_id = root.after(40, poll)
            root.mainloop()
        except Exception:
            pass
        finally:
            if after_id is not None:
                try:
                    root.after_cancel(after_id)
                except Exception:
                    pass
            try:
                root.withdraw()
                root.destroy()
            except Exception:
                pass


_notice = ControlNotice()


def show_control_notice(monitor: Optional[dict[str, Any]] = None) -> None:
    """Show the always-on-top host notice on the shared monitor."""
    _notice.show(monitor)


def hide_control_notice() -> None:
    """Hide the host notice immediately when a session ends."""
    _notice.hide()


def shutdown_control_notice() -> None:
    """Close the notice thread and window when the agent exits."""
    _notice.shutdown()


atexit.register(shutdown_control_notice)
