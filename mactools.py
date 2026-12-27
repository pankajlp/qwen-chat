"""Your Mac mode: tools that let Qwen use the Mac itself, not just files.

Three kinds:
  * Mac actions: apps, links, reminders, calendar, notes, clipboard, notifications, Shortcuts.
  * Screen use: screenshot, list the buttons and fields of the app in front, press, fill, type, keys.
  * system_info.
Reading runs straight away; anything that changes something (adding a reminder, pressing a button,
typing) is previewed first (dry_run) and only runs after you click Allow in the app.

Screen, Calendar, Reminders and Notes go through bin/QwenHands.app, a tiny helper app, so the macOS
permissions they need belong to it alone. Only the server's own Mac listener may call these
(never the public link or other devices): see server.py.
"""
import base64
import html
import json
import os
import re
import subprocess
import tempfile
import time

import codetools
from codetools import ToolError, clip

HERE = os.path.dirname(os.path.abspath(__file__))
HANDS = os.path.join(HERE, "bin", "QwenHands.app")
SHOT_WIDTH = 1280  # screenshots are scaled to this width for the model
_last_shot = {"img_w": 0, "img_h": 0, "screen_w": 0, "screen_h": 0}


def hands(command, args=None, timeout=60):
    """Run one Qwen Hands command and return its JSON result."""
    if not os.path.isdir(HANDS):
        raise ToolError("Qwen Hands is not built yet: run bin/build-hands.sh")
    fd, out = tempfile.mkstemp(prefix="qwen-hands-", suffix=".json")
    os.close(fd)
    os.remove(out)
    try:
        # Through LaunchServices (open), so macOS treats Qwen Hands as its own app for permissions.
        # -g: don't come to the front, -j: hidden, -n: a fresh run each time
        subprocess.run(["open", "-n", "-g", "-j", "-W", HANDS, "--args", out, command, json.dumps(args or {})],
                       capture_output=True, timeout=timeout)
        end = time.time() + 5  # `open -W` sometimes returns before the result file is written
        while not os.path.exists(out) and time.time() < end:
            time.sleep(0.05)
        if not os.path.exists(out):
            raise ToolError("Qwen Hands did not answer (it may be waiting for a permission prompt on screen)")
        time.sleep(0.02)
        with open(out) as f:
            res = json.load(f)
    except subprocess.TimeoutExpired:
        # Only `open` was stopped; the helper itself would keep running and hold up the next request.
        # Its result path is unique, so this can only match this one run.
        subprocess.run(["pkill", "-f", re.escape(out)], capture_output=True)
        raise ToolError(f"Qwen Hands took longer than {timeout}s")
    finally:
        if os.path.exists(out):
            os.remove(out)
    if res.get("error"):
        raise ToolError(res["error"])
    return res


# ---------- bringing the right app to the front ----------
# Clicking "Allow" in Qwen Chat puts the browser in front, so an action meant for TextEdit would land in the
# chat page. Every screen action therefore names its app (or uses the last one Qwen looked at), brings it
# to the front, and stops if that didn't work.
_state = {"app": "", "ui": {}, "ui_app": ""}
CHAT_TITLES = re.compile(r"\bQwen Chat\b", re.I)


def front_name():
    """Name of the app in front (fast: no helper needed)."""
    try:
        asn = subprocess.run(["lsappinfo", "front"], capture_output=True, text=True, timeout=5).stdout.strip()
        out = subprocess.run(["lsappinfo", "info", "-only", "name", asn], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
    m = re.search(r'"([^"]+)"', out)
    return m.group(1) if m else ""


def _running(name):
    """Find an open app by name -> (its real name, its bundle path), or None. Exact names win over partial ones."""
    out = subprocess.run(["lsappinfo", "list"], capture_output=True, text=True, timeout=10).stdout
    apps = []
    for block in re.split(r"(?m)^\s*\d+\) ", out)[1:]:
        n, path = re.match(r'"([^"]+)"', block), re.search(r'bundle path="([^"]+)"', block)
        if n and path and 'type="Foreground"' in block:
            apps.append((n.group(1), path.group(1)))
    want = name.casefold().removesuffix(".app")
    file_name = lambda a: os.path.basename(a[1]).casefold().removesuffix(".app")
    return (next((a for a in apps if want in (a[0].casefold(), file_name(a))), None)
            or next((a for a in apps if want in a[0].casefold() or want in file_name(a)), None))


def bring_front(name):
    """Bring an open app to the front and return its name; ToolError if it isn't open or won't come forward."""
    if front_name() == "loginwindow":
        raise ToolError("the Mac's screen is locked, so apps can't be used. Ask the user to unlock it, then try again. "
                        "Files, commands and the browser_ tools still work.")
    app = _running(name)
    if not app:
        raise ToolError(f"{name} is not open. Open it first (open_app).")
    if front_name() == app[0]:
        return app[0]
    # LaunchServices can switch desktops and leave a full-screen app; the helper's own request can't
    subprocess.run(["open", app[1]], capture_output=True, timeout=20)
    end = time.time() + 6
    while time.time() < end:
        if front_name() == app[0]:
            time.sleep(0.7)  # the desktop-switch animation: windows can't be read until it ends
            return app[0]
        time.sleep(0.1)
    raise ToolError(f"couldn't bring {app[0]} to the front ({front_name() or 'another app'} is there), so nothing was done. "
                    "Something may be waiting for the user, such as a dialog.")


def _use(app):
    """The app a screen action is for: the one named, else the last one Qwen looked at."""
    name = str(app or "").strip() or _state["app"]
    if not name:
        raise ToolError("say which app this is for (app=...)")
    _state["app"] = bring_front(name)
    return _state["app"]


def _not_the_chat(app):
    """Never click or type into Qwen Chat itself (it could press its own Allow button)."""
    r = hands("ui", {"app": app, "max": 1})
    if CHAT_TITLES.search(r.get("window") or ""):
        raise ToolError(f"the front window of {app} is this Qwen Chat page, which you must not control. "
                        "For websites use the browser_ tools (browser_open, browser_read, browser_click).")


# Buttons that send, buy or delete always ask, even after "always allow clicking"
RISKY_LABEL = re.compile(r"\b(send|submit|post|publish|share|reply|buy|pay|purchase|order|checkout|subscribe|donate|transfer|"
                         r"delete|remove|erase|discard|don.t save|empty|reset|uninstall|install|sign out|log out|quit|shut down|restart|"
                         r"confirm|agree|accept|allow|authori[sz]e|approve)\b", re.I)


def osa(source, timeout=60):
    try:
        return hands("applescript", {"source": source}, timeout).get("result", "")
    except ToolError as e:
        if "took longer" in str(e):
            raise ToolError(f"The app did not answer within {timeout}s, so this may not have been done. "
                            "It may be stuck: ask the user to quit and reopen it, then check before trying again.")
        raise


def q(s):
    """Quote a string for AppleScript."""
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def permissions(ask=False):
    if not os.path.isdir(HANDS):
        return {"built": False, "accessibility": False, "screen": False}
    r = hands("check", {"ask": bool(ask)})
    return {"built": True, "accessibility": r.get("accessibility", False), "screen": r.get("screen", False)}


# ---------- screen ----------

def screenshot(_root=None, app=""):
    if app or _state["app"]:
        _use(app)  # otherwise the picture shows Qwen Chat, not the app being worked on
    fd, png = tempfile.mkstemp(prefix="qwen-shot-", suffix=".png")
    os.close(fd)
    os.remove(png)
    jpg = png[:-4] + ".jpg"
    try:
        r = hands("screenshot", {"file": png})
        subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "70", "--resampleWidth", str(SHOT_WIDTH),
                        png, "--out", jpg], capture_output=True, timeout=30)
        p = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", jpg], capture_output=True, text=True, timeout=10)
        w = int(re.search(r"pixelWidth: (\d+)", p.stdout).group(1))
        h = int(re.search(r"pixelHeight: (\d+)", p.stdout).group(1))
        with open(jpg, "rb") as f:
            b64 = base64.b64encode(f.read()).decode()
    finally:
        for x in (png, jpg):
            if os.path.exists(x):
                os.remove(x)
    sw, sh = r["screen"]["w"], r["screen"]["h"]
    _last_shot.update(app=r.get("front") or "", img_w=w, img_h=h, screen_w=sw, screen_h=sh)
    return {"result": f"Screenshot of the main screen ({w}×{h} pixels; the app in front is {r.get('front') or 'unknown'}). "
                      "It is attached to the next message. To act on it, prefer ui_elements + press_element; "
                      "click_at takes x,y on a 0-1000 scale across the screenshot (0,0 = top left, 1000,1000 = bottom right).", "image": b64}


def _fmt_ui(r, find=""):
    lines = [f"App: {r['app']}" + (f" — window \"{r['window']}\"" if r.get("window") else ""),
             f"Focused: {r['focused']}" if r.get("focused") else "", ""]
    prev, words, shown = None, str(find or "").casefold().split(), 0
    size, cut = 0, 0
    for e in r["elements"]:
        # A cell or button's own text comes back again as a StaticText right after it: skip the repeat
        if e["role"] == "StaticText" and prev and e.get("value") and e["value"] == prev.get("label"):
            prev = None
            continue
        prev = e
        if words and not all(w in f"{e['role']} {e.get('label') or ''} {e.get('value') or ''}".casefold() for w in words):
            continue
        s = f"[{e['id']}] {e['role']}"
        if e.get("label"):
            s += f" \"{e['label'][:100]}\""
        else:
            s += " (no label: use expect=\"\")"
        if e.get("value"):
            s += f" value=\"{e['value'][:120]}\""
        if e.get("disabled"):
            s += " (disabled)"
        if size > 10_000:  # the model gets at most 12,000 characters: say so rather than cut silently
            cut += 1
            continue
        shown += 1
        size += len(s) + 1
        lines.append(s)
    if words and not shown:
        lines.append(f"(nothing here matches \"{find}\"; call ui_elements without find to see everything)")
    if cut or len(r["elements"]) >= 300:
        lines.append(f"(this window has more than is shown{f': {cut} left out' if cut else ''}. Use find=\"word\" to search it, or scroll.)")
    if not r["elements"]:
        lines.append("(no buttons or fields found: the app may draw its own UI. Take a screenshot and use click_at.)")
    lines.append("\nUse press_element / fill_field with the [id] and its label as expect.")
    return "\n".join(x for x in lines if x is not None)


def ui_elements(_root=None, app="", find=""):
    if not app and not _state["app"]:
        raise ToolError("say which app to look at (app=...); running_apps lists the open ones")
    name = _use(app)
    r = hands("ui", {"app": name})
    if not r["elements"] and not r.get("window"):  # just opened, or a browser that builds its list on first use
        time.sleep(1.2)
        r = hands("ui", {"app": name})
    if CHAT_TITLES.search(r.get("window") or ""):
        raise ToolError(f"the front window of {name} is this Qwen Chat page, not a page to work in. "
                        "For websites use the browser_ tools (browser_open, browser_read, browser_click).")
    _state.update(ui={e["id"]: e for e in r["elements"]}, ui_app=name)
    if not r["elements"] and not r.get("window"):
        return f"App: {name}\n(it has no open window. Use choose_menu, for example File → New, or open_item to open a file with it.)"
    return clip(_fmt_ui(r, find), 11_800)


ROLES = {"Button", "TextField", "TextArea", "SearchField", "SecureTextField", "CheckBox", "RadioButton", "PopUpButton",
         "MenuButton", "ComboBox", "Link", "Tab", "Slider", "Cell", "Row", "MenuItem", "StaticText", "Heading", "Image"}


def _target(args):
    expect = str(args.get("expect") or "").strip().strip('"')
    m = re.fullmatch(r'(\w+) "?(.*?)"?', expect)
    if m and m.group(1) in ROLES:  # the model copied the whole line: Button "1"
        expect = m.group(2)
    if expect in ROLES or expect.startswith("AX"):
        expect = ""  # an unlabelled element: the model passed its role, which isn't a label to check
    return {"id": int(args.get("id")), "expect": expect, "app": args.get("app") or ""}


def _describe(id, expect):
    """What element `id` really is, from the last ui_elements, so the user approves the real thing."""
    try:
        e = _state["ui"].get(int(id))
    except (TypeError, ValueError):
        raise ToolError("id must be a number from ui_elements")
    if not e:
        raise ToolError(f"there is no element [{id}] in the last ui_elements; call ui_elements first")
    label = e.get("label") or ""
    want = _target({"id": id, "expect": expect})["expect"]
    if want and want != label:
        if want.casefold().strip(" .…") != label.casefold().strip(" .…"):
            raise ToolError(f"element [{id}] is {e['role']} \"{label}\", not \"{expect}\". Check the ids in ui_elements.")
    value = f" (now \"{e['value'][:60]}\")" if e.get("value") else ""
    return label, f"{e['role']} \"{label}\"{value}" if label else f"{e['role']} with no name{value}, at {e['x']},{e['y']} on screen"


def _find_again(id, app):
    """The element the user approved, as it is on screen now. Ids shift when anything appears or goes away
    (a Calculator press adds a line), so look it up again by role and name; stop if that is not certain."""
    old = _state["ui"][int(id)]
    r = hands("ui", {"app": app})
    if CHAT_TITLES.search(r.get("window") or ""):
        raise ToolError(f"the front window of {app} is this Qwen Chat page, which you must not control. For websites use the browser_ tools.")
    key = lambda e: (e["role"], e.get("label") or "")
    now = r["elements"]
    at = lambda e: (e["x"], e["y"])
    if old.get("label"):
        same = [e for e in now if key(e) == key(old)]
        if len(same) > 1:  # several with this name: only the one that has not moved
            same = [e for e in same if at(e) == at(old)]
    else:
        same = [e for e in now if key(e) == key(old) and at(e) == at(old)]
    if len(same) != 1:
        raise ToolError(f"the screen changed and {old['role']} \"{old.get('label') or ''}\" can't be found for certain. Call ui_elements again.")
    return same[0]["id"]


def press_element(_root=None, id=None, expect="", how="click", app="", dry_run=True):
    if id is None:
        raise ToolError("give the element id from ui_elements")
    how = how if how in ("click", "double", "right") else "click"
    label, what = _describe(id, expect)
    app = app or _state["ui_app"]
    if dry_run:
        verb = {"click": "Press", "double": "Double-click", "right": "Right-click"}[how]
        return {"preview": f"{verb} {what} in {app}", "summary": f"{verb} a button", "risky": bool(RISKY_LABEL.search(label))}
    app = _use(app)
    return hands("press", {"id": _find_again(id, app), "expect": label, "app": app, "how": how})["done"].replace("click-clicked", "clicked")


def fill_field(_root=None, id=None, expect="", text="", app="", dry_run=True):
    if id is None:
        raise ToolError("give the field id from ui_elements")
    label, what = _describe(id, expect)
    if _state["ui"][int(id)]["role"] == "SecureTextField":
        raise ToolError("that is a password field: ask the user to type it themselves")
    app = app or _state["ui_app"]
    if dry_run:
        return {"preview": f"Fill {what} in {app} with:\n{text}", "summary": "Fill in a field"}
    app = _use(app)
    return hands("set_value", {"id": _find_again(id, app), "expect": label, "app": app, "text": str(text)})["done"]


def click_at(_root=None, x=None, y=None, how="click", dry_run=True):
    if x is None or y is None:
        raise ToolError("give x and y from the latest screenshot")
    if not _last_shot["img_w"]:
        raise ToolError("take a screenshot first: x and y are positions in the latest screenshot")
    # Qwen's vision models point on a 0-1000 scale across the image, whatever its pixel size
    # (checked: qwen3.8 gave 0-1000 positions even when told the image was 606×454 pixels)
    x, y = min(max(float(x), 0), 1000), min(max(float(y), 0), 1000)
    sx, sy = x / 1000 * _last_shot["screen_w"], y / 1000 * _last_shot["screen_h"]
    how = how if how in ("click", "double", "right") else "click"
    app = _last_shot.get("app") or ""
    if dry_run:
        return {"preview": f"{how.capitalize()} at {int(x)},{int(y)} (of 1000) in the screenshot of {app or 'the screen'} ≈ screen point {int(sx)},{int(sy)}", "summary": "Click on the screen"}
    app = _use(app)
    _not_the_chat(app)
    return hands("click", {"x": sx, "y": sy, "how": how})["done"].replace("click-clicked", "clicked") + f" in {app}"


def type_text(_root=None, text="", app="", dry_run=True):
    if not text:
        raise ToolError("nothing to type")
    app = app or _state["app"]
    if not app:
        raise ToolError("say which app to type in (app=...)")
    if dry_run:
        return {"preview": f"In {app}:\n{text}", "summary": "Type text"}
    app = _use(app)
    _not_the_chat(app)
    return hands("type", {"text": str(text), "app": app})["done"] + f" in {app}"


def press_keys(_root=None, keys="", app="", dry_run=True):
    if not keys:
        raise ToolError("give keys, for example cmd+s or return")
    app = app or _state["app"]
    if not app:
        raise ToolError("say which app to press the keys in (app=...)")
    if dry_run:
        combo = str(keys).lower().replace(" ", "").replace("command", "cmd").replace("backspace", "delete")
        return {"preview": f"{keys}  (in {app})", "summary": "Press keys",
                "risky": "cmd" in combo and combo.rsplit("+", 1)[-1] in ("q", "w", "delete", "return", "enter")}
    app = _use(app)
    _not_the_chat(app)
    return hands("key", {"keys": str(keys), "app": app})["done"] + f" in {app}"


def scroll(_root=None, down=0, right=0, app="", dry_run=True):
    app = app or _state["app"]
    if not app:
        raise ToolError("say which app to scroll in (app=...)")
    down, right = int(down or 0), int(right or 0)
    if dry_run:
        return {"preview": f"Scroll {'down' if down >= 0 else 'up'} {abs(down)}" + (f", right {right}" if right else "") + f" in {app}", "summary": "Scroll"}
    app = _use(app)
    args = {"down": down, "right": right}
    # Scrolling goes to whatever is under the mouse, so point at the middle of the window's content first
    els = [e for e in _state["ui"].values() if e["w"] > 1 and e["h"] > 1] if _state["ui_app"] == app else []
    if els:
        xs, ys = sorted(e["x"] for e in els), sorted(e["y"] for e in els)
        args.update(x=float(xs[len(xs) // 2]), y=float(ys[len(ys) // 2]))
    return hands("scroll", args)["done"] + f" in {app}"


def choose_menu(_root=None, app="", path=None, dry_run=True):
    if isinstance(path, str):
        path = [p.strip() for p in re.split(r"\s*(?:>|→|/)\s*", path) if p.strip()]
    if not path or len(path) < 2:
        raise ToolError('give the menu path, for example ["File", "Save"]')
    path = [str(p) for p in path]
    app = app or _state["app"]
    if not app:
        raise ToolError("say which app's menu (app=...)")
    if dry_run:
        return {"preview": f"{app}: " + " → ".join(path), "summary": "Choose a menu item", "risky": bool(RISKY_LABEL.search(path[-1]))}
    app = _use(app)
    return hands("menu", {"app": app, "path": [str(p) for p in path]})["done"]


# ---------- Mac actions ----------

def open_app(_root=None, name=""):
    name = str(name or "").strip()
    if not name or "/" in name:
        raise ToolError("give an app name, for example Notes")
    p = subprocess.run(["open", "-a", name], capture_output=True, text=True, timeout=30)
    if p.returncode:
        raise ToolError(f"couldn't open {name}: {p.stderr.strip() or 'no such app'}")
    end = time.time() + 10  # a cold start can take a while
    while not _running(name) and time.time() < end:
        time.sleep(0.2)
    if not _running(name):
        return f"Asked macOS to open {name}, but it hasn't appeared yet. Check with running_apps."
    _state["app"] = bring_front(name)
    return f"Opened {_state['app']} (it is now in front)"


def open_item(_root=None, target="", app="", dry_run=True):
    target = str(target or "").strip()
    if re.match(r"^https?://", target):
        what = target
    else:
        what = codetools.resolve(codetools.HOME, target)
        if not os.path.exists(what):
            raise ToolError(f"not found: {target}")
    if dry_run:
        return {"preview": f"Open {what}" + (f" with {app}" if app else ""), "summary": "Open a file or link"}
    cmd = ["open"] + (["-a", app] if app else []) + [what]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if p.returncode:
        raise ToolError(p.stderr.strip() or "couldn't open it")
    time.sleep(1.0)
    front = front_name()
    if front:
        _state["app"] = front
    return f"Opened {target}" + (f" in {front}" if front else "")


def running_apps(_root=None):
    r = hands("apps")
    return f"In front: {r['front']}\nOpen apps: {', '.join(r['running'])}"


def mac_calendar(_root=None, start="", days=7, query=""):
    r = hands("events", {"start": start or "", "days": int(days or 7), "query": query or ""})
    if not r["events"]:
        return f"No events from {r['from']} to {r['to']}" + (f" matching {query}" if query else "")
    return f"Events {r['from']} → {r['to']}:\n" + "\n".join(
        f"- {e['start']}{'' if e.get('all_day') else ' – ' + e['end'][-5:]}  {e['title']}"
        + (f"  @ {e['location']}" if e.get("location") else "") + f"  [{e['calendar']}]" for e in r["events"])


def mac_calendar_add(_root=None, title="", start="", end="", location="", notes="", calendar="", dry_run=True):
    if not title or not start:
        raise ToolError("give a title and a start like 2026-12-21 15:00 (or just a date for all day)")
    if dry_run:
        return {"preview": f"{title}\n{start}{' → ' + end if end else ''}" + (f"\n@ {location}" if location else "")
                + f"\nCalendar: {calendar or 'your default one'}" + (f"\n{notes}" if notes else ""), "summary": "Add a calendar event"}
    return hands("add_event", {"title": title, "start": start, "end": end, "location": location, "notes": notes, "calendar": calendar})["done"]


def reminders_list(_root=None, list="", completed=False):
    r = hands("reminders", {"list": list or "", "completed": bool(completed)})
    if not r["reminders"]:
        return f"No {'completed' if completed else 'open'} reminders" + (f" in {list}" if list else "") + f". Lists: {', '.join(r['lists'])}"
    return "\n".join(f"- {x['title']}" + (f" (due {x['due']})" if x.get("due") else "") + f"  [{x['list']}]"
                     + (f" — {x['notes']}" if x.get("notes") else "") for x in r["reminders"]) + f"\nLists: {', '.join(r['lists'])}"


def reminder_add(_root=None, title="", due="", list="", notes="", dry_run=True):
    if not title:
        raise ToolError("give the reminder's title")
    if dry_run:
        return {"preview": title + (f"\nDue {due}" if due else "") + f"\nList: {list or 'your default one'}" + (f"\n{notes}" if notes else ""),
                "summary": "Add a reminder"}
    return hands("add_reminder", {"title": title, "due": due, "list": list, "notes": notes})["done"]


def _note_text(body):
    t = re.sub(r"<(br|/div|/p|/h\d|/li)[^>]*>", "\n", body or "", flags=re.I)
    return html.unescape(re.sub(r"<[^>]+>", "", t)).strip()


def notes_search(_root=None, query=""):
    query = str(query or "").strip()
    found = osa(f'''tell application "Notes"
  set out to ""
  set hits to (notes whose name contains {q(query)})
  if (count of hits) < 20 then set hits to hits & (notes whose plaintext contains {q(query)})
  set seen to {{}}
  repeat with n in hits
    set i to id of n
    if seen does not contain i and (count of seen) < 30 then
      set end of seen to i
      set out to out & i & tab & (name of n) & tab & ((modification date of n) as «class isot» as string) & linefeed
    end if
  end repeat
  return out
end tell''' if query else '''tell application "Notes"
  set out to ""
  set ns to notes
  repeat with k from 1 to (count of ns)
    if k > 30 then exit repeat
    set n to item k of ns
    set out to out & (id of n) & tab & (name of n) & tab & ((modification date of n) as «class isot» as string) & linefeed
  end repeat
  return out
end tell''', timeout=90)
    rows = [r.split("\t") for r in found.splitlines() if r.strip()]
    if not rows:
        return "No notes found" + (f" for {query}" if query else "")
    lines = []
    for r in rows:
        nid, name, when = (r + ["", "", ""])[:3]
        lines.append(f"- {name}  (edited {when[:10]})  id={nid}")
    return "\n".join(lines) + "\nRead one with note_read(id)."


def note_read(_root=None, id=""):
    if not id:
        raise ToolError("give the note id from notes_search")
    body = osa(f'tell application "Notes" to get body of note id {q(id)}')
    return clip(_note_text(body), 20_000) or "(empty note)"


def note_add(_root=None, title="", text="", folder="", dry_run=True):
    if not title:
        raise ToolError("give the note a title")
    if dry_run:
        return {"preview": f"{title}\n\n{text}" + (f"\n\nFolder: {folder}" if folder else ""), "summary": "Add a note"}
    body = "<h1>" + html.escape(title) + "</h1>" + "".join(f"<div>{html.escape(line) or '<br>'}</div>" for line in str(text).splitlines())
    where = f" at folder {q(folder)}" if folder else ""
    osa(f'tell application "Notes" to make new note{where} with properties {{body:{q(body)}}}')
    return f"Added the note \"{title}\"" + (f" in {folder}" if folder else "")


def clipboard_read(_root=None):
    p = subprocess.run(["pbpaste"], capture_output=True, text=True, timeout=10, errors="replace")
    return clip(p.stdout, 20_000) or "(the clipboard has no text)"


def clipboard_write(_root=None, text="", dry_run=True):
    if dry_run:
        return {"preview": str(text), "summary": "Copy to the clipboard"}
    subprocess.run(["pbcopy"], input=str(text), text=True, timeout=10)
    return f"Copied {len(str(text))} characters to the clipboard"


def notify(_root=None, title="Qwen", message=""):
    osa(f"display notification {q(message)} with title {q(title or 'Qwen')}")
    return "Notification shown"


def shortcuts_list(_root=None):
    p = subprocess.run(["shortcuts", "list"], capture_output=True, text=True, timeout=30)
    return p.stdout.strip() or "(no shortcuts)"


def run_shortcut(_root=None, name="", input="", dry_run=True):
    if not name:
        raise ToolError("give the shortcut's name")
    if dry_run:
        return {"preview": name + (f"\ninput: {input}" if input else ""), "summary": "Run a shortcut"}
    with tempfile.TemporaryDirectory() as d:
        cmd = ["shortcuts", "run", str(name), "--output-path", os.path.join(d, "out")]
        if input:
            inp = os.path.join(d, "in.txt")
            with open(inp, "w") as f:
                f.write(str(input))
            cmd += ["--input-path", inp]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=300, errors="replace")
        if p.returncode:
            raise ToolError(p.stderr.strip() or f"the shortcut {name} failed")
        out = ""
        if os.path.exists(os.path.join(d, "out")):
            with open(os.path.join(d, "out"), "rb") as f:
                out = f.read(20000).decode("utf-8", "replace")
    return f"Ran {name}" + (f"\nOutput:\n{out}" if out.strip() else "")


def system_info(_root=None):
    out = []
    p = subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True, timeout=10)
    m = re.search(r"(\d+)%;\s*([^;]+)", p.stdout)
    out.append(f"Battery: {m.group(1)}% ({m.group(2).strip()})" if m else "Battery: none (desktop Mac)")
    st = os.statvfs(os.path.expanduser("~"))
    out.append(f"Disk: {st.f_bavail * st.f_frsize / 1e9:.0f} GB free of {st.f_blocks * st.f_frsize / 1e9:.0f} GB")
    p = subprocess.run(["sw_vers", "-productVersion"], capture_output=True, text=True, timeout=10)
    out.append(f"macOS {p.stdout.strip()}")
    try:
        r = hands("apps", timeout=15)
        out.append(f"App in front: {r['front']}; open apps: {', '.join(r['running'])}")
    except ToolError:
        pass
    out.append("Time: " + time.strftime("%A %Y-%m-%d %H:%M %Z"))
    return "\n".join(out)


TOOLS = {
    "screenshot": screenshot, "ui_elements": ui_elements, "press_element": press_element, "fill_field": fill_field,
    "click_at": click_at, "type_text": type_text, "press_keys": press_keys, "scroll": scroll, "choose_menu": choose_menu,
    "open_app": open_app, "open_item": open_item, "running_apps": running_apps,
    "mac_calendar": mac_calendar, "mac_calendar_add": mac_calendar_add,
    "reminders_list": reminders_list, "reminder_add": reminder_add,
    "notes_search": notes_search, "note_read": note_read, "note_add": note_add,
    "clipboard_read": clipboard_read, "clipboard_write": clipboard_write, "notify": notify,
    "shortcuts_list": shortcuts_list, "run_shortcut": run_shortcut, "system_info": system_info,
}
SCREEN = {"press_element", "fill_field", "click_at", "type_text", "press_keys", "scroll", "choose_menu"}
NEEDS_APPROVAL = SCREEN | {"open_item", "mac_calendar_add", "reminder_add", "note_add", "clipboard_write", "run_shortcut"}


def call(name, args, dry_run=True):
    fn = TOOLS.get(name)
    if not fn:
        raise ToolError(f"unknown tool {name}")
    args = dict(args or {})
    if name in NEEDS_APPROVAL:
        args["dry_run"] = dry_run
    else:
        args.pop("dry_run", None)
    try:
        return fn(None, **args)
    except TypeError as e:
        raise ToolError(f"bad arguments for {name}: {e}")
    except (OSError, subprocess.SubprocessError, KeyError, ValueError) as e:
        raise ToolError(str(e) or e.__class__.__name__)
