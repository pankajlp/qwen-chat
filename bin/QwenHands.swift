// Qwen Hands: the small helper that lets Qwen Chat see the screen and use apps.
//
// It is its own app (bin/QwenHands.app), so the macOS permissions it needs —
// Accessibility (to read and press buttons, type) and Screen Recording (screenshots) —
// are granted to it alone, not to Python in general. AppleScript for Reminders,
// Calendar and Notes runs here too, so those permissions are also Qwen Hands'.
//
// The server starts it through LaunchServices for each action:
//   open -n -g -j -W bin/QwenHands.app --args <result.json> <command> '<json args>'
// and reads the result file. Commands: check, apps, ui, press, set_value, click, type,
// key, scroll, menu, screenshot, applescript, events, add_event, reminders, add_reminder.
//
// Build: bin/build-hands.sh
import AppKit
import ApplicationServices
import EventKit
import Foundation

var output: [String: Any] = [:]
let argv = CommandLine.arguments
guard argv.count >= 3 else { exit(2) }
let outPath = argv[1], command = argv[2]
let args: [String: Any] = argv.count > 3
    ? ((try? JSONSerialization.jsonObject(with: Data(argv[3].utf8))) as? [String: Any] ?? [:]) : [:]

func finish(_ obj: [String: Any]) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"error\":\"could not encode result\"}".utf8)
    try? data.write(to: URL(fileURLWithPath: outPath))
    exit(0)
}
func fail(_ msg: String) -> Never { finish(["error": msg]) }

func trusted(prompt: Bool) -> Bool {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
    return AXIsProcessTrustedWithOptions(opts)
}
func needAX() { if !trusted(prompt: false) { fail("Qwen Hands needs Accessibility permission: System Settings → Privacy & Security → Accessibility → turn on Qwen Hands.") } }

// ---------- accessibility helpers ----------
func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String {
    guard let v = attr(el, name) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}
func frame(_ el: AXUIElement) -> CGRect? {
    guard let p = attr(el, kAXPositionAttribute), let s = attr(el, kAXSizeAttribute) else { return nil }
    var pt = CGPoint.zero, sz = CGSize.zero
    AXValueGetValue(p as! AXValue, .cgPoint, &pt)
    AXValueGetValue(s as! AXValue, .cgSize, &sz)
    return CGRect(origin: pt, size: sz)
}
func children(_ el: AXUIElement) -> [AXUIElement] { (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] }

let ACTIONABLE: Set<String> = ["AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField", "AXCheckBox",
    "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXComboBox", "AXLink", "AXTab", "AXSlider", "AXIncrementor",
    "AXDisclosureTriangle", "AXCell", "AXRow", "AXMenuItem", "AXSegmentedControl", "AXColorWell", "AXDateField"]
let READABLE: Set<String> = ["AXStaticText", "AXHeading", "AXImage"]

struct Item { let el: AXUIElement; let role: String; let label: String; let value: String; let rect: CGRect; let enabled: Bool }

func label(_ el: AXUIElement) -> String {
    for a in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute] {
        let s = str(el, a).trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { return s }
    }
    // A button's text often lives in a child static text
    for c in children(el).prefix(3) where str(c, kAXRoleAttribute) == "AXStaticText" {
        let s = str(c, kAXValueAttribute).trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { return s }
    }
    return ""
}

// Walk the front window (deterministic order, so an id means the same element next time)
func collect(_ app: NSRunningApplication, max: Int = 300) -> (window: String, items: [Item]) {
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)  // Chrome/Electron
    AXUIElementSetAttributeValue(ax, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    var roots: [AXUIElement] = []
    if let w = attr(ax, kAXFocusedWindowAttribute) { roots.append(w as! AXUIElement) }
    else if let ws = attr(ax, kAXWindowsAttribute) as? [AXUIElement], let w = ws.first { roots.append(w) }
    // Sheets and dialogs sit inside the window; open menus and popovers sit on the app
    let title = roots.first.map { str($0, kAXTitleAttribute) } ?? ""
    var items: [Item] = [], visited = 0
    func walk(_ el: AXUIElement, _ depth: Int) {
        if items.count >= max || visited > 6000 || depth > 40 { return }
        visited += 1
        let role = str(el, kAXRoleAttribute)
        if ACTIONABLE.contains(role) || READABLE.contains(role) {
            if let r = frame(el), r.width > 1, r.height > 1 {
                var value = role == "AXSecureTextField" ? "" : str(el, kAXValueAttribute)
                if value.count > 160 { value = String(value.prefix(160)) + "…" }
                let l = label(el)
                let enabled = (attr(el, kAXEnabledAttribute) as? Bool) ?? true
                if !(READABLE.contains(role) && l.isEmpty && value.isEmpty) && !(role == "AXRow" && l.isEmpty) {
                    items.append(Item(el: el, role: role, label: l, value: value, rect: r, enabled: enabled))
                }
            }
            if role == "AXStaticText" || role == "AXImage" { return }
        }
        for c in children(el) { walk(c, depth + 1) }
    }
    for r in roots { walk(r, 0) }
    return (title, items)
}

func findApp(_ name: String?) -> NSRunningApplication? {
    guard let name = name, !name.isEmpty else { return NSWorkspace.shared.frontmostApplication }
    let n = name.lowercased()
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    return apps.first { ($0.localizedName ?? "").lowercased() == n } ?? apps.first { ($0.localizedName ?? "").lowercased().contains(n) }
}

func frontApp() -> NSRunningApplication {
    if let name = args["app"] as? String, !name.isEmpty {
        guard let a = findApp(name) else { fail("\(name) is not open. Open it first (open_app).") }
        if !a.isActive { a.activate(options: []); Thread.sleep(forTimeInterval: 0.6) }
        return a
    }
    guard let a = NSWorkspace.shared.frontmostApplication else { fail("no app is in front") }
    return a
}

func describe(_ it: Item, _ id: Int) -> [String: Any] {
    var d: [String: Any] = ["id": id, "role": String(it.role.dropFirst(2)), "label": it.label,
                            "x": Int(it.rect.midX), "y": Int(it.rect.midY), "w": Int(it.rect.width), "h": Int(it.rect.height)]
    if !it.value.isEmpty { d["value"] = it.value }
    if !it.enabled { d["disabled"] = true }
    return d
}

// Find element `id` again and check it is still the one the model saw
func element(_ app: NSRunningApplication) -> Item {
    guard let id = args["id"] as? Int else { fail("give the element id from ui_elements") }
    let items = collect(app).items
    guard id >= 0 && id < items.count else { fail("there is no element \(id) now; call ui_elements again") }
    let it = items[id]
    if let expect = args["expect"] as? String, !expect.isEmpty, it.label != expect {
        fail("the screen changed: element \(id) is now \"\(it.label)\" (\(it.role.dropFirst(2))), not \"\(expect)\". Call ui_elements again.")
    }
    return it
}

// ---------- input events ----------
func clickAt(_ p: CGPoint, count: Int = 1, right: Bool = false) {
    let down: CGEventType = right ? .rightMouseDown : .leftMouseDown, up: CGEventType = right ? .rightMouseUp : .leftMouseUp
    let button: CGMouseButton = right ? .right : .left
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: button)?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.05)
    for n in 1...max(1, count) {
        let d = CGEvent(mouseEventSource: nil, mouseType: down, mouseCursorPosition: p, mouseButton: button)
        let u = CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: p, mouseButton: button)
        d?.setIntegerValueField(.mouseEventClickState, value: Int64(n)); u?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        d?.post(tap: .cghidEventTap); Thread.sleep(forTimeInterval: 0.03); u?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.08)
    }
}

func typeText(_ text: String) {
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let chunk = Array(units[i..<min(i + 16, units.count)])
        if chunk.count == 1 && (chunk[0] == 10 || chunk[0] == 13) { pressKey(36, []); i += 1; continue }
        // Newlines inside a chunk would be typed literally; send them as Return
        if let nl = chunk.firstIndex(where: { $0 == 10 || $0 == 13 }), nl > 0 {
            post(Array(chunk[0..<nl])); i += nl; continue
        } else if let nl = chunk.firstIndex(where: { $0 == 10 || $0 == 13 }), nl == 0 {
            pressKey(36, []); i += 1; continue
        }
        post(chunk); i += chunk.count
    }
    func post(_ u: [UniChar]) {
        var u = u
        let d = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true), up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
        d?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u); up?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
        d?.post(tap: .cghidEventTap); up?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.02)
    }
}

let KEYS: [String: CGKeyCode] = [
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "forwarddelete": 117, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
    "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
    "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38,
    "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
]
func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags) {
    let d = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true), u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    d?.flags = flags; u?.flags = flags
    d?.post(tap: .cghidEventTap); Thread.sleep(forTimeInterval: 0.03); u?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.05)
}


// ---------- Calendar and Reminders (EventKit) ----------
let store = EKEventStore()
func access(_ type: EKEntityType) -> Bool {
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    let done: (Bool, Error?) -> Void = { granted, _ in ok = granted; sem.signal() }
    if type == .event { store.requestFullAccessToEvents(completion: done) } else { store.requestFullAccessToReminders(completion: done) }
    while sem.wait(timeout: .now() + 0.05) == .timedOut { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
    return ok
}
let isoIn: (String) -> Date? = { s in
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = .current
    for fmt in ["yyyy-MM-dd HH:mm", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd"] {
        f.dateFormat = fmt
        if let d = f.date(from: s.trimmingCharacters(in: .whitespaces)) { return d }
    }
    return nil
}
func fmt(_ d: Date?, allDay: Bool = false) -> String {
    guard let d = d else { return "" }
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = allDay ? "EEE yyyy-MM-dd" : "EEE yyyy-MM-dd HH:mm"
    return f.string(from: d)
}

// ---------- commands ----------
switch command {
case "check":
    let prompt = (args["ask"] as? Bool) ?? false
    let ax = trusted(prompt: prompt)
    var screen = CGPreflightScreenCaptureAccess()
    if prompt && !screen { screen = CGRequestScreenCaptureAccess() }
    finish(["accessibility": ax, "screen": screen])

case "apps":
    let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
    let names = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap { $0.localizedName }
    finish(["front": front, "running": names])

case "ui":
    needAX()
    let app = frontApp()
    let (title, items) = collect(app, max: (args["max"] as? Int) ?? 300)
    var focused: String = ""
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    if let f = attr(ax, kAXFocusedUIElementAttribute) { focused = label(f as! AXUIElement) }
    let screen = NSScreen.main?.frame.size ?? .zero
    finish(["app": app.localizedName ?? "", "window": title, "focused": focused,
            "screen": ["w": Int(screen.width), "h": Int(screen.height)],
            "elements": items.enumerated().map { describe($1, $0) }])

case "press":
    needAX()
    let app = frontApp()
    let it = element(app)
    if !it.enabled { fail("\"\(it.label)\" is disabled right now") }
    let how = (args["how"] as? String) ?? "click"
    if how == "click" && AXUIElementPerformAction(it.el, kAXPressAction as CFString) == .success {
        finish(["done": "pressed \(it.role.dropFirst(2)) \"\(it.label)\""])
    }
    clickAt(CGPoint(x: it.rect.midX, y: it.rect.midY), count: how == "double" ? 2 : 1, right: how == "right")
    finish(["done": "\(how)-clicked \(it.role.dropFirst(2)) \"\(it.label)\" at \(Int(it.rect.midX)),\(Int(it.rect.midY))"])

case "set_value":
    needAX()
    let app = frontApp()
    let it = element(app)
    let text = (args["text"] as? String) ?? ""
    AXUIElementSetAttributeValue(it.el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if AXUIElementSetAttributeValue(it.el, kAXValueAttribute as CFString, text as CFTypeRef) == .success {
        finish(["done": "filled \(it.role.dropFirst(2)) \"\(it.label)\""])
    }
    // Some fields refuse a direct value: click into it, select all, type
    clickAt(CGPoint(x: it.rect.midX, y: it.rect.midY)); pressKey(0, .maskCommand); typeText(text)
    finish(["done": "typed into \(it.role.dropFirst(2)) \"\(it.label)\""])

case "click":
    needAX()
    guard let x = args["x"] as? Double, let y = args["y"] as? Double else { fail("give x and y in screen points") }
    let how = (args["how"] as? String) ?? "click"
    clickAt(CGPoint(x: x, y: y), count: how == "double" ? 2 : 1, right: how == "right")
    finish(["done": "\(how)-clicked at \(Int(x)),\(Int(y))"])

case "type":
    needAX()
    let text = (args["text"] as? String) ?? ""
    if text.isEmpty { fail("nothing to type") }
    if let name = args["app"] as? String, !name.isEmpty { _ = frontApp() }
    typeText(text)
    finish(["done": "typed \(text.count) characters"])

case "key":
    needAX()
    if let name = args["app"] as? String, !name.isEmpty { _ = frontApp() }
    let combo = ((args["keys"] as? String) ?? "").lowercased().replacingOccurrences(of: " ", with: "")
    var flags: CGEventFlags = []
    var key: CGKeyCode? = nil
    for part in combo.split(separator: "+").map(String.init) {
        switch part {
        case "cmd", "command", "⌘": flags.insert(.maskCommand)
        case "shift", "⇧": flags.insert(.maskShift)
        case "alt", "option", "opt", "⌥": flags.insert(.maskAlternate)
        case "ctrl", "control", "⌃": flags.insert(.maskControl)
        default:
            guard let k = KEYS[part] else { fail("unknown key \(part)") }
            key = k
        }
    }
    guard let k = key else { fail("give a key, for example cmd+s or return") }
    pressKey(k, flags)
    finish(["done": "pressed \(combo)"])

case "scroll":
    needAX()
    let dy = Int32((args["down"] as? Int) ?? 0), dx = Int32((args["right"] as? Int) ?? 0)
    if let x = args["x"] as? Double, let y = args["y"] as? Double {
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?.post(tap: .cghidEventTap)
    }
    CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: -dy * 3, wheel2: -dx * 3, wheel3: 0)?.post(tap: .cghidEventTap)
    finish(["done": "scrolled"])

case "menu":
    needAX()
    let app = frontApp()
    let path = (args["path"] as? [String]) ?? []
    if path.count < 2 { fail("give the menu path, for example [\"File\", \"Save\"]") }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    guard let bar = attr(ax, kAXMenuBarAttribute) else { fail("\(app.localizedName ?? "this app") has no menu bar") }
    var node = bar as! AXUIElement
    for (i, name) in path.enumerated() {
        var items = children(node)
        if items.count == 1, str(items[0], kAXRoleAttribute) == "AXMenu" { items = children(items[0]) }
        let want = name.lowercased().replacingOccurrences(of: "…", with: "...")
        let norm = { (s: String) in s.lowercased().replacingOccurrences(of: "…", with: "...") }
        guard let hit = items.first(where: { norm(str($0, kAXTitleAttribute)) == want })
                ?? items.first(where: { norm(str($0, kAXTitleAttribute)).hasPrefix(want) }) else {
            let names = items.map { str($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
            fail("no menu item \"\(name)\". Items here: \(names.prefix(40).joined(separator: ", "))")
        }
        if i == path.count - 1 {
            if let en = attr(hit, kAXEnabledAttribute) as? Bool, !en { fail("\"\(name)\" is greyed out right now") }
            AXUIElementPerformAction(hit, kAXPressAction as CFString)
            finish(["done": "chose \(path.joined(separator: " → "))"])
        }
        node = hit
    }

case "screenshot":
    if !CGPreflightScreenCaptureAccess() { fail("Qwen Hands needs Screen Recording permission: System Settings → Privacy & Security → Screen & System Audio Recording → turn on Qwen Hands.") }
    guard let file = args["file"] as? String else { fail("no file") }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-m", "-t", "png", file]
    try? p.run(); p.waitUntilExit()
    let screen = NSScreen.main?.frame.size ?? .zero
    if !FileManager.default.fileExists(atPath: file) { fail("the screenshot failed") }
    finish(["file": file, "screen": ["w": Int(screen.width), "h": Int(screen.height)],
            "front": NSWorkspace.shared.frontmostApplication?.localizedName ?? ""])

case "applescript":
    guard let src = args["source"] as? String else { fail("no script") }
    var err: NSDictionary?
    let res = NSAppleScript(source: src)?.executeAndReturnError(&err)
    if let e = err {
        let n = (e[NSAppleScript.errorNumber] as? Int) ?? 0
        let m = (e[NSAppleScript.errorMessage] as? String) ?? "AppleScript failed"
        if n == -1743 { fail("macOS blocked Qwen Hands from controlling this app. Allow it in System Settings → Privacy & Security → Automation → Qwen Hands.") }
        fail(m)
    }
    finish(["result": res?.stringValue ?? ""])

case "events":
    if !access(.event) { fail("Qwen Hands has no access to Calendar: System Settings → Privacy & Security → Calendars → Qwen Hands → Full Access.") }
    let start = (args["start"] as? String).flatMap(isoIn) ?? Calendar.current.startOfDay(for: Date())
    let days = max(1, min((args["days"] as? Int) ?? 7, 92))
    let end = Calendar.current.date(byAdding: .day, value: days, to: start)!
    let q = ((args["query"] as? String) ?? "").lowercased()
    let evs = store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil))
        .filter { q.isEmpty || ($0.title ?? "").lowercased().contains(q) || ($0.location ?? "").lowercased().contains(q) }
        .sorted { $0.startDate < $1.startDate }
    finish(["from": fmt(start), "to": fmt(end), "events": evs.prefix(200).map { e -> [String: Any] in
        var d: [String: Any] = ["title": e.title ?? "", "start": fmt(e.startDate, allDay: e.isAllDay), "end": fmt(e.endDate, allDay: e.isAllDay),
                                "calendar": e.calendar.title]
        if e.isAllDay { d["all_day"] = true }
        if let l = e.location, !l.isEmpty { d["location"] = l }
        return d }])

case "add_event":
    if !access(.event) { fail("Qwen Hands has no access to Calendar: System Settings → Privacy & Security → Calendars → Qwen Hands → Full Access.") }
    guard let title = args["title"] as? String, !title.isEmpty, let start = (args["start"] as? String).flatMap(isoIn) else { fail("give a title and a start like 2026-12-21 15:00") }
    let e = EKEvent(eventStore: store)
    e.title = title
    e.startDate = start
    let allDay = (args["start"] as? String ?? "").count <= 10
    e.isAllDay = allDay
    e.endDate = (args["end"] as? String).flatMap(isoIn) ?? start.addingTimeInterval(allDay ? 86400 : 3600)
    if let l = args["location"] as? String, !l.isEmpty { e.location = l }
    if let n = args["notes"] as? String, !n.isEmpty { e.notes = n }
    if let c = args["calendar"] as? String, !c.isEmpty {
        guard let cal = store.calendars(for: .event).first(where: { $0.title.lowercased() == c.lowercased() && $0.allowsContentModifications }) else {
            fail("no calendar called \(c). Calendars: \(store.calendars(for: .event).filter { $0.allowsContentModifications }.map { $0.title }.joined(separator: ", "))")
        }
        e.calendar = cal
    } else { e.calendar = store.defaultCalendarForNewEvents }
    do { try store.save(e, span: .thisEvent) } catch { fail("could not save: \(error.localizedDescription)") }
    finish(["done": "added \"\(title)\" on \(fmt(e.startDate, allDay: allDay)) to \(e.calendar.title)"])

case "reminders":
    if !access(.reminder) { fail("Qwen Hands has no access to Reminders: System Settings → Privacy & Security → Reminders → Qwen Hands → Full Access.") }
    let done = (args["completed"] as? Bool) ?? false
    let pred = done ? store.predicateForCompletedReminders(withCompletionDateStarting: Date().addingTimeInterval(-30 * 86400), ending: Date(), calendars: nil)
                    : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)
    var got: [EKReminder] = []
    let sem = DispatchSemaphore(value: 0)
    store.fetchReminders(matching: pred) { r in got = r ?? []; sem.signal() }
    while sem.wait(timeout: .now() + 0.05) == .timedOut { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
    let list = ((args["list"] as? String) ?? "").lowercased()
    let items = got.filter { list.isEmpty || $0.calendar.title.lowercased() == list }
        .sorted { ($0.dueDateComponents?.date ?? .distantFuture) < ($1.dueDateComponents?.date ?? .distantFuture) }
    finish(["lists": store.calendars(for: .reminder).map { $0.title }, "reminders": items.prefix(200).map { r -> [String: Any] in
        var d: [String: Any] = ["title": r.title ?? "", "list": r.calendar.title]
        if let due = r.dueDateComponents, let dd = Calendar.current.date(from: due) { d["due"] = fmt(dd, allDay: due.hour == nil) }
        if let n = r.notes, !n.isEmpty { d["notes"] = String(n.prefix(200)) }
        return d }])

case "add_reminder":
    if !access(.reminder) { fail("Qwen Hands has no access to Reminders: System Settings → Privacy & Security → Reminders → Qwen Hands → Full Access.") }
    guard let title = args["title"] as? String, !title.isEmpty else { fail("give a title") }
    let r = EKReminder(eventStore: store)
    r.title = title
    if let n = args["notes"] as? String, !n.isEmpty { r.notes = n }
    if let dueS = args["due"] as? String, !dueS.isEmpty {
        guard let due = isoIn(dueS) else { fail("due must look like 2026-12-21 or 2026-12-21 09:00") }
        var comps: Set<Calendar.Component> = [.year, .month, .day]
        if dueS.count > 10 { comps.formUnion([.hour, .minute]); r.addAlarm(EKAlarm(absoluteDate: due)) }
        r.dueDateComponents = Calendar.current.dateComponents(comps, from: due)
    }
    if let l = args["list"] as? String, !l.isEmpty {
        guard let cal = store.calendars(for: .reminder).first(where: { $0.title.lowercased() == l.lowercased() }) else {
            fail("no Reminders list called \(l). Lists: \(store.calendars(for: .reminder).map { $0.title }.joined(separator: ", "))")
        }
        r.calendar = cal
    } else { r.calendar = store.defaultCalendarForNewReminders() }
    do { try store.save(r, commit: true) } catch { fail("could not save: \(error.localizedDescription)") }
    finish(["done": "added the reminder \"\(title)\" to \(r.calendar.title)"])

default:
    fail("unknown command \(command)")
}
