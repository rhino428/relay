import asyncio
import contextlib
import io
import json
import unittest

from agent import RelayAgent


class PairingDisplayTests(unittest.TestCase):
    def test_pairing_code_is_printed_and_stored(self) -> None:
        agent = RelayAgent.__new__(RelayAgent)
        agent.name = "fin"
        agent.pairing_code = None
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            agent.show_pairing_code("ABCD-2345")
        text = output.getvalue()
        self.assertEqual(agent.pairing_code, "ABCD-2345")
        self.assertIn("ABCD-2345", text)
        self.assertIn("N + Enter", text)
        self.assertIn("S + Enter", text)

    def test_server_pairing_code_message_updates_host(self) -> None:
        agent = RelayAgent.__new__(RelayAgent)
        agent.name = "fin"
        agent.pairing_code = None
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            asyncio.run(
                RelayAgent.handle_message(
                    agent, json.dumps({"type": "pairingCode", "code": "WXYZ-6789"})
                )
            )
        self.assertEqual(agent.pairing_code, "WXYZ-6789")
        self.assertIn("WXYZ-6789", output.getvalue())

    def test_console_commands_call_new_code_and_stop_session(self) -> None:
        calls: list[str] = []

        class Dummy:
            handle_console_command = RelayAgent.handle_console_command

            def request_new_pairing_code(self) -> None:
                calls.append("new")

            def stop_session_from_console(self) -> None:
                calls.append("stop")

        dummy = Dummy()
        dummy.handle_console_command("N\n")
        dummy.handle_console_command("s\n")
        dummy.handle_console_command("unknown\n")
        self.assertEqual(calls, ["new", "stop"])


if __name__ == "__main__":
    unittest.main()
