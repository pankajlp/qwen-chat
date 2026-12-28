// Self-test: open the app with ?selftest (e.g. http://localhost:8766/?selftest).
// It clicks through the main features with a fake model and fake server replies, so it needs no GPU
// and takes a few seconds, then puts your chats and settings back exactly as they were.
// Results appear in a panel and in window.__selftest = { passed, failed, results }.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, what, ms = 8000) => {
    const t = Date.now();
    while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(40); }
    throw new Error(`timed out waiting for ${what}`);
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  const results = [];
  const errors = [];
  addEventListener('error', (e) => errors.push(e.message));
  addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message || e.reason)));

  // ---- results panel
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;width:380px;max-height:70vh;overflow:auto;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.3);font:13px/1.45 -apple-system,system-ui,sans-serif;padding:12px 14px';
  panel.innerHTML = '<b>Qwen Chat self-test</b> <span id="st-sum">running…</span><div id="st-list" style="margin-top:8px"></div>';
  document.body.appendChild(panel);
  const show = () => {
    panel.querySelector('#st-list').innerHTML = results.map((r) => `<div style="margin:3px 0">${r.ok ? '✅' : '❌'} ${esc(r.name)} <span style="color:var(--muted)">${r.ms} ms</span>${r.ok ? '' : `<div style="color:#c0392b;margin-left:22px">${esc(r.error)}</div>`}</div>`).join('');
  };

  // ---- keep your data safe: snapshot now, restore at the end
  const KEYS = ['qc.chats', 'qc.settings', 'qc.memories'];
  const saved = Object.fromEntries(KEYS.map((k) => [k, localStorage.getItem(k)]));
  const savedSettings = JSON.parse(JSON.stringify(settings));
  const realFetch = window.fetch;
  chats = []; current = null; renderList();
  Object.assign(settings, { auto: false, verify: false, web: false, memory: false, think: false, jev: false, accounts: false, pastChats: false, planApproval: false, checker: false, skillsOff: [] });

  // ---- fake model and server
  const calls = [];
  let agentScript = [];  // replies for model turns that offer tools, in order
  let improveReplies = [], checkerReplies = [], planReply = null;  // for the three helpers
  let fakeConn = null;   // fake /connectors/status reply, when set
  const enc = new TextEncoder();
  const ndjson = (objs) => new Response(new ReadableStream({ start(c) { for (const o of objs) c.enqueue(enc.encode(JSON.stringify(o) + '\n')); c.close(); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    let body = opts.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch {} }
    calls.push({ url: u, body });
    if (u.startsWith('/api/chat')) {
      const lastText = String(body?.messages?.at(-1)?.content || '');
      if (body?.stream && lastText.includes('SLOW')) {
        const parts = ['Once ', 'upon ', 'a ', 'time, ', 'a ', 'keeper ', 'kept ', 'the ', 'light.'];
        return new Response(new ReadableStream({ async start(c) {
          const stop = () => { try { c.error(new DOMException('Aborted', 'AbortError')); } catch {} };
          opts.signal?.addEventListener('abort', stop);
          for (const t of parts) {
            await sleep(120);
            if (opts.signal?.aborted) return;
            c.enqueue(enc.encode(JSON.stringify({ message: { content: t } }) + '\n'));
          }
          c.enqueue(enc.encode(JSON.stringify({ done: true, eval_count: 9, eval_duration: 1e8 }) + '\n'));
          c.close();
        } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      if (body?.stream && lastText.includes('LONGTHINK') && body.think)
        return ndjson([{ message: { thinking: 'Step 1… step 2… so the total is 42' } }, { done: true, done_reason: 'length', eval_count: 16000, eval_duration: 1e9 }]);
      if (body?.stream && lastText.includes('ran out of thinking time'))
        return ndjson([{ message: { content: 'From the work so far, the answer is 42.' } }, { done: true, done_reason: 'stop', eval_count: 9, eval_duration: 1e8 }]);
      const sys = String(body?.messages?.[0]?.content || '');
      if (improveReplies.length && sys === IMPROVE_PROMPT) return json({ message: { content: improveReplies.shift() } });
      if (checkerReplies.length && sys === CHECKER_PROMPT) return json({ message: { content: JSON.stringify(checkerReplies.shift()) } });
      if (planReply && sys.startsWith('You plan coding')) return json({ message: { content: JSON.stringify({ steps: planReply }) } });
      if ((body?.tools?.length || body?.messages?.some((m) => m.role === 'tool')) && agentScript.length) return ndjson([{ message: agentScript.shift() }, { done: true, eval_count: 5, eval_duration: 1e8 }]);
      if (body?.stream === false) return json({ message: { content: 'Hello from the self-test model.' }, logprobs: [] });
      return ndjson([{ message: { content: 'Hello from ' } }, { message: { content: 'the self-test model.' } }, { done: true, eval_count: 6, eval_duration: 1e8 }]);
    }
    if (u.startsWith('/api/embed'))  // fake meaning: each word lights up one place in the vector
      return json({ embeddings: body.input.map((s) => {
        const v = new Array(64).fill(0);
        for (const w of sigTokens(s.replace(/^search_\w+: /, ''))) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 64, 7)] = 1;
        const n = Math.hypot(...v) || 1; return v.map((x) => x / n);
      }) });
    if (u.startsWith('/code/mac-permissions')) return json({ built: true, accessibility: false, screen: false });
    if (u.startsWith('/code/tool') && body?.root === ':mac') {
      const n = body.name;
      if (n === 'screenshot') return json({ result: 'Screenshot of the main screen (1280×800 pixels).', image: 'R0lGODlhAQABAAAAACw=' });
      if (n === 'reminder_add') return json(body.dry_run ? { preview: `${body.args?.title}\nDue ${body.args?.due}` } : { result: `added the reminder "${body.args?.title}" to Reminders` });
      if (n === 'reminders_list') return json({ result: '- Call the bank (due Mon 2026-12-21 09:00)  [Reminders]' });
      if (n === 'browser_click') return json(body.dry_run ? { preview: `Click button "${body.args?.expect}" on shop.test`, risky: body.args?.expect === 'Place order' } : { result: `Clicked "${body.args?.expect}". Page: Shop` });
      return json({ result: 'ok' });
    }
    if (u.startsWith('/code/tool')) return json(body?.dry_run ? { preview: `--- a/${body.args?.path}\n+++ b/${body.args?.path}\n+${body.args?.content || ''}` } : { result: 'done' });
    if (u.startsWith('/connectors/status') && fakeConn) return json(fakeConn);
    if (u.startsWith('/connectors/tool')) return json(body?.dry_run ? { preview: `To: ${body.args?.to}\nSubject: ${body.args?.subject}\n\n${body.args?.body}` } : { result: 'Sent' });
    if (u.startsWith('/ocr')) return ndjson([{ total: 1 }, { page: 1, text: 'टेस्ट — text from the fake scanner' }, { done: true, engine: 'fake-vision' }]);
    if (u.startsWith('/voice/transcribe')) return json({ text: 'fake transcript' });
    return realFetch(url, opts);  // the page's own files, skills, model list
  };
  const finished = () => until(() => !controller, 'the reply to finish');
  const lastReply = () => current?.messages.filter((m) => m.role === 'assistant').at(-1)?.content || '';

  const test = async (name, fn) => {
    const t = performance.now();
    try { await fn(); results.push({ name, ok: true, ms: Math.round(performance.now() - t) }); }
    catch (e) { results.push({ name, ok: false, error: e.message, ms: Math.round(performance.now() - t) }); controller?.abort(); await sleep(100); }
    show();
  };

  try {
    await test('Every feature file loaded', async () => {
      for (const f of ['generate', 'generateCode', 'generateAccounts', 'verifyAnswer', 'extractPdf', 'ocrFile', 'startRecording',
        'finishTranscript', 'renderConnectors', 'loadSkill', 'skillTool', 'exportChat', 'recallMemories', 'scoreOptions'])
        assert(typeof window[f] === 'function', `${f} is missing`);
    });

    await test('Chat: a message gets a streamed reply', async () => {
      newChat(); send('Hi there');
      await finished();
      assert(lastReply() === 'Hello from the self-test model.', `reply was "${lastReply()}"`);
      assert(els.messages.textContent.includes('Hello from the self-test model.'), 'reply not shown on the page');
    });

    await test('Thinking: an answer cut off by the budget is rescued and labelled', async () => {
      settings.think = true;
      newChat(); send('LONGTHINK what is the total?');
      await finished();
      settings.think = false;
      const think = calls.filter((c) => c.url.startsWith('/api/chat') && c.body?.think).at(-1)?.body;
      assert(think?.options?.num_predict > 0 && think.options.num_ctx >= think.options.num_predict, 'thinking request has no token budget');
      const rescue = calls.filter((c) => c.url.startsWith('/api/chat')).at(-1)?.body;
      assert(rescue?.think === false && rescue.messages.at(-1).content.includes('so the total is 42'), 'rescue request missing the reasoning');
      assert(lastReply() === 'From the work so far, the answer is 42.', `reply was "${lastReply()}"`);
      assert(current.messages.at(-1).rescued && els.messages.textContent.includes('Ran out of thinking time'), 'rescue not labelled');
    });

    await test('Thinking: a finished answer is not rescued', async () => {
      settings.think = true;
      newChat(); send('Hi with thinking');
      await finished();
      settings.think = false;
      assert(lastReply() === 'Hello from the self-test model.' && !current.messages.at(-1).rescued, 'finished answer was rescued');
    });

    await test('Skills: the / picker lists skills and /name reaches the model', async () => {
      await until(() => skillsList.length, 'the skills list');
      els.input.value = '/gr'; els.input.dispatchEvent(new Event('input'));
      assert([...document.querySelectorAll('#slash-pop b')].some((b) => b.textContent === '/grilling'), '/grilling not offered for "/gr"');
      els.input.value = ''; els.input.dispatchEvent(new Event('input'));
      newChat(); send('/grilling my plan');
      await finished();
      assert(current.messages[0].skill === 'grilling', 'message not marked with the skill');
      const sys = calls.filter((c) => c.url.startsWith('/api/chat') && c.body?.stream).at(-1)?.body?.messages?.[0]?.content || '';
      assert(sys.includes('<skill-instructions name="grilling">'), 'skill instructions not sent to the model');
    });

    await test('Attachments: a text file becomes part of the message', async () => {
      newChat();
      await addFiles([new File(['line one\nline two'], 'notes.txt', { type: 'text/plain' })]);
      assert(pending[0]?.text === 'line one\nline two', 'text not read');
      pending = []; renderPending();
    });

    await test('Attachments: a scanned PDF page is read by OCR', async () => {
      const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
      await addFiles([new File([pdf], 'scan.pdf', { type: 'application/pdf' })]);
      const f = pending[0];
      assert(f && f.ocr, 'the blank page was not sent to OCR');
      assert(f.text.includes('fake scanner'), 'OCR text missing from the attachment');
      assert(document.querySelector('.file-chip .fsize')?.textContent.includes('read from scan'), 'chip not marked "read from scan"');
      pending = []; renderPending();
    });

    await test('Verify: attached files count as evidence', async () => {
      const docs = attachedDocs([{ role: 'user', content: '<file name="a.pdf">\nTotal Rs. 2,950\n</file>\n\nWhat is the total?' }, { role: 'assistant', content: 'x' }]);
      assert(docs.includes('Total Rs. 2,950'), 'attached document not given to the fact-checker');
    });

    await test('Code mode: edits wait for approval, and Deny stops them', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      agentScript = [{ content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'x.txt', content: 'hello' } } }] }, { content: 'Okay, I left it.' }];
      send('Make x.txt');
      const card = await until(() => document.querySelector('details.tool.ask'), 'the approval card');
      assert(card.querySelector('[data-approve="once"]') && card.querySelector('[data-approve="deny"]'), 'Allow/Deny buttons missing');
      card.querySelector('[data-approve="deny"]').click();
      await finished();
      assert(!calls.some((c) => c.url.startsWith('/code/tool') && c.body?.dry_run === false), 'the edit ran even though it was denied');
      assert(lastReply() === 'Okay, I left it.', `final reply was "${lastReply()}"`);
      assert(document.querySelector('details.tool.denied'), 'card not marked declined');
    });

    await test('Your Mac: screenshots reach the model, reminders ask every time, and Qwen checks its work', async () => {
      const model = els.model.value, caps = modelCaps[model];
      modelCaps[model] = ['completion', 'tools', 'vision'];
      try {
        newChat(); setCodeRoot(':mac');
        assert(document.body.classList.contains('mac-mode'), 'Your Mac mode not shown');
        await until(() => document.querySelector('#mac-perms'), 'the permissions note');
        agentScript = [
          { content: '', tool_calls: [{ function: { name: 'screenshot', arguments: {} } }] },
          { content: '', tool_calls: [{ function: { name: 'reminder_add', arguments: { title: 'Call the bank', due: '2026-12-21 09:00' } } }] },
          { content: 'Added it.' },
          { content: '', tool_calls: [{ function: { name: 'reminders_list', arguments: {} } }] },
          { content: 'Added the reminder and checked it is in Reminders.' },
        ];
        send('Look at my screen and remind me to call the bank tomorrow at 9');
        const card = await until(() => document.querySelector('details.tool.ask'), 'the approval card');
        assert(!card.querySelector('[data-approve="always"]'), 'a reminder offered "always allow"');
        card.querySelector('[data-approve="once"]').click();
        await finished();
        const chatCalls = calls.filter((c) => c.url.startsWith('/api/chat') && c.body?.tools);
        assert(chatCalls.some((c) => c.body.messages.some((m) => m.images?.length)), 'the screenshot never reached the model');
        assert(chatCalls.some((c) => /have not checked the result/.test(String(c.body.messages.at(-1)?.content))), 'Qwen was not asked to check its work');
        assert(lastReply().startsWith('Added the reminder and checked'), `final reply was "${lastReply()}"`);
        assert(!JSON.stringify(current.messages).includes('R0lGOD'), 'the screenshot was stored with the chat');
        assert(chatCalls.at(-1).body.tools.some((t) => t.function.name === 'ui_elements'), 'Mac tools not offered');
      } finally { modelCaps[model] = caps; leaveCode(); }
    });

    await test('Your Mac mode: browser clicks can be allowed for the chat, but ordering always asks', async () => {
      const model = els.model.value, caps = modelCaps[model];
      modelCaps[model] = ['completion', 'tools', 'vision'];
      try {
        newChat(); setCodeRoot(':mac');
        const click = (expect, id) => ({ content: '', tool_calls: [{ function: { name: 'browser_click', arguments: { id, expect } } }] });
        agentScript = [click('Next', 1), click('More', 2), click('Place order', 3), { content: 'You declined the order, so I stopped there.' }];
        send('Look at the shop');
        const first = await until(() => document.querySelector('details.tool.ask'), 'the first approval card');
        first.querySelector('[data-approve="always"]').click();
        const order = await until(() => [...document.querySelectorAll('details.tool.ask')].find((d) => d.textContent.includes('Place order')), 'the order approval card');
        assert(!order.querySelector('[data-approve="always"]'), 'ordering offered "always allow"');
        assert(!calls.some((c) => c.body?.name === 'browser_click' && c.body.args?.expect === 'Place order' && c.body.dry_run === false), 'it ordered without asking');
        order.querySelector('[data-approve="deny"]').click();
        await finished();
        assert(!calls.some((c) => c.body?.name === 'browser_click' && c.body.args?.expect === 'Place order' && c.body.dry_run === false), 'it ordered after being declined');
        assert(calls.some((c) => c.body?.name === 'browser_click' && c.body.args?.expect === 'More' && c.body.dry_run === false), '"always allow" did not carry to the next click');
      } finally { modelCaps[model] = caps; leaveCode(); }
    });

    await test('Code mode: Mac tools are not offered in a project folder', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      agentScript = [{ content: 'Nothing to do.' }];
      send('Say hi');
      await finished();
      const c = calls.filter((x) => x.url.startsWith('/api/chat') && x.body?.tools).at(-1);
      assert(c && !c.body.tools.some((t) => t.function.name === 'screenshot'), 'Mac tools offered in a project folder');
      leaveCode();
    });

    await test('Accounts: emails need Send / Don\'t send, with no "always allow"', async () => {
      fakeConn = { providers: [{ id: 'google', name: 'Google', products: 'Gmail', configured: true, connected: true, account: 'me@test', redirect_uri: '', secret: 'required', scopes: [] }],
        tools: [{ type: 'function', function: { name: 'gmail_send', description: 'send', parameters: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'subject', 'body'] } } }],
        write_tools: ['gmail_send'], can_connect: true };
      await refreshConnectors();
      settings.accounts = true;
      newChat();
      agentScript = [{ content: '', tool_calls: [{ function: { name: 'gmail_send', arguments: { to: 'bob@example.com', subject: 'Hi', body: 'Test' } } }] }, { content: 'Not sent.' }];
      send('Email Bob');
      const card = await until(() => document.querySelector('details.tool.ask'), 'the send approval card');
      assert(card.textContent.includes('bob@example.com'), 'preview does not show the recipient');
      assert(!card.querySelector('[data-approve="always"]'), 'sending offers "always allow"');
      card.querySelector('[data-approve="deny"]').click();
      await finished();
      assert(!calls.some((c) => c.url.startsWith('/connectors/tool') && c.body?.dry_run === false), 'the email was sent although declined');
      settings.accounts = false; fakeConn = null;
    });

    await test('Accounts: emails are signed with your name, and an expired sign-in shows how to fix it', async () => {
      const google = { id: 'google', name: 'Google', products: 'Gmail', configured: true, connected: true, expired: true, account: 'me@test', redirect_uri: '', secret: 'required', scopes: [] };
      fakeConn = { providers: [google], tools: [], write_tools: [], can_connect: true, user: 'Asha Rao' };
      await refreshConnectors();
      assert(accountsSystemPrompt().includes('Sign emails as Asha Rao.'), 'emails are not signed with the name');
      fakeConn.user = ''; await refreshConnectors();
      assert(accountsSystemPrompt().includes('End emails without a name.') && !accountsSystemPrompt().includes('Settings'), 'a button label is used as the name');
      openConnectors(); await sleep(50);
      const text = $('#conn-list').textContent;
      $('#conn-dlg').close();
      assert(text.includes('Sign-in expired') && text.includes('Sign in again'), `Connected accounts says: ${text.slice(0, 120)}`);
      newChat(); send('Hello'); await finished();
      const div = [...els.messages.children].at(-1);
      renderCode(div, { role: 'assistant', content: 'It expired.', time: Date.now(), steps: [{ type: 'tool', name: 'gmail_search', args: {}, status: 'error', result: 'Your Google sign-in has expired. Sign in again in Connected accounts.' }] }, false);
      const b = div.querySelector('.sign-in-again .btn');
      assert(b, 'no way to sign in again under the answer');
      b.click();
      const open = $('#conn-dlg').open; $('#conn-dlg').close();
      assert(open, 'the button did not open Connected accounts');
      fakeConn = null;
    });

    await test('Accounts: a reply cut off by the thinking budget is rescued too', async () => {
      fakeConn = { providers: [{ id: 'google', name: 'Google', products: 'Gmail', configured: true, connected: true, account: 'me@test', redirect_uri: '', secret: 'required', scopes: [] }],
        tools: [{ type: 'function', function: { name: 'gmail_search', description: 'search', parameters: { type: 'object', properties: {} } } }], write_tools: [], can_connect: true };
      await refreshConnectors();
      const savedCaps = modelCaps[els.model.value];
      modelCaps[els.model.value] = ['completion', 'tools', 'thinking'];
      settings.accounts = true; settings.think = true;
      newChat(); send('LONGTHINK what is the total?');
      await finished();
      settings.accounts = false; settings.think = false; fakeConn = null; modelCaps[els.model.value] = savedCaps;
      const think = calls.filter((c) => c.url.startsWith('/api/chat') && c.body?.think && c.body?.tools).at(-1)?.body;
      assert(think?.options?.num_predict > 0, 'agent thinking request has no token budget');
      const m = current.messages.at(-1);
      assert(m.rescued && m.content === 'From the work so far, the answer is 42.', `reply was "${m.content}"`);
      assert(els.messages.textContent.includes('Ran out of thinking time'), 'rescue not labelled');
    });

    await test('Connectors: typed setup details survive a redraw', async () => {
      openConnectors(); await sleep(50);
      conn.setupOpen = 'google'; renderConnectors();
      document.querySelector('#conn-list [data-field="client_id"]').value = 'typed-id';
      renderConnectors();
      const v = document.querySelector('#conn-list [data-field="client_id"]')?.value;
      $('#conn-dlg').close();
      assert(v === 'typed-id', 'what was typed got wiped');
    });

    await test('Voice: Send while transcribing sends the whole text once', async () => {
      newChat();
      const r = { before: '', after: '', committedText: '', liveText: 'partial words' };
      voice.finishing = r; els.input.value = 'partial words';
      send(els.input.value);
      assert(current === null || !current.messages.length, 'a partial message was sent early');
      assert(voice.sendWhenDone, 'send was not deferred');
      finishTranscript(r, 'the whole sentence');
      await finished();
      const users = current.messages.filter((m) => m.role === 'user');
      assert(users.length === 1 && users[0].content === 'the whole sentence', `sent: ${JSON.stringify(users.map((m) => m.content))}`);
      assert(els.input.value === '', 'text left behind in the message box');
    });

    await test('Switching chats lets a reply finish in the background', async () => {
      newChat(); send('SLOW tell me a story');
      const chatA = current;
      await sleep(250);
      assert(controller && liveRun?.chat === chatA, 'reply did not start');
      openChat(chats.find((c) => c !== chatA && c.messages.length).id);   // leave chat A mid-reply
      assert(controller, 'switching chats stopped the reply');
      assert(!busyHere() && els.send.title !== 'Stop', 'Stop is shown in a chat that is not replying');
      assert(document.querySelector('.chat-item.busy'), 'the replying chat is not marked in the sidebar');
      openChat(chatA.id); await sleep(150);
      assert(els.messages.textContent.includes('Once'), 'coming back did not show the live reply');
      await finished();
      assert(chatA.messages.at(-1)?.content === 'Once upon a time, a keeper kept the light.', `reply was "${chatA.messages.at(-1)?.content}"`);
      assert(!document.querySelector('.chat-item.busy'), 'sidebar still shows it as busy');
    });

    await test('Sending in another chat while one is replying is refused with a message', async () => {
      newChat(); send('SLOW another story');
      const chatA = current;
      await sleep(200);
      newChat();
      const before = chats.length;
      send('This should wait');
      assert(chats.length === before && !current, 'a second message was started while a reply was running');
      assert($('#toast').textContent.includes('still answering'), 'no explanation shown');
      await finished();
      assert(chatA.messages.at(-1)?.role === 'assistant', 'the first reply did not finish');
    });

    await test('A reply cut off by a reload offers Retry and never re-runs by itself', async () => {
      const cut = { id: 'cut' + Date.now(), title: 'Cut off', created: Date.now(), messages: [{ role: 'user', content: 'Unanswered question', time: Date.now() }] };
      chats.unshift(cut);
      const n = calls.length;
      openChat(cut.id);
      const bar = document.querySelector('.interrupted');
      assert(bar, 'no "didn\'t finish" notice with Retry');
      await sleep(400);
      assert(!calls.slice(n).some((c) => c.url.startsWith('/api/chat')), 'it re-ran the request by itself');
      bar.querySelector('button').click();
      await finished();
      assert(cut.messages.at(-1)?.role === 'assistant', 'Retry did not produce a reply');
      assert(!document.querySelector('.interrupted'), 'notice still shown after Retry');
    });

    await test('A stopped reply does not start the memory job', async () => {
      settings.memory = true;
      newChat(); send('SLOW a long answer please');
      await sleep(250);
      const n = calls.length;
      els.send.click();   // Stop
      await finished(); await sleep(300);
      settings.memory = false;
      assert(current.messages.at(-1)?.content !== 'Once upon a time, a keeper kept the light.', 'reply was not stopped');
      assert(!calls.slice(n).some((c) => c.url.startsWith('/api/chat') && c.body?.format && String(c.body?.messages?.at(-1)?.content || '').includes("The user's message")), 'memory learning ran after a stopped reply');
    });

    await test('Start screen: choosing where Qwen works changes the page, and a starter fills the box', async () => {
      newChat();
      const pressed = () => document.querySelector('#modes [aria-pressed="true"]')?.dataset.mode;
      assert(pressed() === 'chat', `a new chat starts in "${pressed()}"`);
      document.querySelector('[data-mode="project"]').click();
      assert(codeRootNow() === ':new' && !$('#project-pick').hidden, 'the project choices are not shown');
      document.querySelector('[data-mode="mac"]').click();
      assert(codeRootNow() === ':mac' && pressed() === 'mac', 'Your Mac was not chosen');
      const n = calls.filter((c) => c.url.startsWith('/api/chat')).length, chip = document.querySelector('#chips .chip');
      chip.click();
      assert(els.input.value === chip.textContent, 'the starter did not fill the message box');
      assert(calls.filter((c) => c.url.startsWith('/api/chat')).length === n, 'the starter was sent without asking');
      els.input.value = ''; autosize();
      document.querySelector('[data-mode="chat"]').click();
      assert(!codeRootNow() && pressed() === 'chat', 'could not go back to Chat');
    });

    await test('Answer options: picking one yourself stops Auto and turns only that one on', async () => {
      setAuto(true); setWeb(true); setVerify(true); setThink(false);
      $('#verify-btn').click();
      const s = [settings.auto, settings.web, settings.verify, settings.think];
      await sleep(20);
      const label = $('#tools-label').textContent;
      setAuto(false); setWeb(false); setVerify(false);
      assert(String(s) === 'false,false,true,false', `auto, web, verify, think = ${s}`);
      assert(label === 'Check facts', `the button says "${label}"`);
    });

    await test('Models: names are readable and models that cannot chat are hidden', async () => {
      assert(modelLabel('dolphin3-mistral:24b') === 'Dolphin 3 Mistral 24B', modelLabel('dolphin3-mistral:24b'));
      assert(modelLabel('someone/qwen3.8-27b-uncensored:latest') === 'Qwen 3.8 27B Uncensored', modelLabel('someone/qwen3.8-27b-uncensored:latest'));
      assert(modelLabel('qwen3.8:27b') === 'Qwen 3.8 27B' && modelLabel('qwen3-coder-128k:latest') === 'Qwen 3 Coder 128K', `got "${modelLabel('qwen3.8:27b')}", "${modelLabel('qwen3-coder-128k:latest')}"`);
      assert(![...els.model.options].some((o) => /embed/i.test(o.value)), 'an embedding model is offered');
    });

    await test('Steps: finished work folds away, the answer stays, and you are told when your OK is needed', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      agentScript = [{ content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.txt', content: 'hi' } } }] }, { content: 'I made a.txt.' }];
      send('Make a.txt');
      const card = await until(() => document.querySelector('.tool.ask'), 'the approval card');
      const chat = current;
      updateFloating();
      assert(document.title.startsWith('Needs your OK'), 'the tab title does not say so');
      newChat(); updateFloating();
      assert(!$('#waiting').hidden && $('#waiting').textContent.includes(chat.title), 'no notice in another chat');
      $('#waiting').click();
      assert(current === chat, 'the notice did not open the chat');
      document.querySelector('.tool.ask [data-approve="once"]').click();
      await finished(); updateFloating();
      const fold = document.querySelector('.steps');
      assert(fold && !fold.open && fold.querySelector('.tool'), `the steps are not folded (${fold ? 'open: ' + fold.open : 'no fold'}): ${els.messages.innerText.slice(0, 200)}`);
      assert([...document.querySelectorAll('.a-body > .content')].some((x) => x.textContent.includes('I made a.txt')), 'the answer is hidden in the fold');
      assert(document.querySelector('.changed')?.textContent.includes('a.txt'), 'the changed file is not listed');
      assert(!document.title.startsWith('Needs') && $('#waiting').hidden, 'the notice stayed after the OK');
    });

    await test('Approvals: the buttons are on screen, and a press is not described twice', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      const plan = Array.from({ length: 14 }, (_, i) => ({ step: `Step ${i + 1}`, status: 'pending' }));
      agentScript = [
        { content: 'Here is the plan.', tool_calls: [{ function: { name: 'update_plan', arguments: { steps: plan } } }] },
        { content: 'Long note.\n\n'.repeat(40), tool_calls: [{ function: { name: 'write_file', arguments: { path: 'b.txt', content: 'hi' } } }] },
        { content: 'Done.' }];
      send('Make b.txt');
      await until(() => document.querySelector('.tool.ask'), 'the approval card');
      const inView = () => { const v = els.scroll.getBoundingClientRect(), b = document.querySelector('.tool.ask .approve').getBoundingClientRect(); return b.top >= v.top && b.bottom <= v.bottom + 8; };
      assert(els.scroll.scrollHeight > els.scroll.clientHeight + 300, 'the test reply is too short to scroll');
      assert(inView(), 'the approval buttons are off screen');
      els.scroll.scrollTop = 0; updateFloating();
      assert(!$('#waiting').hidden, 'no notice while the buttons are off screen');
      $('#waiting').click();
      assert(inView() && $('#waiting').hidden, 'the notice did not lead to the buttons');
      document.querySelector('.tool.ask [data-approve="once"]').click();
      await finished();
      const press = (preview, args) => toolCard({ name: 'press_element', status: 'ask', preview, args }, 0);
      assert(!press('Press Button "7" in Calculator', { id: 3, expect: '7', app: 'Calculator' }).includes('<pre>'), 'the press is described twice');
      assert(press('Press Button "7" in Calculator', { id: 3, expect: 'Button "7"', app: 'Calculator' }).includes('press <code>7</code>'), 'the button name is not tidy');
      assert(press('Press Button "Delete" in Calculator', { id: 3, expect: '7', app: 'Calculator' }).includes('Delete'), 'a preview that differs from the title was hidden');
    });

    await test('Saying no ends it: nothing else runs, even by another route', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      const write = (path) => ({ function: { name: 'write_file', arguments: { path, content: 'hi' } } });
      agentScript = [
        { content: '', tool_calls: [write('one.txt'), write('two.txt')] },
        { content: 'Trying another way.', tool_calls: [write('three.txt')] }];
      send('Make some files');
      (await until(() => document.querySelector('.tool.ask'), 'the approval card')).querySelector('[data-approve="deny"]').click();
      await finished();
      const steps = current.messages.at(-1).steps.filter((x) => x.name === 'write_file');
      assert(steps.length === 1 && steps[0].status === 'denied', `after the no: ${steps.map((x) => x.args.path + ' ' + x.status).join(', ')}`);
      assert(!document.querySelector('.tool.ask'), 'it asked again');
    });

    await test('Deleting a chat can be undone', async () => {
      newChat(); send('Keep me'); await finished();
      const c = current, item = document.querySelector('.chat-item.active');
      item.querySelector('.del').click();
      assert(!chats.includes(c) && !current, 'the chat was not deleted');
      $('#toast button').click();
      assert(chats.includes(c) && current === c, 'Undo did not bring it back');
    });

    await test('Menus: Escape closes the menu and returns to its button', async () => {
      $('#add-btn').click();
      assert($('#add-menu').classList.contains('open'), 'the menu did not open');
      $('#tools-btn').click();
      assert(!$('#add-menu').classList.contains('open'), 'two menus open at once');
      dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert(!document.querySelector('.menu.open') && document.activeElement === $('#tools-btn'), 'Escape did not close it');
    });

    const systemSent = () => calls.filter((c) => c.url.startsWith('/api/chat') && c.body?.stream).at(-1)?.body.messages[0]?.content || '';
    const oldChat = (id, title, said, reply) => ({ id, title, created: Date.now() - 2 * 864e5, messages: [{ role: 'user', content: said, time: Date.now() - 2 * 864e5 }, { role: 'assistant', content: reply, time: Date.now() - 2 * 864e5 }] });
    await test('Earlier chats: a message that points back gets the right excerpt', async () => {
      settings.pastChats = true;
      chats = [oldChat('p1', 'Goa trip', 'Which hotel for the Goa trip? We decided on the hotel Casa Lila', 'Casa Lila it is.'), oldChat('p2', 'Bread', 'Banana bread recipe', 'Mash three bananas.')];
      newChat(); send('Which hotel did we decide on for the Goa trip?'); await finished();
      assert(systemSent().includes('Casa Lila') && systemSent().includes('title="Goa trip"'), 'the excerpt was not given to the model');
      const link = els.messages.querySelector('.mem-chat');
      assert(link?.textContent === 'Goa trip', 'the reply does not say which chat was used');
      link.click(); assert(current?.id === 'p1', 'the chat name does not open the chat');
      await tidyIndex(); await indexing;
      const keys = await vecStore('readonly', (s) => s.getAllKeys());
      assert(keys?.length && keys.every((k) => typeof k === 'number'), 'the index holds something other than fingerprints');
    });
    await test('Earlier chats: a decision made later in the same chat comes along', async () => {
      settings.pastChats = true;
      const c = oldChat('p3', 'Goa trip', 'Which hotel for the Goa trip did we look at', 'Casa Lila or Banyan House.');
      c.messages.push({ role: 'user', content: 'The second sounds perfect, thanks', time: 5 }, { role: 'assistant', content: 'Booked in the notes.', time: 6 });
      chats = [c, oldChat('p2', 'Bread', 'Banana bread recipe', 'Mash three bananas.')];
      const m = {}, text = await recallPast({ messages: [] }, 'Which hotel did we decide on for the Goa trip?', new AbortController().signal, m);
      assert(text.indexOf('Banyan House') >= 0 && text.indexOf('The second sounds perfect') > text.indexOf('Banyan House'), 'the later message is missing or out of order');
      assert(m.pastUsed.length === 1, 'an unrelated chat was used');
    });
    await test('Earlier chats: turned off, nothing is looked up and the index is emptied', async () => {
      settings.pastChats = false; await clearIndex();
      const n = calls.length;
      newChat(); send('Which hotel did we decide on for the Goa trip?'); await finished(); await sleep(50);
      assert(!systemSent().includes('Casa Lila') && !calls.slice(n).some((c) => c.url.startsWith('/api/embed')), 'it still looked in earlier chats');
      assert(!(await vecStore('readonly', (s) => s.getAllKeys()))?.length, 'the index was not emptied');
    });
    await test('Memory and earlier chats also work with connected accounts and on your Mac', async () => {
      settings.pastChats = true;
      chats = [oldChat('p1', 'Goa trip', 'Which hotel for the Goa trip? We decided on the hotel Casa Lila', 'Casa Lila it is.')];
      const signal = new AbortController().signal, chat = { id: 'x', messages: [{ role: 'user', content: 'Which hotel did we decide on for the Goa trip?', time: 1 }] };
      const k = await toolChatContext(chat, chat.messages[0].content, signal, () => {}, {});
      assert(k.text.includes('Casa Lila') && k.from === 0, 'no excerpt for chats that use tools');
      for (const f of [generateAccounts, generateCode]) assert(/toolChatContext/.test(f.toString()) && /afterReply/.test(f.toString()), `${f.name} does not use it`);
    });
    await test('Long chats: older messages become notes, exact passages are found, the window stays small', async () => {
      const filler = 'Paper moved along trade routes and mills kept records of rags and water. '.repeat(45), messages = [];
      for (let i = 0; i < 40; i++) messages.push({ role: 'user', content: i ? `Go on, part ${i}` : 'My flight number is 6E-2743 on 9 March', time: i * 2 + 1 }, { role: 'assistant', content: filler, time: i * 2 + 2 });
      const chat = { id: 'long', title: 'Paper', created: 1, messages: [...messages, { role: 'user', content: 'What is my flight number?', time: 999 }] };
      const signal = new AbortController().signal, fit = await fitChat(chat, 'What is my flight number?', signal, () => {}, {});
      assert(fit.from > 0 && fit.messages.length === chat.messages.length - fit.from, 'nothing was summed up');
      assert(fit.messages.at(-1).content === 'What is my flight number?' && fit.messages[0].role === 'user', 'the newest messages were not kept whole');
      assert(fit.notes.includes('6E-2743'), 'the exact passage was not found');
      assert(contextSize([{ role: 'system', content: fit.notes }, ...fit.messages]) <= 32768, 'the window is still too large');
      const n = calls.filter((c) => c.url.startsWith('/api/chat')).length;
      await fitChat(chat, 'What is my flight number?', signal, () => {}, {});
      assert(calls.filter((c) => c.url.startsWith('/api/chat')).length === n, 'the notes were written again though nothing changed');
      chat.messages[2] = { ...chat.messages[2], content: 'Edited to something else' };
      await fitChat(chat, 'What is my flight number?', signal, () => {}, {});
      assert(calls.filter((c) => c.url.startsWith('/api/chat')).length > n, 'an edited older message did not refresh the notes');
      delete chat.digest; await digestAhead(chat);
      const m = calls.filter((c) => c.url.startsWith('/api/chat')).length;
      await fitChat(chat, 'What is my flight number?', signal, () => {}, {});
      assert(chat.digest && calls.filter((c) => c.url.startsWith('/api/chat')).length === m, 'notes made ahead of time were not used');
      assert(contextSize([{ role: 'user', content: 'x'.repeat(2e6) }]) <= MAX_WINDOW, 'the window is not capped');
      settings.pastChats = false;
    });
    await test("Apple's model: plain chat only, with a small window and its limits respected", async () => {
      const before = els.model.value, n = calls.length;
      if (![...els.model.options].some((o) => o.value === APPLE_MODEL)) els.model.append(new Option(modelLabel(APPLE_MODEL), APPLE_MODEL));
      const caps = [modelCaps[APPLE_MODEL], modelCaps[APPLE_MODEL + ':ctx']];
      modelCaps[APPLE_MODEL] = ['completion', 'vision']; modelCaps[APPLE_MODEL + ':ctx'] = 8192;
      const tools = conn.tools;
      try {
        els.model.value = APPLE_MODEL;
        assert(modelLabel(APPLE_MODEL) === 'Apple (on this Mac)' && chatOnly(), 'it is not recognised');
        Object.assign(settings, { auto: true, web: true, verify: true, think: true, jev: true, memory: true, accounts: true });
        conn.tools = [{ type: 'function', function: { name: 'x' } }];
        newChat(); send('Say hello to my neighbour please'); await finished(); await sleep(50);
        const sent = calls.slice(n).filter((c) => c.url.startsWith('/api/chat'));
        assert(sent.length === 1, `${sent.length} requests were sent instead of one`);
        assert(!sent[0].body.think && !sent[0].body.tools && !sent[0].body.logprobs && sent[0].body.options.num_ctx <= 8192, 'it was asked for something it cannot do');
        assert(!calls.slice(n).some((c) => c.url.startsWith('/web/')), 'it searched the web in Auto');
        const messages = [];
        for (let i = 0; i < 12; i++) messages.push({ role: 'user', content: `Go on, part ${i}`, time: i * 2 + 1 }, { role: 'assistant', content: 'Paper moved along trade routes. '.repeat(50), time: i * 2 + 2 });
        const chat = { id: 'small', title: 'Paper', created: 1, messages: [...messages, { role: 'user', content: 'And then?', time: 999 }] };
        const fit = await fitChat(chat, 'And then?', new AbortController().signal, () => {}, {});
        assert(fit.from > 0 && tokensOf(fit.messages) < 3000, 'a long chat was not shortened to fit');
      } finally {
        conn.tools = tools; els.model.value = before;
        [modelCaps[APPLE_MODEL], modelCaps[APPLE_MODEL + ':ctx']] = caps;
        Object.assign(settings, { auto: false, web: false, verify: false, think: false, jev: false, memory: false, accounts: false });
      }
      assert(longChat() === 22000 || smallWindow(), 'other models lost their larger limits');
    });
    await test('A model without tools still chats when Accounts is on', async () => {
      const before = els.model.value, tools = conn.tools, n = calls.length;
      els.model.append(new Option('No tools', 'no-tools')); modelCaps['no-tools'] = ['completion'];
      try {
        els.model.value = 'no-tools'; settings.accounts = settings.think = true; conn.tools = [{ type: 'function', function: { name: 'x' } }];
        newChat(); send('Say hello to my neighbour please'); await finished();
        const sent = calls.slice(n).filter((c) => c.url.startsWith('/api/chat') && c.body?.stream);
        assert(sent.length && sent.every((c) => !c.body.tools && !c.body.think) && current.messages.at(-1).content, 'it did not fall back to plain chat');
      } finally {
        els.model.value = before; conn.tools = tools; settings.accounts = settings.think = false; delete modelCaps['no-tools'];
        [...els.model.options].find((o) => o.value === 'no-tools').remove();
      }
    });
    await test('A stray </think> in a reply is dropped', async () => {
      assert(endThinkTag('Canberra.\n</think>\n\nIt is Canberra.') === 'It is Canberra.' && endThinkTag('Canberra.\n</think>') === 'Canberra.' && endThinkTag('plain') === 'plain', 'the tag was kept');
    });

    await test('Improve my message: replaces the draft, can be undone, and sends nothing', async () => {
      newChat(); els.input.value = 'plz book tabel for 4 on jan 12'; autosize();
      assert(!$('#improve').disabled, 'the button is off although there is a draft');
      improveReplies = ['{"message": "Please book a table for 4 on the 12th."}', '{"message": "Please book a table for 4 on 12 January."}'];
      $('#improve').click();
      assert(els.input.readOnly && !$('#improve-note').hidden, 'nothing shows that it is working');
      await until(() => !improving.job, 'the rewrite');
      assert(els.input.value === 'Please book a table for 4 on 12 January.', `it kept a rewrite that lost the month: ${els.input.value}`);
      assert(!current && !els.input.readOnly, 'it was sent, or the box stayed locked');
      $('#improve-note button').click();
      assert(els.input.value === 'plz book tabel for 4 on jan 12', 'Undo did not bring the draft back');
      improveReplies = ['{"message": "Book a table."}', 'not json'];
      $('#improve').click(); await until(() => !improving.job, 'the second rewrite');
      assert(els.input.value === 'plz book tabel for 4 on jan 12', 'a rewrite that lost details was used');
      improveReplies = [];
      els.input.value = ''; autosize();
      assert($('#improve').disabled && $('#improve-note').hidden, 'the note or button stayed on with an empty box');
    });
    const planned = ['Make the page', 'Test the page', 'Write a summary'];
    await test('Plan first: nothing starts until you agree, and your changes to the plan are used', async () => {
      settings.planApproval = true; planReply = planned;
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      const n = calls.length;
      agentScript = [{ content: 'All done.' }];
      send('Please build a small web page for my shop and test it');
      const card = await until(() => document.querySelector('.tool.ask'), 'the plan');
      assert(card.textContent.includes('Start with this plan?') && card.querySelectorAll('li').length === 3, 'the plan is not shown');
      await sleep(60);
      assert(!calls.slice(n).some((c) => c.body?.tools?.length), 'work started before the OK');
      card.querySelector('[data-approve="edit"]').click(); await sleep(30);
      const box = document.querySelector('.plan-edit');
      box.value = '1. Make the page\n- Use blue\n'; box.dispatchEvent(new Event('input', { bubbles: true }));
      const id = current.id; newChat(); openChat(id);  // looking at another chat must not lose the changes
      assert(document.querySelector('.plan-edit')?.value.includes('Use blue'), 'the changes were lost');
      document.querySelector('.tool.ask [data-approve="once"]').click();
      await finished();
      assert(current.code.plan.map((x) => x.step).join('|') === 'Make the page|Use blue', `plan used: ${JSON.stringify(current.code.plan)}`);
      const sys = calls.filter((c) => c.body?.tools?.length).at(-1).body.messages[0].content;
      assert(sys.includes('Use blue') && sys.includes('approved this plan') && !sys.includes('Test the page'), 'the model was not given the approved plan');
      assert(!current.messages.at(-1).steps.some((x) => 'draft' in x), 'leftovers were saved');
    });
    await test('Plan first: Cancel stops everything, and turned off it does not ask', async () => {
      newChat(); setCodeRoot('/tmp/qwen-selftest');
      let n = calls.length;
      send('Please build a small web page for my shop and test it');
      (await until(() => document.querySelector('.tool.ask'), 'the plan')).querySelector('[data-approve="deny"]').click();
      await finished();
      assert(lastReply() === PLAN_CANCELLED && !calls.slice(n).some((c) => c.body?.tools?.length), 'something ran after Cancel');
      settings.planApproval = false; n = calls.length;
      newChat(); setCodeRoot('/tmp/qwen-selftest'); agentScript = [{ content: 'Done.' }, { content: 'Done.' }];
      send('Please build a small web page for my shop and test it'); await finished();
      assert(calls.slice(n).some((c) => c.body?.tools?.length) && lastReply() === 'Done.', 'it did not go straight to work');
      planReply = null;
    });
    await test('Separate check: a problem goes back to be fixed, is checked again, and what is left is shown', async () => {
      settings.checker = true;
      const write = (content) => ({ content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'c.txt', content } } }] });
      const look = { content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'c.txt' } } }] };
      const verdict = (p) => ({ requirements: [{ requirement: 'c.txt says hello', evidence: 'line 1', result: 'met' }], defects: p ? [{ where: 'c.txt', example: 'line 1', problem: p, certain: true }, { where: 'c.txt', example: '', problem: 'just a hunch', certain: false }] : [] });
      const run = async (verdicts) => {
        newChat(); setCodeRoot('/tmp/qwen-selftest'); current = null; codeDraft = '/tmp/qwen-selftest';
        checkerReplies = verdicts;
        agentScript = [write('helo'), look, { content: 'Made it.' }, write('hello'), look, { content: 'Fixed it.' }];
        send('Make c.txt'); await until(() => document.querySelector('.tool.ask'), 'the approval');
        document.querySelector('.tool.ask [data-approve="always"]').click();
        await finished(); agentScript = [];
        return document.querySelector('.checked')?.textContent || '';
      };
      let line = await run([verdict('it says helo'), verdict('')]);
      const m = current.messages.at(-1);
      assert(lastReply() === 'Fixed it.' && line.includes('found and fixed'), `after a fix: ${line} / ${lastReply()}`);
      const sent = m.trail.find((x) => x.role === 'user' && x.content.includes('separate checker'))?.content || '';
      assert(sent.includes('it says helo') && !sent.includes('hunch'), 'the problem was not passed on, or a guess was');
      const asked = calls.filter((c) => c.body?.messages?.[0]?.content === CHECKER_PROMPT).at(-1).body.messages;
      assert(asked.length === 2 && asked[1].content.includes('Make c.txt') && asked[1].content.includes('<file path="c.txt">'), 'the checker did not get the request and the file');
      line = await run([verdict('it says helo'), verdict('still wrong')]);
      assert(line.includes('still reports') && line.includes('still wrong'), 'a problem that is left is not shown');
      settings.checker = false; const n = calls.length;
      line = await run([verdict('x')]);
      assert(!line && !calls.slice(n).some((c) => c.body?.messages?.[0]?.content === CHECKER_PROMPT), 'it checked although it is off');
      checkerReplies = [];
    });

    await test('No errors in the page during the test', async () => {
      assert(!errors.length, errors.slice(0, 3).join(' | '));
    });
  } finally {
    // ---- put everything back
    window.fetch = realFetch;
    controller?.abort();
    voice.finishing = null; voice.sendWhenDone = false;
    for (const [k, v] of Object.entries(saved)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
    for (const k of Object.keys(settings)) delete settings[k];
    Object.assign(settings, savedSettings);
    chats = store.get('qc.chats', []); current = null; codeDraft = null;
    renderList(); newChat(); updateCodeUI(); updateAccountsUI(); refreshConnectors();
    embedOff = false; await indexing; tidyIndex();
  }
  // Check the restore stuck (nothing late wrote test data back)
  const lateWrites = [], realSet = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) { if (k === 'qc.chats') lateWrites.push(new Error().stack.split('\n').slice(2, 7).map((x) => x.trim()).join(' < ')); return realSet.call(this, k, v); };
  await sleep(1500);
  Storage.prototype.setItem = realSet;
  await test('Your chats and settings were put back', async () => {
    const now = Object.fromEntries(KEYS.map((k) => [k, localStorage.getItem(k)]));
    for (const k of Object.keys(saved)) assert(now[k] === saved[k], `${k} differs after the test (${String(now[k]).length} vs ${String(saved[k]).length} chars)${lateWrites.length ? '; late write from: ' + lateWrites[0] : '; no late write, so the restore itself is off'}${(() => { const x = String(now[k]), y = String(saved[k]); let i = 0; while (i < x.length && x[i] === y[i]) i++; return ` — first difference at ${i}: now "…${x.slice(Math.max(0, i - 60), i + 60)}…" vs before "…${y.slice(Math.max(0, i - 60), i + 60)}…"`; })()}`);
  });
  const passed = results.filter((r) => r.ok).length, failed = results.length - passed;
  panel.querySelector('#st-sum').textContent = `${passed}/${results.length} passed${failed ? `, ${failed} failed` : ''}`;
  window.__selftest = { passed, failed, results };
})();
