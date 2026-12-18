import ctypes
import importlib.util
import pathlib
import unittest

MODULE_PATH = pathlib.Path(__file__).with_name("agent.py")
SPEC = importlib.util.spec_from_file_location("relay_agent_mouse_module", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
relay = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(relay)


class FakeKeyboard:
    def __init__(self) -> None:
        self.events = []

    def press(self, key) -> None:
        self.events.append(("press", key.vk))

    def release(self, key) -> None:
        self.events.append(("release", key.vk))

    def type(self, text: str) -> None:
        self.events.append(("type", text))


class FakeMouse:
    def __init__(self) -> None:
        self.position = (500, 500)
        self.pressed = []
        self.released = []
        self.scrolled = []

    def press(self, button) -> None:
        self.pressed.append(button)

    def release(self, button) -> None:
        self.released.append(button)

    def scroll(self, dx: int, dy: int) -> None:
        self.scrolled.append((dx, dy))


class FakeNativeMouse:
    def __init__(self, bounds=(0, 0, 1000, 1000)) -> None:
        self.events = []
        self._bounds = bounds
        self._captured = False

    def send(self, flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> bool:
        self.events.append((flags, dx, dy, data))
        return True

    def bounds(self):
        return self._bounds

    def captured(self) -> bool:
        return self._captured


class NativeMouseInputTests(unittest.TestCase):
    def setUp(self) -> None:
        self.keyboard = FakeKeyboard()
        self.mouse = FakeMouse()
        self.native = FakeNativeMouse()
        self.controller = relay.InputController(
            {"left": 0, "top": 0, "width": 1000, "height": 1000},
            mouse=self.mouse,
            keyboard=self.keyboard,
            enable_virtual_gamepad=False,
            native_mouse=self.native,
        )

    def tearDown(self) -> None:
        self.controller.release_all()

    def test_desktop_absolute_move_uses_absolute_sendinput(self) -> None:
        self.controller.move_absolute(0.5, 0.5)
        self.assertEqual(
            self.native.events,
            [(0xC001, 32800, 32800, 0)],
        )
        self.assertEqual(self.mouse.position, (500, 500))

    def test_relative_move_uses_raw_relative_sendinput_without_clamping(self) -> None:
        self.controller.move_relative(0.05, -0.02)
        self.controller.move_relative(0.9, 0.9)
        self.assertEqual(
            self.native.events,
            [
                (0x0001, 50, -20, 0),
                (0x0001, 900, 900, 0),
            ],
        )
        self.assertEqual(self.mouse.position, (500, 500))

    def test_relative_motion_accumulates_fractional_pixels(self) -> None:
        self.controller.move_relative(0.0006, 0)
        self.assertEqual(self.native.events, [])
        self.controller.move_relative(0.0006, 0)
        self.assertEqual(self.native.events, [(0x0001, 1, 0, 0)])

    def test_captured_cursor_converts_absolute_moves_to_relative(self) -> None:
        self.native._captured = True
        self.controller.move_absolute(0.2, 0.2)
        self.assertEqual(self.native.events, [])
        self.controller.move_absolute(0.25, 0.2)
        self.assertEqual(self.native.events, [(0x0001, 50, 0, 0)])

    def test_captured_cursor_skips_large_jump(self) -> None:
        self.native._captured = True
        self.controller.move_absolute(0.1, 0.1)
        self.controller.move_absolute(0.9, 0.9)
        self.assertEqual(self.native.events, [])

    def test_captured_buttons_click_without_moving_cursor(self) -> None:
        self.native._captured = True
        self.controller.move_absolute(0.2, 0.2)
        self.controller.move_absolute(0.25, 0.2)
        self.native.events.clear()
        self.controller.button(0, True, 0.25, 0.2)
        self.controller.button(0, False)
        self.assertEqual(
            self.native.events,
            [
                (0x0002, 0, 0, 0),
                (0x0004, 0, 0, 0),
            ],
        )

    def test_desktop_buttons_move_then_click_with_sendinput(self) -> None:
        self.controller.button(2, True, 0.25, 0.75)
        self.controller.button(2, False)
        self.assertEqual(
            self.native.events,
            [
                (0xC001, 16400, 49135, 0),
                (0x0008, 0, 0, 0),
                (0x0010, 0, 0, 0),
            ],
        )

    def test_scroll_and_gamepad_trigger_use_sendinput(self) -> None:
        self.controller.scroll(2, -1)
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 6, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 6, "v": 0})
        self.assertEqual(
            self.native.events,
            [
                (0x0800, 0, 0, -120),
                (0x1000, 0, 0, 240),
                (0x0002, 0, 0, 0),
                (0x0004, 0, 0, 0),
            ],
        )

    def test_release_all_releases_native_buttons(self) -> None:
        self.controller.button(0, True)
        self.native.events.clear()
        self.controller.release_all()
        self.assertEqual(self.native.events, [(0x0004, 0, 0, 0)])


@unittest.skipUnless(relay._IS_WINDOWS, "Windows input structures only")
class WindowsInputStructureTests(unittest.TestCase):
    def test_input_struct_size_matches_windows_abi(self) -> None:
        expected = 40 if ctypes.sizeof(ctypes.c_void_p) == 8 else 28
        self.assertGreater(relay._WIN_INPUT_SIZE, 0)
        self.assertEqual(relay._WIN_INPUT_SIZE, expected)

    def test_normalize_absolute_handles_virtual_desktop_origin(self) -> None:
        self.assertEqual(relay._normalize_absolute(-1920, 0, (-1920, 0, 3840, 1080)), (0, 0))
        self.assertEqual(relay._normalize_absolute(1919, 1079, (-1920, 0, 3840, 1080)), (65535, 65535))


if __name__ == "__main__":
    unittest.main()
