"""Qwen's browser (browser.py), driven headless on a small practice page served from this Mac."""
import http.server
import os
import re
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import browser
from codetools import ToolError

PAGE = """<!doctype html><title>Practice</title><h1>Shop</h1>
<form action="/search"><label for=q>Find</label><input id=q name=q></form>
<form method=post action="/order"><input name=who placeholder="Your name"><button>Place order</button></form>
<label>Password <input type=password></label><input placeholder="Card number"><input autocomplete="one-time-code" placeholder="Login code">
<select id=size aria-label=Size><option>Small<option>Large</select><label><input type=checkbox> Gift wrap</label>
<a href="/two" target=_blank>Second page</a> <button onclick="alert('Hello there')">Pop up</button>
<button onclick="this.remove()">Vanish</button> <a href="http://127.0.0.1:1/">Inside address</a>
<p style="display:none">HIDDEN TEXT</p><div id=h></div>
<script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<button>Shadow button</button>';</script>"""


class Site(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGE if self.path == "/" else f"<!doctype html><title>Other</title><p>You are at {self.path}</p>"
        if self.path == "/long":
            body = "<!doctype html><title>Long</title>" + "".join(f"<p>Line number {i} of the long page</p>" for i in range(2000))
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *a):
        pass


@unittest.skipUnless(browser.find_browser(), "no Chromium-type browser")
class BrowserTools(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["QWEN_BROWSER_HEADLESS"] = "1"
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.old = browser.PROFILE, browser._check, browser.BLOCKED_HOSTS
        browser.BLOCKED_HOSTS = ()
        browser.PROFILE = cls.tmp.name
        cls.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_port}"

        def check(url):  # the practice page is the one local address allowed
            if not url.startswith(cls.url):
                cls.old[1](url)
        browser._check = check

    @classmethod
    def tearDownClass(cls):
        browser.close()
        browser.PROFILE, browser._check, browser.BLOCKED_HOSTS = cls.old
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.tmp.cleanup()

    def setUp(self):
        self.page = browser.call("browser_open", {"url": self.url + "/"})

    def id(self, name):
        return int(re.search(r"\[(\d+)\] \w+ \"" + re.escape(name), self.page).group(1))

    def do(self, tool, dry=False, **a):
        return browser.call(tool, a, dry)

    def test_reads_the_page(self):
        self.assertIn("# Shop", self.page)
        self.assertIn('button "Shadow button"', self.page)
        self.assertIn("Small | Large", self.page)
        self.assertNotIn("HIDDEN TEXT", self.page)

    def test_search_box(self):
        out = self.do("browser_fill", id=self.id("Find"), text="blue shoes", submit=True)
        self.assertIn("/search?q=blue+shoes", out)
        self.assertIn("Shop", self.do("browser_back"))

    def test_private_fields_are_refused(self):
        for name in ("Password", "Card number", "Login code"):
            with self.assertRaisesRegex(ToolError, "never fills"):
                self.do("browser_fill", dry=True, id=self.id(name), text="1234")

    def test_menu_and_checkbox(self):
        self.assertIn('now shows "Large"', self.do("browser_fill", id=self.id("Size"), text="large"))
        with self.assertRaisesRegex(ToolError, "Small | Large"):
            self.do("browser_fill", id=self.id("Size"), text="huge")
        self.assertRegex(self.do("browser_click", id=self.id("Gift wrap")), r'"Gift wrap" \(on\)')

    def test_preview_shows_the_real_button_and_flags_orders(self):
        pre = self.do("browser_click", dry=True, id=self.id("Place order"))
        self.assertIn("Place order", pre["preview"])
        self.assertTrue(pre["risky"])
        self.assertFalse(self.do("browser_click", dry=True, id=self.id("Second page"))["risky"])
        with self.assertRaisesRegex(ToolError, "is button"):
            self.do("browser_click", dry=True, id=self.id("Place order"), expect="Second page")

    def test_new_tab_then_back(self):
        self.assertIn("You are at /two", self.do("browser_click", id=self.id("Second page")))
        self.assertIn("# Shop", self.do("browser_back"))

    def test_popup_is_dismissed_and_reported(self):
        self.assertIn("Hello there", self.do("browser_click", id=self.id("Pop up")))

    def test_gone_element(self):
        i = self.id("Vanish")
        browser._browser.js(f"void window.__qwen.els[{i}].remove()")
        with self.assertRaisesRegex(ToolError, "is gone"):
            self.do("browser_click", id=i)

    def test_local_addresses_never_open(self):
        for u in ("http://localhost:8766", "http://127.0.0.1:1/", "http://192.168.0.1", "file:///etc/passwd", "javascript:alert(1)"):
            with self.assertRaises(ToolError, msg=u):
                self.do("browser_open", url=u)
        with self.assertRaises(ToolError):
            self.do("browser_click", id=self.id("Inside address"))

    def test_browser_itself_blocks_local_addresses(self):
        browser.close()
        browser.BLOCKED_HOSTS = self.old[2]
        try:
            with self.assertRaisesRegex(ToolError, "NAME_NOT_RESOLVED"):
                self.do("browser_open", url=self.url + "/")
        finally:
            browser.close()
            browser.BLOCKED_HOSTS = ()

    def test_long_pages_come_in_parts(self):
        p1 = self.do("browser_open", url=self.url + "/long")
        self.assertLess(len(p1), 12000)
        self.assertIn("part 1 of", p1)
        self.assertNotIn("Line number 1999 ", p1)
        self.assertIn("Line number 1999 ", self.do("browser_read", find="1999"))

    def test_screenshot(self):
        self.assertGreater(len(self.do("browser_screenshot")["image"]), 1000)

    def test_restarts_after_the_window_is_closed(self):
        browser._browser.proc.kill()
        browser._browser.proc.wait()
        self.assertIn("# Shop", self.do("browser_open", url=self.url + "/"))


if __name__ == "__main__":
    unittest.main()
