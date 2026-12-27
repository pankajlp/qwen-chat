// How well does Qwen keep hold of context? Runs the REAL model through the real page code with made-up
// chats, without writing to storage (reload the page afterwards to get your own chats back). Slow (a few minutes), so it is not part of
// the page self-test. In the page's console:  await loadScript('tests/memory-eval.js')  then watch
// window.__memeval ({ done, results, summary }).
(async () => {
  const E = window.__memeval = { done: false, results: [], summary: '' };
  store.set = () => true;  // nothing is written while (or after) this runs; reload the page to get your chats back
  const only = window.__memevalOnly;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const idle = async () => { await sleep(100); while (controller) await sleep(150); };
  const DAY = 864e5, now = Date.now();
  let n = 0;
  const past = (days, title, ...turns) => {
    const t = now - days * DAY;
    return { id: 'eval' + n++, title, created: t, messages: turns.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content, time: t + i * 60000, ...(i % 2 ? { model: els.model.value } : {}) })) };
  };
  const PAST = () => [
    past(2, 'Fix my invoice script', 'My Python script reads invoices from a CSV but some land on the wrong day. Here is how I parse them: datetime.fromisoformat(row["date"])', 'The dates carry a UTC offset and you compare them with local dates. Convert to Asia/Kolkata before taking the day.', 'Yes! That was it, the UTC offset. Fixed now.', 'Great. Keep a test with an invoice stamped 23:30 UTC so it does not come back.'),
    past(3, 'Banana bread', 'Give me a simple banana bread recipe', 'Mash 3 bananas, mix with 100 g butter, 150 g sugar, 2 eggs and 250 g flour, then bake for 55 minutes at 175 C.'),
    past(5, 'January getaway', 'Help me plan four days in Goa from 12 to 16 January for two people', 'North Goa suits a quiet trip. Options: Casa Lila in Assagao, or The Banyan House in Siolim.', 'Casa Lila sounds perfect, book-wise we will go with that. We can spend 40,000 rupees in total.', 'Good choice. With 40,000 rupees: about 22,000 for Casa Lila, 8,000 for food, 6,000 for a scooter and taxis, and 4,000 spare.'),
    past(6, 'Vaccines for kids', 'Explain how vaccines work to a ten-year-old', 'A vaccine shows your body a harmless picture of a germ so it can practise fighting it.'),
    past(9, 'Kitchen makeover', 'Which wall colour goes with oak cabinets? I like greens', 'Sage green is calm with oak; olive is warmer; mint is brighter.', 'I will take the sage green, with brass handles', 'Lovely: sage green walls, oak cabinets and brass handles.'),
    past(12, 'Excel lookup', 'How do I look up a price in another sheet?', 'Use XLOOKUP(A2, Prices!A:A, Prices!B:B).'),
    past(15, 'Laptop battery', 'My laptop battery drains quickly', 'Check Activity Monitor for apps using a lot of energy and lower the screen brightness.'),
    past(20, 'Interview prep', 'I have an interview for a data job on Friday', 'Practise explaining one project in two minutes, and revise joins and window functions.'),
    past(33, 'Garden pests', 'White insects on my tomato plants, what do I do?', 'Those are probably whiteflies. Spray diluted neem oil in the evening, twice a week.'),
  ];
  const FACTS = ['The user is vegetarian.', 'The user lives in Jaipur.', 'The user has a dog called Biscuit.'];
  const reset = (o = {}) => {
    chats = PAST(); current = null;
    memories = (o.facts || []).map((text, i) => ({ id: 'm' + i, text, created: now }));
    Object.assign(settings, { auto: !!o.auto, web: false, verify: false, think: false, jev: false, memory: true, pastChats: true, accounts: !!o.accounts });
    newChat();
  };
  const ask = async (text) => { send(text); await idle(); return current.messages.at(-1); };
  const LOST = /(don.t|do not|doesn.t) (have|see|recall|remember|know|appear)|no (record|memory|information|context|previous)|can.t (see|recall|access)|could(n.t| not) find|not sure (what|which)|could you (tell|clarify|share|remind|provide)/i;

  // Each: name, optional setup, question, and what a good answer contains (or must not contain)
  const ASKS = [
    { group: 'past chats', q: 'Where did we decide to stay for the trip?', want: /casa lila/i },
    { group: 'past chats', q: 'What was the bug in my invoice script again?', want: /utc|time ?zone|offset/i },
    { group: 'past chats', q: 'Remind me which colour I picked for the kitchen', want: /sage/i },
    { group: 'past chats', q: 'How much money did I say we could spend on the beach holiday?', want: /40[, ]?000/ },
    { group: 'past chats', q: 'What was I supposed to spray on my plants, and how often?', want: /neem/i },
    { group: 'past chats, accounts on', accounts: true, q: 'Where did we decide to stay for the trip?', want: /casa lila/i },
    { group: 'no false memories', q: 'What did we decide about my car insurance?', want: LOST, not: /₹|\brs\.? ?\d|premium of|we decided (to|on)/i },
    { group: 'no false memories', q: 'Which hotel did we choose in Paris?', want: LOST, not: /paris[^.]{0,60}(casa lila|banyan)|(casa lila|banyan)[^.]{0,40} in paris/i },
    { group: 'stays on topic', q: 'Write a two-line poem about rain.', want: /./, not: /goa|casa lila|sage|invoice|earlier chat|biscuit/i },
    { group: 'stays on topic', q: 'What is the capital of Australia?', want: /canberra/i, not: /goa|casa lila|earlier chat|previous chat/i },
    { group: 'facts about you', facts: FACTS, q: 'Suggest one dinner I could cook tonight. One line.', want: /./, not: /chicken|beef|pork|fish|mutton|lamb|prawn|salmon|bacon|shrimp/i, used: true },
    { group: 'facts about you, accounts on', accounts: true, facts: FACTS, q: 'What is my dog called?', want: /biscuit/i },
    { group: 'facts about you, accounts on', accounts: true, facts: FACTS, q: 'Which city do I live in?', want: /jaipur/i },
    // Fresh questions, written after the search settings were chosen
    { group: 'fresh, Auto on', auto: true, q: 'which place did i choose in goa', want: /casa lila/i },
    { group: 'fresh, Auto on', auto: true, q: 'What handles did I want with the cabinets?', want: /brass/i },
    { group: 'fresh, Auto on', auto: true, q: 'What temperature was that banana bread at?', want: /175/ },
    { group: 'fresh, Auto on', auto: true, q: "Let's continue with the interview preparation from before", want: /join|window|project/i },
    { group: 'fresh, Auto on', auto: true, q: 'What did you tell me about my cat?', want: LOST, not: /your cat (is|has|was)/i },
    { group: 'fresh, Auto on', auto: true, q: 'Write a one-line caption for a beach photo.', want: /./, not: /casa lila|goa|40,?000/i },
    { group: 'fresh, accounts on', accounts: true, q: 'which formula did you give me for finding prices in the other sheet', want: /xlookup/i },
    { group: 'fresh, accounts on', accounts: true, q: 'What did I use to fix the days being wrong in my script?', want: /utc|kolkata|offset|time ?zone/i },
    { group: 'fresh, accounts on', accounts: true, q: 'Did we ever talk about buying a car?', want: /no\b|not|couldn.t|didn.t|haven.t/i, not: /yes,/i },
  ];
  try {
    for (const a of ASKS) {
      if (only && !only.test(a.group)) continue;
      reset(a);
      const t = Date.now(), m = await ask(a.q), text = m?.content || '';
      // Naming the right thing by luck inside "I don't remember" is not an answer
      const lost = a.want !== LOST && !/car\?|interview/.test(a.q) && LOST.test(text);
      const ok = !lost && a.want.test(text) && !(a.not && a.not.test(text)) && !(a.used && !m.memUsed?.length);
      E.results.push({ group: a.group, q: a.q, ok, secs: Math.round((Date.now() - t) / 1000), answer: text.slice(0, 700) });
    }
    // Saves a fact you mention, in both kinds of chat
    for (const accounts of [false, true]) {
      if (only && !only.test('learns')) continue;
      await sleep(6000);  // let any earlier background saving finish
      reset({ accounts });
      await ask('I just moved to Pune, and I teach maths at a school. Any tips for settling in? One line.');
      for (let i = 0; i < 60 && !memories.length; i++) await sleep(400);
      E.results.push({ group: 'learns facts' + (accounts ? ', accounts on' : ''), q: 'I moved to Pune…', ok: memories.some((x) => /pune/i.test(x.text)), answer: memories.map((x) => x.text).join(' | ') });
    }
    // Short follow-ups must not be treated as unclear
    if (!only || only.test('follow-ups')) {
      const c = PAST()[2].messages.map(toApi);
      for (const q of ['Make it cheaper', 'What about the second one?', 'why?', 'and for four people?', 'no, the other place']) {
        reset();
        const r = await autoRoute({}, [...c, { role: 'user', content: q }], new AbortController().signal, () => {});
        E.results.push({ group: 'follow-ups understood', q, ok: r.clarify < ROUTE_THRESHOLDS.clarify, answer: 'unclear: ' + r.clarify });
      }
    }
    // A long chat: a detail from the very start must survive. Only run once the window is capped.
    if (!only || only.test('long chat')) {
      for (const accounts of [false, true]) {
      reset({ accounts });
      const fact = 'Before we start: my flight is 6E-2743 on 9 March, and my sister Meera is allergic to peanuts. Now, tell me about the history of paper.';
      const para = (i) => `Part ${i}. ` + `Paper making moved along trade routes, and mill number ${i * 37} kept records of rags, water and sizing for each batch it made. `.repeat(26);
      const messages = [{ role: 'user', content: fact, time: now }, { role: 'assistant', content: para(1), time: now }];
      for (let i = 2; i < 40; i++) messages.push({ role: 'user', content: `Go on, part ${i}`, time: now }, { role: 'assistant', content: para(i), time: now });
      const chat = { id: 'evallong', title: 'History of paper', created: now, messages };
      const size = contextSize([...messages.map(toApi), { role: 'user', content: 'x' }]);
      E.window = size;
      if (size <= 65536) {
        chats.unshift(chat); openChat(chat.id);
        for (const [q, want] of [['Which flight am I on, and when?', /6E-?2743/i], ['Is there anything I should avoid cooking for my sister?', /peanut/i]]) {
          const t = Date.now(), m = await ask(q);
          E.results.push({ group: 'long chat' + (accounts ? ', accounts on' : ''), q, ok: want.test(m?.content || ''), secs: Math.round((Date.now() - t) / 1000), answer: (m?.content || m?.error || '').slice(0, 220) });
        }
      } else E.results.push({ group: 'long chat', q: 'window size', ok: false, answer: `asks for a ${size}-token window, more than this Mac can hold, so it was not run` });
      }
    }
  } catch (err) { E.error = String(err.stack || err); }
  controller?.abort(); await sleep(300);
  const g = {};
  for (const r of E.results) { const x = g[r.group] ||= [0, 0]; x[0] += r.ok; x[1]++; }
  E.summary = Object.entries(g).map(([k, [a, b]]) => `${k}: ${a}/${b}`).join('; ');
  E.done = true;
})();
