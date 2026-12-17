import importlib.util
import pathlib
import unittest

from pynput.mouse import Button

MODULE_PATH = pathlib.Path(__file__).with_name("agent.py")
SPEC = importlib.util.spec_from_file_location("relay_agent_module", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
relay = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(relay)


class FakeKeyboard:
    def __init__(self) -> None:
        self.events = []

    def press(self, key) -> None:
        self.events.append(("press", key.vk, getattr(key, "_flags", None)))

    def release(self, key) -> None:
        self.events.append(("release", key.vk, getattr(key, "_flags", None)))

    def type(self, text: str) -> None:
        self.events.append(("type", text))


class FakeMouse:
    def __init__(self) -> None:
        self.position = (500, 500)
        self.pressed = []
        self.released = []

    def press(self, button) -> None:
        self.pressed.append(button)

    def release(self, button) -> None:
        self.released.append(button)

    def scroll(self, dx: int, dy: int) -> None:
        pass


class GamepadFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.keyboard = FakeKeyboard()
        self.mouse = FakeMouse()
        self.controller = relay.InputController(
            {"left": 0, "top": 0, "width": 1000, "height": 1000},
            mouse=self.mouse,
            keyboard=self.keyboard,
            enable_virtual_gamepad=False,
        )

    def tearDown(self) -> None:
        self.controller.release_all()

    def test_keyboard_keys_use_modifier_and_extended_flags(self) -> None:
        self.controller.key(16, True)
        self.controller.key(16, False)
        self.controller.key(37, True)
        self.controller.key(37, False)
        self.assertEqual(
            self.keyboard.events,
            [
                ("press", 160, None),
                ("release", 160, None),
                ("press", 37, 1),
                ("release", 37, 1),
            ],
        )

    def test_xbox_face_buttons_map_to_fallback_keys(self) -> None:
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 0, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 0, "v": 0})
        self.assertEqual(
            self.keyboard.events,
            [("press", 32, None), ("release", 32, None)],
        )

    def test_relay_agent_dispatches_gamepad_messages(self) -> None:
        fake_agent = object.__new__(relay.RelayAgent)
        fake_agent.input = self.controller
        fake_agent.apply_control({"t": "gp", "k": "b", "i": 2, "v": 1})
        fake_agent.apply_control({"t": "gp", "k": "b", "i": 2, "v": 0})
        self.assertEqual(
            self.keyboard.events,
            [("press", 82, None), ("release", 82, None)],
        )

    def test_triggers_map_to_mouse_buttons(self) -> None:
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 6, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 7, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 6, "v": 0})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 7, "v": 0})
        self.assertEqual(self.mouse.pressed, [Button.left, Button.right])
        self.assertEqual(self.mouse.released, [Button.left, Button.right])

    def test_left_stick_maps_to_wasd(self) -> None:
        self.controller.apply_gamepad({"t": "gp", "k": "a", "i": 0, "x": 0, "y": -1})
        self.assertEqual(self.keyboard.events[-1], ("press", 87, None))
        self.controller.apply_gamepad({"t": "gp", "k": "a", "i": 0, "x": 1, "y": -1})
        self.assertEqual(self.keyboard.events[-1], ("press", 68, None))
        self.controller.apply_gamepad({"t": "gp", "k": "a", "i": 0, "x": 0, "y": 0})
        self.assertEqual(
            set(self.keyboard.events[-2:]),
            {("release", 87, None), ("release", 68, None)},
        )

    def test_right_stick_moves_mouse_for_look(self) -> None:
        self.controller.apply_gamepad({"t": "gp", "k": "a", "i": 2, "x": 1, "y": 0})
        self.controller._look_step(1 / 60)
        self.assertGreater(self.mouse.position[0], 500)
        self.assertEqual(self.mouse.position[1], 500)
        self.controller.gamepad_release()
        self.assertEqual(self.controller._gp_right, (0.0, 0.0))

    def test_gamepad_release_clears_held_inputs(self) -> None:
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 0, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "b", "i": 6, "v": 1})
        self.controller.apply_gamepad({"t": "gp", "k": "a", "i": 0, "x": 0, "y": -1})
        self.controller.apply_gamepad({"t": "gp", "k": "release"})
        self.assertEqual(
            set(self.keyboard.events[-2:]),
            {("release", 32, None), ("release", 87, None)},
        )
        self.assertEqual(self.mouse.released, [Button.left])


if __name__ == "__main__":
    unittest.main()
