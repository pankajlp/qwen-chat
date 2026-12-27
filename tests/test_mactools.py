"""App control rules in mactools.py, with the Mac itself faked: nothing on screen is touched."""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import codetools
import mactools as m
from codetools import ToolError

UI = {"app": "Notes", "window": "My notes", "focused": "", "screen": {"w": 100, "h": 100}, "elements": [
    {"id": 0, "role": "Button", "label": "Delete", "x": 5, "y": 5, "w": 9, "h": 9},
    {"id": 1, "role": "Button", "label": "", "x": 7, "y": 7, "w": 9, "h": 9},
    {"id": 2, "role": "SecureTextField", "label": "Password", "x": 7, "y": 9, "w": 9, "h": 9},
    {"id": 3, "role": "Button", "label": "Bold", "x": 7, "y": 9, "w": 9, "h": 9}]}


class AppControl(unittest.TestCase):
    def setUp(self):
        self.sent, self.front, self.ui = [], "Safari", dict(UI)
        m._state.update(app="", ui={}, ui_app="")

        def hands(cmd, args=None, timeout=60):
            if cmd == "ui":
                return self.ui
            self.sent.append((cmd, args))
            return {"done": "ok"}

        def run(cmd, **k):
            if cmd[0] == "open":
                self.front = self.opens
            return mock.Mock(returncode=0, stdout="", stderr="")
        self.opens = "Notes"
        for name, new in (("hands", hands), ("front_name", lambda: self.front),
                          ("_running", lambda n: ("Notes", "/x/Notes.app") if n == "Notes" else None)):
            p = mock.patch.object(m, name, new)
            p.start()
            self.addCleanup(p.stop)
        for p in (mock.patch.object(m.subprocess, "run", run), mock.patch.object(m.time, "sleep", lambda s: None)):
            p.start()
            self.addCleanup(p.stop)

    def test_app_is_brought_forward_before_typing(self):
        m.call("type_text", {"text": "hi", "app": "Notes"}, False)
        self.assertEqual((self.front, self.sent[0][0]), ("Notes", "type"))

    def test_nothing_is_typed_if_the_app_will_not_come_forward(self):
        self.opens = "Safari"
        clock = iter(range(0, 1000, 3))
        with mock.patch.object(m.time, "time", lambda: next(clock)), self.assertRaisesRegex(ToolError, "nothing was done"):
            m.call("type_text", {"text": "hi", "app": "Notes"}, False)
        self.assertEqual(self.sent, [])

    def test_a_locked_screen_is_explained(self):
        self.front = "loginwindow"
        with self.assertRaisesRegex(ToolError, "screen is locked"):
            m.call("ui_elements", {"app": "Notes"})
        with self.assertRaisesRegex(ToolError, "screen is locked"):
            m.call("type_text", {"text": "x", "app": "Notes"}, False)
        self.assertEqual(self.sent, [])

    def test_the_last_app_is_remembered_and_none_is_an_error(self):
        with self.assertRaisesRegex(ToolError, "which app"):
            m.call("press_keys", {"keys": "return"}, False)
        m.call("ui_elements", {"app": "Notes"})
        self.front = "Safari"  # the user clicked Allow in the chat page
        m.call("press_keys", {"keys": "return"}, False)
        self.assertEqual((self.front, self.sent[0][0]), ("Notes", "key"))

    def test_never_controls_the_chat_page(self):
        self.ui = {**UI, "window": "Qwen Chat - Google Chrome"}
        for name, args in (("ui_elements", {}), ("type_text", {"text": "x"}), ("press_keys", {"keys": "return"})):
            with self.assertRaisesRegex(ToolError, "Qwen Chat page"):
                m.call(name, {**args, "app": "Notes"}, False)
        self.assertEqual(self.sent, [])

    def test_preview_shows_the_real_element(self):
        m.call("ui_elements", {"app": "Notes"})
        pre = m.call("press_element", {"id": 0, "expect": "Delete"})
        self.assertIn('Button "Delete"', pre["preview"])
        self.assertTrue(pre["risky"])
        self.assertFalse(m.call("press_element", {"id": 3, "expect": "Bold"})["risky"])
        with self.assertRaisesRegex(ToolError, 'is Button "Delete", not "Bold"'):
            m.call("press_element", {"id": 0, "expect": "Bold"})
        self.assertIn('Button "Bold"', m.call("press_element", {"id": 3, "expect": 'Button "Bold"'})["preview"])
        with self.assertRaisesRegex(ToolError, "not"):
            m.call("press_element", {"id": 0, "expect": 'Button "Bold"'})
        self.assertIn("no name", m.call("press_element", {"id": 1, "expect": "Button"})["preview"])
        with self.assertRaisesRegex(ToolError, "password"):
            m.call("fill_field", {"id": 2, "expect": "Password", "text": "x"})

    def test_a_shifted_id_still_presses_the_approved_button(self):
        m.call("ui_elements", {"app": "Notes"})
        new = {"id": 0, "role": "StaticText", "label": "New line", "x": 1, "y": 1, "w": 9, "h": 9}
        shifted = [new] + [{**e, "id": e["id"] + 1} for e in UI["elements"]]
        self.ui = {**UI, "elements": shifted}
        m.call("press_element", {"id": 3, "expect": "Bold"}, False)
        self.assertEqual((self.sent[-1][1]["id"], self.sent[-1][1]["expect"]), (4, "Bold"))
        # gone, or two that could be it: stop
        twin = {**shifted[4], "id": 5, "x": 50}
        for els in (shifted[:4], shifted[:4] + [{**shifted[4], "x": 40}, twin]):
            self.ui = {**UI, "elements": els}
            with self.assertRaisesRegex(ToolError, "for certain"):
                m.call("press_element", {"id": 3, "expect": "Bold"}, False)
        self.assertEqual(len(self.sent), 1)

    def test_long_windows_say_so_and_can_be_searched(self):
        self.ui = {**UI, "elements": [{"id": i, "role": "Cell", "label": f"A long file name number {i} in the folder", "x": 1, "y": 1, "w": 9, "h": 9} for i in range(300)]}
        out = m.call("ui_elements", {"app": "Notes"})
        self.assertLess(len(out), 12000)
        self.assertIn("more than is shown", out)
        self.assertIn("number 299", m.call("ui_elements", {"app": "Notes", "find": "299"}))


class PrivateFolders(unittest.TestCase):
    def test_upper_and_lower_case_do_not_matter(self):
        for p in (".ssh/config", ".SSH/config", ".Config/GH/hosts.yml", "library/keychains/x", "Library/Application Support/QwenChat/browser", ".zsh_history"):
            self.assertTrue(codetools.is_private(os.path.join(codetools.HOME, p)), p)
        self.assertFalse(codetools.is_private(os.path.join(codetools.HOME, "Documents/ssh notes.txt")))


class Helper(unittest.TestCase):
    def test_a_helper_that_takes_too_long_is_stopped(self):
        ran = []

        def run(cmd, **k):
            ran.append(cmd)
            if cmd[0] == "open":
                raise m.subprocess.TimeoutExpired(cmd, k["timeout"])
        with mock.patch.object(m.subprocess, "run", run), mock.patch.object(m.os.path, "isdir", lambda p: True):
            with self.assertRaisesRegex(ToolError, "quit and reopen"):
                m.osa("x", timeout=1)
        out = ran[0][ran[0].index("--args") + 1]
        self.assertEqual(ran[1], ["pkill", "-f", m.re.escape(out)])  # this run's helper and no other

    def test_a_new_event_says_which_calendar(self):
        ask = lambda **k: m.mac_calendar_add(title="Tea", start="2027-03-03 15:00", **k)["preview"]
        self.assertIn("Calendar: your default one", ask())
        self.assertIn("Calendar: Home", ask(calendar="Home"))

    def test_a_new_reminder_says_which_list(self):
        self.assertIn("List: your default one", m.reminder_add(title="Tea")["preview"])
        self.assertIn("List: Home", m.reminder_add(title="Tea", list="Home")["preview"])


if __name__ == "__main__":
    unittest.main()
