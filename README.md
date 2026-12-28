# Qwen Chat

A private chat app for local models served by [Ollama](https://ollama.com). It is one Python
server with no dependencies beyond the standard library, plus a plain HTML/JS page. Everything runs
on your own machine.

## What it does
- **Chat** with any Ollama model. It includes thinking mode, markdown and code highlighting,
  edit/regenerate with versions, and export/import.
- **Apple's built-in model** (macOS 27 with Apple Intelligence): appears in the model menu as "Apple (on this Mac)"
  once you have accepted Apple's terms with `sudo fm license`. It is small and only chats: no accounts, projects,
  fact-checks or memory learning. It is offered only to the app on this Mac, never on the public or Tailscale links.
- **Uncensored models** (names with "uncensored", "abliterated", "heretic" or "dolphin") are never the default, and are
  hidden and refused on the public link.
- **Thinking rescue:** when a thinking model runs out of its token budget before answering, the
  app asks it once more, with thinking off, to answer from the end of its own reasoning. On the
  AIME benchmark this raised a 16k-token budget from 55.0% to 73.3%. The study is in
  [answer-checker-bias](https://github.com/pankajlp/answer-checker-bias).
- **Attachments:** PDFs, Word files, images, and scanned pages through OCR with a local vision
  model, with Tesseract as a fallback.
- **Web search** before answering (DuckDuckGo), plus **Check facts**, which fact-checks the answer, and
  confidence highlights.
- **Voice input** and a hands-free **talk** mode. Speech is transcribed on the GPU with
  `mlx_whisper`, or in the browser with Whisper/ONNX as a fallback.
- **Memory:** facts the model remembers about you, stored in your browser and used in every kind of chat.
- **Earlier chats:** mention something from before and the model finds it in your saved chats and names the one it used (searched by meaning with Ollama's `nomic-embed-text` if installed, otherwise by words). Can be turned off.
- **Improve my message:** the wand in the message box rewrites a rough draft clearly, keeping your names, numbers and dates. You can undo it, and nothing is sent.
- **Plan first, check after:** in project and Your Mac chats you approve or change the plan before work starts, and a separate check looks for mistakes at the end. Both can be turned off.
- **Long chats:** the older part is kept as notes, with exact passages looked up when needed, so long chats stay within the memory of your computer.
- **Three places to work**, chosen on the start screen or under the message box: **Chat**, **Your Mac**
  and a **project folder**. When a task is done, its steps fold away and the answer stays in view.
- **Project folder** (Code mode in the source): the model can read and edit files in one project folder. Every change needs your
  approval.
- **Your Mac:** Qwen works across your home folder, apps, Calendar,
  Reminders, Notes, clipboard and Shortcuts. It can also see the screen and press buttons or type.
  - It can work on websites in its own browser window (`browser.py`): open pages, follow links,
    search, and fill in forms. That browser has a separate, empty profile, so it never sees your own
    browser's tabs or logins, and it can't reach this Mac's or your network's private addresses.
    Passwords, card numbers and codes are for you to type. It needs a Chromium-type browser.
  - Buttons that look like sending, buying, deleting or submitting ask every time.
  - It reads on its own. It asks before it changes, clicks or types anything.
  - It never deletes: things only go to the Trash.
  - Folders holding keys, passwords and logins are off limits.
  - It works on the Mac itself and from your own devices through the owner link (where it asks
    before every single action), never through the public link.
  - Using apps and the screen needs the helper app, Qwen Hands. Build it with `bin/build-hands.sh`,
    then turn it on in System Settings → Privacy & Security → Accessibility and → Screen &
    System Audio Recording.
- **Connected accounts:** Google, Microsoft and X accounts through your own OAuth app. Tokens are kept in
  the macOS Keychain and are owner-only.
- **Skills:** type `/name` to load a skill from `skills/`. See [skills/SOURCES.md](skills/SOURCES.md)
  for where each one comes from and its licence.

See [STRUCTURE.md](STRUCTURE.md) for how the code is laid out.

## Run it
```sh
ollama pull qwen3:14b          # or any model; pick it from the menu in the app
PORT=8766 python3 server.py    # then open http://localhost:8766
```
`start.command` does the same and can be double-clicked on macOS.

### Optional
| Variable | Use |
|---|---|
| `OLLAMA_HOST` | Ollama address (default `http://localhost:11434`) |
| `PUBLIC_PORT` | Also serve a **chat-only** listener (no project folders, Your Mac or accounts), for example behind Tailscale Funnel |
| `OWNER_PORT`, `OWNER_LOGIN` | Full app for your own devices behind `tailscale serve`. Tailscale's identity header must match `OWNER_LOGIN`. Never put this behind Funnel. |
| `VOICE_PYTHON` | A Python with `mlx_whisper` and `numpy`, for GPU speech-to-text |

The weights for the in-browser Whisper fallback (about 1.2 GB) are not in the repo. To get them:
```sh
./fetch-models.sh            # or: ./fetch-models.sh base
```

## Tests
```sh
./test.sh                    # server tests: security rules, connectors (a few seconds, touches nothing real)
```
For the page self-test, open `http://localhost:8766/?selftest`. It fakes the model and server,
clicks through the main features, and puts your chats back afterwards.

## Licence
MIT for the app ([LICENSE](LICENSE)). Bundled third-party files keep their own licences:
- the libraries in `vendor/` (marked, highlight.js, DOMPurify, pdf.js, mammoth, transformers.js,
  and fonts under the SIL OFL);
- the skills in `skills/` (Apache 2.0 or MIT, with the licence file kept in each folder).
