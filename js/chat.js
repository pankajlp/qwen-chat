// Sending messages and generating replies; composer, theme, custom instructions, settings, startup.
// Loaded in order by index.html; all files share one global scope (classic scripts).
// ---------- Sending ----------
async function send(text) {
  // Send pressed while you're talking, or before the final transcript is in: finish it first and
  // send the whole text once. (Sending the live preview right away let the transcript arrive later
  // and refill the box, so it got repeated in the next message.)
  if ((voice.rec || voice.finishing) && text === els.input.value) {
    voice.sendWhenDone = true;
    if (voice.rec) stopRecording(false);
    return;
  }
  text = text.trim();
  if (controller && !busyHere()) { toast(`Qwen is still answering in “${liveRun?.chat?.title || 'another chat'}”. Wait for it to finish, or open that chat and press Stop.`); return; }
  if (controller || pending.some((p) => p.loading)) return;
  if (!text && !pending.length) return;
  const files = pending.map(({ name, size, kind, mime, text, image }) => ({ name, size, kind, mime, text, image }));
  const title = text || files.map((f) => f.name).join(', ');
  if (!current) {
    current = { id: Date.now().toString(36), title: autoTitle(title), messages: [], created: Date.now() };
    chats.unshift(current);
    if (codeDraft) current.code = { root: codeDraft };
    els.empty.style.display = 'none';
  } else {
    chats = [current, ...chats.filter((c) => c.id !== current.id)];
  }
  const userMsg = { role: 'user', content: text, time: Date.now() };
  const skillName = slashSkill(text);  // "/tdd fix the parser" turns on the tdd skill for this chat
  if (skillName) userMsg.skill = skillName;
  if (files.length) userMsg.files = files;
  current.messages.push(userMsg);
  addMessage(userMsg);
  pending = []; renderPending();
  els.input.value = ''; autosize(); save(); renderList();
  await generate();
}

async function regenerate(div) {
  if (controller || !current) return;
  const m = div._msg, i = current.messages.indexOf(m);
  if (i < 0) return;
  // Stash this reply (and anything after it) as a version; the new reply becomes the next version
  const b = m.branches || [null];
  const prev = m.branches ? m.branch : 0;
  b[prev] = [stripMeta(m), ...current.messages.slice(i + 1)];
  b.push(null);
  current.messages = current.messages.slice(0, i);
  while (div.nextSibling) div.nextSibling.remove();
  div.remove();
  save();
  await generate({ branches: b, prev });
}

async function generate({ branches, prev } = {}) {
  if (current?.code) return generateCode({ branches, prev });
  if (settings.accounts && conn.tools.length && !noTools()) return generateAccounts({ branches, prev });
  const chat = current;
  const msg = { role: 'assistant', content: '', thinking: '', model: els.model.value, time: Date.now() };
  const div = addMessage({ role: 'assistant', content: '' });
  updateAssistant(div, msg, true);
  scrollDown(true);
  controller = new AbortController();
  startRun(chat, div);
  setSendState();

  const started = Date.now();
  let thinkEnd = null;
  let frame = null;
  const paint = () => { frame = null; if (current === chat && div._msg !== msg) { updateAssistant(div, msg, true); scrollDown(); } };

  // The conversation (its older part as notes if it is long), plus what Qwen should know from before
  const lastUserText = chat.messages.filter((m) => m.role === 'user').at(-1)?.content || '';
  let history = [];
  try {
    const fit = await fitChat(chat, lastUserText, controller.signal, paint, msg);
    const known = await contextNotes(chat, fit.messages, lastUserText, controller.signal, paint, msg);
    const system = [settings.shareTime !== false && dateTimeContext(), known, (settings.systemPrompt || '').trim(), fit.notes]
      .filter(Boolean).join('\n\n') + await skillsPromptPart(chat, 'chat');
    history = [...(system.trim() ? [{ role: 'system', content: system.trim() }] : []), ...fit.messages];
  } catch (err) {  // stopped, or the model could not be reached: the reply below says so
    delete msg.status;
    history = chat.messages.slice(-6).map(toApi);
  }

  // Auto: decide per message whether to search, fact-check, think, or ask a clarifying question
  const plain = chatOnly();  // these checks read the model's word scores, which a chat-only model doesn't give
  const auto = settings.auto !== false && !plain;
  let useWeb = settings.web && !(plain && settings.auto !== false), useVerify = settings.verify !== false && !plain, useThink = settings.think && !plain && !cannotThink();
  try {
    if (auto) {
      const lastAssistant = [...chat.messages].reverse().find((m) => m.role === 'assistant');
      msg.route = await autoRoute(msg, history, controller.signal, paint, { allowClarify: !(lastAssistant?.route?.clarify >= ROUTE_THRESHOLDS.clarify) });
      ({ web: useWeb, verify: useVerify, think: useThink } = routeChoices(msg.route));
      if (cannotThink()) useThink = false;
      if (msg.route.clarify >= ROUTE_THRESHOLDS.clarify) {
        useWeb = useVerify = useThink = false;
        const note = 'The user\'s latest message is ambiguous or missing key details. Instead of answering, ask one short clarifying question — offer 2 to 4 concrete options if that helps. Do not answer yet.';
        if (history[0]?.role === 'system') history[0] = { role: 'system', content: history[0].content + '\n\n' + note };
        else history.unshift({ role: 'system', content: note });
      }
    }
    if (useWeb) {
      const context = await webContext(msg, history, controller.signal, paint, auto);
      if (context) {
        if (history[0]?.role === 'system') history[0] = { role: 'system', content: history[0].content + '\n\n' + context };
        else history.unshift({ role: 'system', content: context });
      }
      delete msg.status;
      paint();
    }
    if (settings.jev && !plain && await runJev(msg, history, controller.signal, paint)) throw JEV_DONE;
    const options = useThink ? thinkOptions(history) : { num_ctx: contextSize(history) };
    const last = await streamChat({ model: els.model.value, messages: history, stream: true, think: useThink, options }, controller.signal, (data) => {
      if (data.message?.thinking) msg.thinking += data.message.thinking;
      if (data.message?.content) {
        if (msg.thinking && !thinkEnd) { thinkEnd = Date.now(); msg.thinkSecs = Math.max(1, Math.round((thinkEnd - started) / 1000)); }
        msg.content = dropThinkTag(msg.content + data.message.content);
      }
      if (data.done && data.eval_count && data.eval_duration) msg.tps = (data.eval_count / (data.eval_duration / 1e9)).toFixed(1);
      if (!frame) frame = requestAnimationFrame(paint);
    });
    // Rescue: thinking used up its budget before any answer. Show the model the end of its own reasoning and
    // ask it to commit (thinking off). On the AIME benchmark this turned 6 of 13 cut-off answers into right ones.
    if (useThink && last?.done_reason === 'length' && !msg.content.trim() && msg.thinking.trim()) {
      msg.thinkSecs = Math.max(1, Math.round((Date.now() - started) / 1000));
      msg.rescued = true;
      paint();
      await streamChat({ model: els.model.value, messages: rescueMessages(history, msg.thinking), stream: true, think: false,
                         options: { num_ctx: 16384, num_predict: RESCUE_TOKENS } }, controller.signal, (data) => {
        if (data.message?.content) msg.content += data.message.content;
        if (!frame) frame = requestAnimationFrame(paint);
      });
    }
  } catch (err) {
    if (err !== JEV_DONE && err.name !== 'AbortError') msg.error = err.message;
  }
  if (frame) cancelAnimationFrame(frame);
  if (useVerify && !msg.error && !msg.jev && msg.content.trim() && !controller.signal.aborted) {
    try {
      const cs = await consistencyCheck(msg, history, controller.signal, paint);
      if (cs) msg.consistency = cs;
      await verifyAnswer(msg, history, controller.signal, paint, { web: useWeb });
    } catch (err) {
      if (msg.draft) { msg.content = msg.draft; delete msg.draft; delete msg.revised; }  // keep the full draft
      if (err.name !== 'AbortError') msg.verifyError = err.message;
    }
    delete msg.verifyStatus;
  }
  if (msg.thinking && !msg.thinkSecs) msg.thinkSecs = Math.max(1, Math.round((Date.now() - started) / 1000));
  if (!msg.content && !msg.error) msg.content = '*(stopped)*';
  msg.content = endThinkTag(msg.content);
  if (!msg.thinking) delete msg.thinking;

  if (!msg.error) {
    if (branches) { msg.branches = branches; msg.branch = branches.length - 1; }
    chat.messages.push(msg);
    div._msg = msg;
  } else if (branches) {
    // Regenerating failed: put the previous reply back instead of losing it
    branches.pop();
    const tail = branches[prev];
    branches[prev] = null;
    const first = { ...tail[0] };
    if (branches.length > 1) { first.branches = branches; first.branch = prev; }
    chat.messages.push(first, ...tail.slice(1));
  }
  save();
  if (current === chat) {
    if (msg.error && branches) {
      renderMessages();
      toast(`Couldn’t regenerate: ${msg.error}`);
    } else {
      updateAssistant(div, msg, false);
      if (msg.error) div.querySelector('.retry').onclick = () => { div.remove(); generate(); };
    }
  }
  const stopped = !!controller?.signal.aborted;  // you pressed Stop (even if part of the reply arrived)
  controller = null;
  endRun();
  setSendState();
  // Memory: learn from what you said, in the background (the reply is already done; not for a stopped reply)
  if (!msg.error && !stopped) afterReply(lastUserText, msg, chat);
}

// In the background, once a reply is done: remember lasting facts, and index the chat for later
async function afterReply(lastUserText, msg, chat) {
  if (lastUserText && memOn() && !chatOnly()) await learnFromTurn(lastUserText, msg, chat);
  if (!controller) await digestAhead(chat);
  if (!controller) tidyIndex();
}

function stopStreaming() { if (controller) controller.abort(); }

// Now and then the model writes its reply, a stray "</think>", and the reply again: keep the last one
function dropThinkTag(s) {
  const i = s.lastIndexOf('</think>');
  if (i < 0) return s;
  return s.slice(i + 8).trim() ? s.slice(i + 8).trimStart() : s;
}
const endThinkTag = (s) => dropThinkTag(s).replace(/<\/think>/g, '').trim();

// Stream an Ollama /api/chat reply, calling onData for every chunk. Returns the final chunk (done_reason etc.).
async function streamChat(body, signal, onData) {
  const res = await fetch('/api/chat', { method: 'POST', signal, body: JSON.stringify(body) });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', last = null;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const data = JSON.parse(line);
      if (data.error) throw new Error(data.error);
      onData(data);
      if (data.done) last = data;
    }
  }
  return last;
}

// Thinking gets a fixed token budget, and a context window with room for it on top of the conversation.
const THINK_BUDGET = 16000, RESCUE_TOKENS = 2000, RESCUE_TAIL = 12000;
function thinkOptions(history) {
  const max = maxWindow();
  const promptTokens = tokensOf(history);
  const need = promptTokens + THINK_BUDGET + 1024;
  const num_ctx = [16384, 32768].find((t) => need <= t && t <= max) || max;
  return { num_ctx, num_predict: Math.max(1024, Math.min(THINK_BUDGET, Math.floor(num_ctx - promptTokens - 1024))) };
}
// The rescue request: the same conversation, with the last question restated beside the end of the reasoning.
// (In agent loops, where tool results follow the question, the request is added as a new message instead.)
function rescueMessages(history, thinking) {
  const ask = `You were working on this and ran out of thinking time. Here is the end of your reasoning so far:\n<<<\n${thinking.slice(-RESCUE_TAIL)}\n>>>\n\n` +
    'Do not start over. Using the work above, give your best final answer now: briefly say how it follows, then state the answer clearly. ' +
    'If the reasoning had not reached an answer, give your best estimate and say it is unconfirmed.';
  const lastUser = history.map((m) => m.role).lastIndexOf('user');
  if (lastUser !== history.length - 1) return [...history, { role: 'user', content: ask }];
  const q = history[lastUser];
  return [...history.slice(0, lastUser), { ...q, content: `${q.content}\n\n${ask}` }];
}
const RESCUE_NOTE = 'Ran out of thinking time, so this answer was written from its reasoning so far. It may be less reliable.';

// Follow the reply until you scroll up, and again once you are back at the end. How much was
// just added doesn't matter: a plan with an approval card is taller than any fixed distance.
let following = true, lastTop = 0;
els.scroll.addEventListener('scroll', () => {
  const s = els.scroll, near = s.scrollHeight - s.scrollTop - s.clientHeight < 150;
  if (near) following = true;
  else if (s.scrollTop < lastTop) following = false;
  lastTop = s.scrollTop;
}, { passive: true });
function scrollDown(force) {
  if (force) following = true;
  if (following) els.scroll.scrollTop = els.scroll.scrollHeight;
}

// ---------- Composer ----------
function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(els.input.scrollHeight, 240) + 'px';
  setSendState();
}
function setSendState() {
  if (busyHere()) { els.send.innerHTML = ICONS.stop; els.send.title = 'Stop'; els.send.disabled = false; }
  else {
    els.send.innerHTML = ICONS.send; els.send.title = 'Send';
    els.send.disabled = (!els.input.value.trim() && !pending.length) || pending.some((p) => p.loading);
  }
}
els.input.addEventListener('input', autosize);
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(els.input.value); }
});
els.send.onclick = () => (busyHere() ? stopStreaming() : send(els.input.value));

// ---------- Menus ----------
// One open at a time; Escape or a click elsewhere closes it, and the arrow keys move through it
function closeMenus(except) {
  document.querySelectorAll('.menu.open').forEach((m) => { if (m !== except) { m.classList.remove('open'); m._btn?.setAttribute('aria-expanded', 'false'); } });
}
function bindMenu(btnSel, menuSel, { keepOpen = false, before } = {}) {
  const btn = $(btnSel), menu = $(menuSel);
  menu._btn = btn;
  btn.setAttribute('aria-expanded', 'false');
  btn.onclick = () => {
    closeMenus(menu);
    before?.();
    const open = menu.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
    if (open && menu.classList.contains('up')) {  // message-box menus open on the side with more room
      const box = composerEl.getBoundingClientRect(), above = box.top - 20, below = innerHeight - box.bottom - 20;
      menu.classList.toggle('below', below > above);
      menu.style.maxHeight = `${Math.max(above, below)}px`;
    }
  };
  if (!keepOpen) menu.addEventListener('click', (e) => { if (e.target.closest('button')) closeMenus(); });
}
addEventListener('click', (e) => { if (!e.target.closest('.menu, [aria-haspopup]')) closeMenus(); });
addEventListener('keydown', (e) => {
  const menu = document.querySelector('.menu.open');
  if (!menu) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenus(); menu._btn?.focus(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...menu.querySelectorAll('button')].filter((b) => b.offsetParent);
  const i = items.indexOf(document.activeElement);
  items[e.key === 'ArrowDown' ? (i + 1) % items.length : (i < 1 ? items.length : i) - 1]?.focus();
}, true);
bindMenu('#add-btn', '#add-menu');
bindMenu('#tools-btn', '#tools-menu', { keepOpen: true });
bindMenu('#profile-btn', '#profile-menu');
bindMenu('#export-btn', '#export-menu');
$('#add-skill').onclick = () => { els.input.value = '/'; els.input.dispatchEvent(new Event('input')); els.input.focus(); };
$('#rail-search').onclick = () => { setCollapsed(false); els.search.focus(); };
$('#new-chat-top').onclick = () => newChat();
// ---------- Theme ----------
function setTheme(t) {
  if (!['light', 'dark'].includes(t)) t = 'system';
  settings.theme = t; saveSettings();
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === t)));
}
document.querySelectorAll('[data-theme-set]').forEach((b) => (b.onclick = () => setTheme(b.dataset.themeSet)));

// ---------- Custom instructions ----------
// e.g. "Current date and time: Friday, 25 September 2026, 12:05 AM (Asia/Kolkata, UTC+05:30)."
function dateTimeContext(d = new Date()) {
  const date = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const off = -d.getTimezoneOffset();
  const utc = `UTC${off >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Current date and time: ${date}, ${time} (${zone ? zone + ', ' : ''}${utc}).`;
}

const dlg = $('#settings-dlg'), sysBox = $('#sys-prompt');
const updateSysCount = () => { $('#sys-count').textContent = sysBox.value.length > 6000 ? `${(8000 - sysBox.value.length).toLocaleString()} characters left` : ''; };
$('#settings-btn').onclick = () => {
  sysBox.value = settings.systemPrompt || '';
  $('#share-time').checked = settings.shareTime !== false;
  renderCalStatus();
  renderMemorySettings();
  $('#share-time-preview').textContent = `Sent with each message, e.g. “${dateTimeContext()}”`;
  updateSysCount();
  dlg.returnValue = '';  // Esc keeps the previous returnValue, so reset it or a cancel could save
  dlg.showModal();
  $('#settings-dlg .dlg-body').scrollTop = 0;
  document.activeElement?.blur();
};
sysBox.addEventListener('input', updateSysCount);
sysBox.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); dlg.close('save'); }
});
$('#sys-clear').onclick = () => { sysBox.value = ''; updateSysCount(); sysBox.focus(); };
document.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = () => {
  const add = b.dataset.preset;
  if (sysBox.value.includes(add)) return;
  sysBox.value = (sysBox.value.trim() ? sysBox.value.trimEnd() + '\n' : '') + add;
  updateSysCount(); sysBox.focus();
}));
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); });  // click outside
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'save') return;
  const before = (settings.systemPrompt || '').trim(), beforeTime = settings.shareTime !== false;
  settings.systemPrompt = sysBox.value.trim();
  settings.shareTime = $('#share-time').checked;
  saveSettings();
  if (settings.systemPrompt !== before) toast(settings.systemPrompt ? 'Instructions saved' : 'Instructions cleared');
  else if (settings.shareTime !== beforeTime) toast(settings.shareTime ? 'Qwen will be told the date and time' : 'Qwen won’t be told the date and time');
});

// ---------- Settings ----------
function setThink(v) { settings.think = v; saveSettings(); els.think.setAttribute('aria-pressed', String(!!v)); }
function setJev(v) { settings.jev = v; saveSettings(); $('#jev-toggle').setAttribute('aria-pressed', String(!!v)); }
$('#jev-toggle').onclick = () => setJev(!settings.jev);
els.think.onclick = () => { if (codeRootNow() || !takeOver('think')) setThink(!settings.think); };
els.model.onchange = () => {
  settings.model = els.model.value; saveSettings();
  if (chatOnly()) toast('Apple’s model is for short, simple chats. It can’t use your accounts or files, or fact-check.');
  else if (noTools()) toast(`${modelLabel(els.model.value)} can only chat. It can’t use your accounts, project folders or Your Mac.`);
};

// Apple's own model, offered by server.py on this Mac only: small, and it can only chat
const APPLE_MODEL = 'apple-on-device';
const chatOnly = () => els.model.value === APPLE_MODEL;
// Models that can't call tools (Apple's, Dolphin) get plain chat even when Accounts is on
const cannotThink = () => !!modelCaps[els.model.value]?.length && !modelCaps[els.model.value].includes('thinking');
const noTools = () => chatOnly() || !!modelCaps[els.model.value]?.length && !modelCaps[els.model.value].includes('tools');


// qwen3.8:27b → Qwen 3.8 27B, qwen3-coder-128k:latest → Qwen 3 Coder 128K
function modelLabel(name) {
  if (name === APPLE_MODEL) return 'Apple (on this Mac)';
  const [base, tag = ''] = name.replace(/^.*\//, '').split(':');
  const words = base.replace(/([a-z])(\d)/i, '$1 $2').split(/[-_\s]+/).map((w) => /^\d+[kb]$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1));
  return [...words, tag && tag !== 'latest' ? (/^\d+(\.\d+)?b$/i.test(tag) ? tag.toUpperCase() : tag) : ''].filter(Boolean).join(' ');
}

async function loadModels() {
  const dot = $('#status-dot'), txt = $('#status-text');
  try {
    const res = await fetch('/api/tags');
    const { models = [] } = await res.json();
    if (!models.length) throw new Error('no models');
    // Embedding models can't chat, so they aren't offered
    const usable = models.filter((m) => !/embed/i.test(m.name));
    // The newest model comes first and is the default; one with its refusals removed is only used when picked
    const uncensored = (m) => /uncensored|abliterat|heretic|dolphin/i.test(m.name);
    usable.sort((a, b) => uncensored(a) - uncensored(b));
    const option = (m) => `<option value="${esc(m.name)}">${esc(modelLabel(m.name))}</option>`;
    const coders = usable.filter((m) => /coder/i.test(m.name)), rest = usable.filter((m) => !coders.includes(m));
    els.model.innerHTML = rest.map(option).join('') + (coders.length ? `<optgroup label="For coding">${coders.map(option).join('')}</optgroup>` : '');
    if (usable.some((m) => m.name === settings.model)) els.model.value = settings.model;
    // Learn which models can see images, and their max context
    models.forEach(async (m) => {
      try {
        const info = await (await fetch('/api/show', { method: 'POST', body: JSON.stringify({ model: m.name }) })).json();
        modelCaps[m.name] = info.capabilities || [];
        const ctxKey = Object.keys(info.model_info || {}).find((k) => k.endsWith('.context_length'));
        if (ctxKey) modelCaps[m.name + ':ctx'] = info.model_info[ctxKey];
      } catch {}
    });
    dot.className = 'dot ok'; txt.textContent = 'Ready'; { const n = models.filter((m) => m.name !== APPLE_MODEL).length; txt.title = `Ollama is running with ${n} model${n === 1 ? '' : 's'}`; }
    $('#offline').hidden = true;
  } catch {
    dot.className = 'dot bad'; txt.textContent = 'Not running'; txt.title = 'Ollama can’t be reached';
    $('#offline').hidden = false;
    els.model.innerHTML = '<option>qwen3:14b</option>';
  }
}

$('#offline-retry').onclick = () => loadModels();

// ---------- Init ----------
const h = new Date().getHours();
$('#greeting').textContent = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
setThink(settings.think);
setJev(!!settings.jev);
setWeb(settings.web !== false);  // on unless you've turned it off
setVerify(settings.verify !== false);  // on unless you've turned it off
setAuto(settings.auto !== false);       // on unless you've turned it off
setTheme(settings.theme);
setCollapsed(settings.collapsed || innerWidth < 760);
setSendState();
renderList();
loadModels();
