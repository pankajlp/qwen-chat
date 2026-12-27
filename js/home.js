// The start screen (where Qwen works, things to try), the "how Qwen answers" button,
// and the two floating buttons: "needs your OK" and "go to the latest message".
// Loaded in order by index.html; all files share one global scope (classic scripts).

// ---------- Where Qwen works ----------
$('#modes').onclick = (e) => {
  const mode = e.target.closest('[data-mode]')?.dataset.mode;
  if (!mode) return;
  const root = codeRootNow(), inProject = root && root !== MAC;
  if (mode === 'chat') leaveCode();
  else if (mode === 'mac') setCodeRoot(MAC);
  else if (!inProject) setCodeRoot(NEW_PROJECT);
  els.input.focus();
};
$('#project-pick').onclick = (e) => {
  const pick = e.target.closest('[data-pick]')?.dataset.pick;
  if (pick === 'new') setCodeRoot(NEW_PROJECT);
  else if (pick === 'open') openCodeFolder();
};

// ---------- Things to try ----------
// Each one is a whole request. Clicking puts it in the message box, so you can change it before sending.
const STARTERS = {
  chat: [
    ['pencil', 'Write a short, polite email asking for a refund on an order that arrived broken'],
    ['globe', 'Plan three relaxed days in Jaipur on a small budget'],
    ['bulb', 'Explain how vaccines work to a ten-year-old'],
    ['file', 'Sum up a PDF in five points', 'Sum up this file in five points, then list anything I need to do.'],
  ],
  mac: [
    ['calendar', 'What’s on my calendar this week, and where do I have free time?'],
    ['bell', 'Remind me to call the bank tomorrow at 9'],
    ['folder', 'Find the ten biggest files in my Downloads folder and tell me what they are'],
    ['globe', 'Look up tomorrow’s weather in the browser and tell me if I need an umbrella'],
  ],
  newProject: [
    ['code', 'Build a web page that splits a restaurant bill and works out the tip'],
    ['code', 'Make a small quiz game about world capitals that I can play in the browser'],
    ['code', 'Write a script that renames photos by the date they were taken'],
  ],
  folder: [
    ['folder', 'Look around and explain what this project does and how to run it'],
    ['shield', 'Look for bugs, tell me what you find, and fix the ones I agree with'],
    ['pencil', 'Write a clear README for this project'],
  ],
};
const line = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const STARTER_ICONS = {
  ...ICONS,
  bulb: line('<path d="M9 18h6M10 21h4M12 3a6.5 6.5 0 00-3.8 11.8V16h7.6v-1.2A6.5 6.5 0 0012 3z"/>'),
  calendar: TOOL_ICONS.mac_calendar, bell: TOOL_ICONS.reminder_add, file: TOOL_ICONS.read_file,
  code: line('<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>'),
};
function renderStarters() {
  const root = codeRootNow(), kind = !root ? 'chat' : root === MAC ? 'mac' : root === NEW_PROJECT ? 'newProject' : 'folder';
  const box = $('#chips');
  if (box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  box.innerHTML = STARTERS[kind].map(([icon, label], i) => `<button type="button" class="chip" data-i="${i}">${STARTER_ICONS[icon]}<span>${esc(label)}</span></button>`).join('');
}
$('#chips').onclick = (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const [icon, label, prompt] = STARTERS[$('#chips').dataset.kind][+chip.dataset.i];
  els.input.value = prompt || label;
  autosize();
  els.input.focus();
  els.input.setSelectionRange(els.input.value.length, els.input.value.length);
  if (icon === 'file') $('#file-input').click();
};

// ---------- How Qwen answers: the button says what is on ----------
function updateToolsLabel() {
  const on = (id) => { const b = $(id); return !b.hidden && b.getAttribute('aria-pressed') === 'true'; };
  const parts = document.body.classList.contains('code-mode')
    ? [on('#think-toggle') && 'Think longer', on('#plan-toggle') && 'Plan first', on('#checker-toggle') && 'Check'].filter(Boolean)
    : [...(on('#auto-btn') ? ['Auto'] : [on('#web-btn') && 'Search', on('#verify-btn') && 'Check facts', on('#think-toggle') && 'Think longer'].filter(Boolean)),
      on('#jev-toggle') && 'Odds', on('#acct-btn') && 'Accounts'].filter(Boolean);
  const text = parts.join(', ') || 'Quick';
  if ($('#tools-label').textContent !== text) $('#tools-label').textContent = text;
}
new MutationObserver(updateToolsLabel).observe($('#tools-menu'), { subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'hidden'] });
new MutationObserver(updateToolsLabel).observe(document.body, { attributes: true, attributeFilter: ['class'] });
updateToolsLabel();

// ---------- Floating buttons ----------
// Qwen stops and waits when it needs your OK. Say so wherever you are: further up the chat,
// in another chat, or in another browser tab (the tab's title changes).
const PAGE_TITLE = document.title;
function updateFloating() {
  const card = liveRun?.div?.querySelector('.tool.ask'), here = card && liveRun.chat === current;
  const view = els.scroll.getBoundingClientRect(), at = here && (card.querySelector('.approve') || card).getBoundingClientRect();
  // Seen means you can reach its buttons, not just that its top edge shows
  const seen = here && at.top >= view.top && at.bottom <= view.bottom + 8;
  const btn = $('#waiting'), text = here ? 'Qwen needs your OK' : `Qwen needs your OK in “${liveRun?.chat?.title || ''}”`;
  btn.hidden = !card || seen;
  if (card && btn.textContent !== text) btn.textContent = text;
  document.title = card ? 'Needs your OK: Qwen Chat' : PAGE_TITLE;
  document.querySelector('.chat-item.busy')?.classList.toggle('needs-ok', !!card);
  const s = els.scroll;
  $('#to-end').hidden = !current || !!seen || s.scrollHeight - s.scrollTop - s.clientHeight < 240;
}
$('#waiting').onclick = () => {
  const run = liveRun;
  if (!run) return;
  if (run.chat !== current) openChat(run.chat.id);
  run.div.querySelector('.tool.ask .approve')?.scrollIntoView({ block: 'center' });
  updateFloating();
};
$('#to-end').onclick = () => { scrollDown(true); updateFloating(); };
els.scroll.addEventListener('scroll', updateFloating, { passive: true });
setInterval(updateFloating, 400);
