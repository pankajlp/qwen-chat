"""Apple's on-device model in the menu: translation, errors, and who may use it.

A stand-in `fm` command and a stand-in Ollama are used, so neither the real model nor Ollama is touched.
Run from the qwen-chat folder:  python3 -m unittest tests/test_apple.py
"""
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [ROOT, os.path.join(ROOT, "tests")]
import apple  # noqa: E402
from test_server import free_port, req  # noqa: E402

OWNER = "owner@example.com"
FAKE_FM = r'''#!%s
import http.server, json, os, socketserver, sys
a, here = sys.argv[1:], os.path.dirname(os.path.abspath(__file__))
if a[:2] == ["license", "--status"]: sys.exit(69 if os.path.exists(here + "/not-agreed") else 0)
if a[0] == "models": print("  \x1b[1m\u2713 system\x1b[0m (AFM)\n  \u2717 pcc"); sys.exit()
open(here + "/pid", "w").write(str(os.getpid()))
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def address_string(self): return "x"
    def out(self, status, text):
        self.send_response(status); self.end_headers(); self.wfile.write(text.encode())
    def do_GET(self): self.out(200, "{}")
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        json.dump(body, open(here + "/seen.json", "w"))
        ask = str(body["messages"][-1]["content"])
        if "LONG" in ask: return self.out(500, json.dumps({"error": {"message": "The session's transcript exceeded the model's context size."}}))
        ev = lambda d: "data: " + json.dumps(d) + "\n\n"
        s = ev({"choices": [{"delta": {"role": "assistant"}}]}) + ev({"choices": [{"delta": {"content": "Hel"}}]})
        if "BLOCK" in ask: s += "event: error\n" + ev({"error": {"message": "The model's safety guardrails were triggered."}})
        else: s += ev({"choices": [{"delta": {"content": "lo"}}]}) + ev({"choices": [{"delta": {}, "finish_reason": "stop"}]}) + ev({"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 2}}) + "data: [DONE]\n\n"
        self.out(200, s)
class S(socketserver.ThreadingMixIn, socketserver.UnixStreamServer): daemon_threads = True
S(a[a.index("--socket") + 1], H).serve_forever()
''' % sys.executable


class FakeOllama(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, status, obj):
        self.send_response(status)
        self.end_headers()
        self.wfile.write(json.dumps(obj).encode())

    def do_GET(self):
        self._send(200, {"models": [{"name": "x/qwen-uncensored:latest"}, {"name": "dolphin3-mistral:24b"}, {"name": "qwen3:14b"}]})

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self._send(404, {"error": "asked Ollama"})


class AppleModel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="qc-apple-")
        cls.fm = os.path.join(cls.dir, "fm")
        with open(cls.fm, "w") as f:
            f.write(FAKE_FM)
        os.chmod(cls.fm, 0o755)
        cls.ollama = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeOllama)
        threading.Thread(target=cls.ollama.serve_forever, daemon=True).start()
        cls.port, cls.pub, cls.own = free_port(), free_port(), free_port()
        cls.proc = cls.launch(cls.port, PUBLIC_PORT=str(cls.pub), OWNER_PORT=str(cls.own), OWNER_LOGIN=OWNER)

    @classmethod
    def launch(cls, port, **extra):
        env = dict(os.environ, HOME=cls.dir, PORT=str(port), FM_BIN=cls.fm, VOICE_PYTHON="/usr/bin/false",
                   OLLAMA_HOST=f"http://127.0.0.1:{cls.ollama.server_port}")
        for k in ("PUBLIC_PORT", "OWNER_PORT", "OWNER_LOGIN"):
            env.pop(k, None)
        proc = subprocess.Popen([sys.executable, "server.py", "--no-browser"], cwd=ROOT, env=dict(env, **extra),
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                if req(port, "/")[0] == 200:
                    break
            except OSError:
                time.sleep(0.1)
        return proc

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(5)
        cls.ollama.shutdown()
        cls.ollama.server_close()

    def chat(self, text="hi", port=None, headers=None, **body):
        body = {"model": apple.NAME, "messages": [{"role": "user", "content": text}], **body}
        return req(port or self.port, "/api/chat", "POST", body, headers)

    def seen(self):
        with open(os.path.join(self.dir, "seen.json")) as f:
            return json.load(f)

    def names(self, port, headers=None):
        return [m["name"] for m in json.loads(req(port, "/api/tags", headers=headers)[1])["models"]]

    def test_listed_after_the_other_models(self):
        self.assertEqual(self.names(self.port), ["x/qwen-uncensored:latest", "dolphin3-mistral:24b", "qwen3:14b", apple.NAME])
        show = json.loads(req(self.port, "/api/show", "POST", {"model": apple.NAME})[1])
        self.assertEqual(show["capabilities"], ["completion", "vision"])
        self.assertEqual(show["model_info"]["apple.context_length"], 8192)

    def test_only_for_the_app_on_this_mac(self):
        me = {"Tailscale-User-Login": OWNER}
        self.assertEqual(self.names(self.pub), ["qwen3:14b"])
        self.assertNotIn(apple.NAME, self.names(self.own, me))
        self.assertEqual(self.chat(port=self.pub)[0], 404)
        self.assertEqual(self.chat(port=self.own, headers=me)[0], 404)
        self.assertEqual(self.chat(headers={"Host": "evil.example"})[0], 404)

    def test_uncensored_models_are_kept_off_the_public_link(self):
        name = "x/qwen-uncensored:latest"
        self.assertEqual(self.names(self.pub), ["qwen3:14b"])
        self.assertIn(name, self.names(self.own, {"Tailscale-User-Login": OWNER}))
        for path in ("/api/chat", "/api/show"):
            for body in ({"model": name}, {"Model": name.upper()}, {"name": name}, {"model": "qwen3:14b", "MODEL": name}):
                status, text = req(self.pub, path, "POST", body)
                self.assertEqual((status, "asked Ollama" in text), (404, False), (path, body))
            self.assertIn("asked Ollama", req(self.pub, path, "POST", {"model": "qwen3:14b"})[1])
            self.assertIn("asked Ollama", req(self.port, path, "POST", {"model": name})[1])

    def test_streamed_reply(self):
        status, text = self.chat(stream=True)
        lines = [json.loads(x) for x in text.splitlines()]
        self.assertEqual(status, 200)
        self.assertEqual("".join(x["message"]["content"] for x in lines), "Hello")
        self.assertEqual((lines[-1]["done"], lines[-1]["done_reason"], lines[-1]["eval_count"]), (True, "stop", 2))

    def test_whole_reply(self):
        j = json.loads(self.chat(stream=False)[1])
        self.assertEqual((j["message"]["content"], j["done"]), ("Hello", True))

    def test_request_is_translated_and_stays_on_the_mac(self):
        schema = {"type": "object", "properties": {"a": {"type": "string"}}}
        self.chat(format=schema, think=True, options={"temperature": 0, "num_predict": 50, "num_ctx": 8192}, messages=[
            {"role": "system", "content": "s"}, {"role": "tool", "content": "t"}, {"role": "user", "content": "look", "images": ["/9j/AAA"]}])
        s = self.seen()
        self.assertEqual((s["model"], s["temperature"], s["max_completion_tokens"]), ("system", 0, 50))
        self.assertEqual(s["response_format"]["json_schema"]["schema"], schema)
        self.assertEqual([m["role"] for m in s["messages"]], ["system", "user", "user"])
        self.assertEqual(s["messages"][2]["content"][1]["image_url"]["url"], "data:image/jpeg;base64,/9j/AAA")

    def test_errors_are_explained(self):
        status, text = self.chat("LONG", stream=True)
        self.assertEqual(status, 502)
        self.assertIn("too long for Apple's model", json.loads(text)["error"])
        last = json.loads(self.chat("BLOCK", stream=True)[1].splitlines()[-1])
        self.assertIn("safety filter", last["error"])
        self.assertIn("safety filter", json.loads(self.chat("BLOCK", stream=False)[1])["error"])

    def test_other_models_still_go_to_ollama(self):
        self.assertEqual(req(self.port, "/api/chat", "POST", {"model": "qwen3:14b"})[0], 404)

    def test_not_listed_until_the_terms_are_accepted(self):
        flag, port = os.path.join(self.dir, "not-agreed"), free_port()
        open(flag, "w").close()
        try:
            proc = self.launch(port)
            self.assertNotIn(apple.NAME, self.names(port))
        finally:
            os.unlink(flag)
            proc.terminate()
            proc.wait(5)

    def test_model_stops_with_the_app(self):
        port = free_port()
        proc = self.launch(port)
        self.assertEqual(self.chat(port=port)[0], 200)
        with open(os.path.join(self.dir, "pid")) as f:
            pid = int(f.read())
        proc.terminate()
        proc.wait(5)
        for _ in range(30):
            if subprocess.run(["kill", "-0", str(pid)], capture_output=True).returncode:
                return
            time.sleep(0.1)
        self.fail("the model kept running")


class SteadyContext(unittest.TestCase):
    def size(self, now, model="m", text="hi", **options):
        import server
        body = json.dumps({"model": model, "messages": [{"role": "user", "content": text}], "options": options}).encode()
        return json.loads(server.steady_context(body, now))["options"].get("num_ctx")

    def test_small_requests_keep_the_loaded_size(self):
        import server
        server.CTX_USED.clear()
        self.assertIsNone(self.size(1000))                       # nothing known yet: Ollama chooses
        self.assertEqual(self.size(1000, num_ctx=4096), 8192)
        self.assertEqual(self.size(1001, num_ctx=32768), 32768)  # a longer chat may grow it
        self.assertEqual(self.size(1002, num_ctx=4096), 32768)
        self.assertEqual(self.size(1003), 32768)
        self.assertIsNone(self.size(1004, text="x" * 200000))    # might not fit: Ollama chooses
        self.assertEqual(self.size(1005, model="other", num_ctx=4096), 8192)
        self.assertEqual(self.size(9000, num_ctx=4096), 8192)    # unloaded meanwhile
        self.assertEqual(server.steady_context(b"not json"), b"not json")


if __name__ == "__main__":
    unittest.main()
