"""Apple's on-device model (macOS's `fm` command) as one more model in the menu.

`fm serve` runs on a private Unix socket, so no other program or web page can reach it by port. Requests
arrive in Ollama's format and are answered in it, so the page treats this model like any other. Only the
on-device model is ever asked for ("system"), never Apple's cloud one, and server.py offers it only to the
app on this Mac. Someone has to accept Apple's terms first, with `sudo fm license`.
"""
import atexit
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time

NAME = "apple-on-device"
CONTEXT = 8192  # tokens, for the conversation and the answer together
FM = os.environ.get("FM_BIN") or shutil.which("fm") or "/usr/bin/fm"
ERRORS = (
    (re.compile(r"exceeded the model's context", re.I),
     "This is too long for Apple's model, which can only hold about 5,000 words at once. Pick Qwen in the model menu, or start a new chat."),
    (re.compile(r"guardrail", re.I),
     "Apple's safety filter stopped this reply. It sometimes does that to harmless messages. Try other words, or pick Qwen in the model menu."),
)


class AppleError(Exception):
    pass


def _plain(msg):
    for pattern, text in ERRORS:
        if pattern.search(msg):
            return text
    return f"Apple's model: {msg}"


class _Conn(http.client.HTTPConnection):
    def __init__(self, path, timeout):
        super().__init__("localhost", timeout=timeout)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class Apple:
    def __init__(self):
        self.proc, self.dir = None, None
        self.lock = threading.Lock()
        self.checked, self.ok = 0.0, False
        atexit.register(self.stop)

    def available(self):
        """The terms are accepted and macOS has the on-device model ready. Remembered for a minute."""
        with self.lock:
            if self.checked and time.monotonic() - self.checked < 60:
                return self.ok
            self.ok = False
            try:
                if subprocess.run([FM, "license", "--status"], stdin=subprocess.DEVNULL, capture_output=True, timeout=5).returncode == 0:
                    out = subprocess.run([FM, "models"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10).stdout
                    self.ok = bool(re.search(r"✓\s*system\b", re.sub(r"\x1b\[[0-9;]*m", "", out)))
            except (OSError, subprocess.SubprocessError):
                pass  # no `fm` on this Mac
            self.checked = time.monotonic()
            return self.ok

    def _start(self):
        with self.lock:
            if self.proc and self.proc.poll() is None:
                return
            if not self.dir:
                self.dir = tempfile.mkdtemp(prefix="qc-fm-")  # readable by this user only
            sock = os.path.join(self.dir, "s")
            if os.path.exists(sock):
                os.unlink(sock)
            self.proc = subprocess.Popen([FM, "serve", "--socket", sock], stdin=subprocess.DEVNULL,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(100):
                if self.proc.poll() is not None:
                    break
                try:
                    c = _Conn(sock, 2)
                    c.request("GET", "/health")
                    ok = c.getresponse().status == 200
                    c.close()
                    if ok:
                        return
                except OSError:
                    pass
                time.sleep(0.1)
            if self.proc.poll() is None:
                self.proc.terminate()
                self.proc.wait(5)
            raise AppleError("Apple's model didn't start. Try again, or pick Qwen in the model menu.")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
        if self.dir:
            shutil.rmtree(self.dir, ignore_errors=True)

    def tag(self):
        return {"name": NAME, "model": NAME, "details": {"family": "apple"}}

    def show(self):
        return {"capabilities": ["completion", "vision"], "details": {"family": "apple"},
                "model_info": {"apple.context_length": CONTEXT}}

    def chat(self, body):
        """Yields Ollama-style chunks for an Ollama-style /api/chat request."""
        req = to_openai(body)
        self._start()
        conn = _Conn(os.path.join(self.dir, "s"), 300)
        t0, usage, reason = time.monotonic(), {}, "stop"
        try:
            conn.request("POST", "/v1/chat/completions", json.dumps(req), {"Content-Type": "application/json"})
            resp = conn.getresponse()
            if resp.status != 200:
                raise AppleError(_plain(_message(resp.read())))
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                j = json.loads(data)
                if "error" in j:
                    raise AppleError(_plain(_message(data)))
                usage = j.get("usage") or usage
                for choice in j.get("choices") or []:
                    text = (choice.get("delta") or {}).get("content")
                    if text:
                        yield {"model": NAME, "message": {"role": "assistant", "content": text}, "done": False}
                    reason = choice.get("finish_reason") or reason
        except (OSError, http.client.HTTPException, ValueError) as e:
            raise AppleError("Apple's model stopped answering. Try again.") from e
        finally:
            conn.close()  # also how Stop reaches the model
        yield {"model": NAME, "message": {"role": "assistant", "content": ""}, "done": True, "done_reason": reason,
               "prompt_eval_count": usage.get("prompt_tokens", 0), "eval_count": usage.get("completion_tokens", 0),
               "eval_duration": int((time.monotonic() - t0) * 1e9)}


def _message(raw):
    try:
        return str(json.loads(raw)["error"]["message"])
    except (ValueError, KeyError, TypeError):
        return "something went wrong"


def _image_url(b64):
    kind = {"/9j/": "jpeg", "R0lG": "gif", "UklG": "webp"}.get(b64[:4], "png")
    return f"data:image/{kind};base64,{b64}"


def to_openai(body):
    messages = []
    for m in body.get("messages") or []:
        role = m.get("role") if m.get("role") in ("system", "assistant") else "user"
        text = str(m.get("content") or "")
        if m.get("images"):
            content = [{"type": "text", "text": text}] + [
                {"type": "image_url", "image_url": {"url": _image_url(str(i))}} for i in m["images"]]
        else:
            content = text
        messages.append({"role": role, "content": content})
    out = {"model": "system", "stream": True, "stream_options": {"include_usage": True}, "messages": messages}
    opts = body.get("options") or {}
    if opts.get("temperature") is not None:
        out["temperature"] = opts["temperature"]
    if int(opts.get("num_predict") or 0) > 0:
        out["max_completion_tokens"] = int(opts["num_predict"])
    if isinstance(body.get("format"), dict):
        out["response_format"] = {"type": "json_schema", "json_schema": {"name": "reply", "schema": body["format"]}}
    return out


APPLE = Apple()
