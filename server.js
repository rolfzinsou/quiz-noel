const express = require('express'), http = require('http'), path = require('path');
const { Server } = require('socket.io'), QR = require('qrcode'), crypto = require('crypto'), os = require('os');
const packs = require('./packs.json');
const app = express(), server = http.createServer(app), io = new Server(server);
const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { extensions: ['html'] }));
app.get('/', (q, r) => r.redirect('/tv'));
const rooms = new Map();

const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
// question source : [texte, bonne, fausse, fausse, fausse]
const build = list => list.map(([q, ...c]) => { const s = shuffle([...c]); return { q, choices: s, good: s.indexOf(c[0]) }; });
const ranking = r => [...r.players.values()].sort((a, b) => b.score - a.score);

function view(r, role, id) {
  const shown = r.phase === 'reveal' || r.phase === 'end', cur = r.questions[r.i], all = ranking(r);
  const v = { code: r.code, phase: r.phase, i: r.i, total: r.questions.length, duration: r.duration,
    left: Math.max(0, r.end - Date.now()), count: all.filter(p => p.answer !== null).length,
    players: all.map(p => ({ name: p.name, score: p.score, ...(shown && { ok: p.ok, pick: p.answer }) })) };
  if (cur && r.phase !== 'lobby') Object.assign(v, { q: cur.q, choices: cur.choices });
  if (shown && cur) v.good = cur.good;
  if (r.phase === 'end') v.history = r.history || [];
  if (role === 'tv') Object.assign(v, { pin: r.pin, url: r.url, qr: r.qr });
  const p = r.players.get(id);
  if (p) v.me = { name: p.name, score: p.score, rank: 1 + all.filter(x => x.score > p.score).length, answer: p.answer, ok: p.ok, gain: p.gain };
  return v;
}
async function send(r) {
  r.touched = Date.now();
  for (const s of await io.in(r.code).fetchSockets()) s.emit('state', view(r, s.data.role, s.data.id));
}
function reveal(r) {
  if (r.phase !== 'question') return;
  clearTimeout(r.timer);
  for (const p of r.players.values()) if (p.answer === null) { p.ok = false; p.gain = 0; }
  const cur = r.questions[r.i];
  r.history.push({ q: cur.q, a: cur.choices[cur.good], ok: ranking(r).filter(p => p.ok).map(p => p.name) });
  r.phase = 'reveal'; send(r);
}
function ask(r) {
  if (r.i >= r.questions.length) { r.phase = 'end'; return send(r); }
  for (const p of r.players.values()) Object.assign(p, { answer: null, ok: false, gain: 0 });
  r.phase = 'question'; r.end = Date.now() + r.duration * 1000;
  r.timer = setTimeout(() => reveal(r), r.duration * 1000); send(r);
}

io.on('connection', socket => {
  const on = (ev, fn) => socket.on(ev, async (data, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    try { await fn(data || {}, reply); } catch (e) { reply({ error: e.message }); }
  });
  const find = code => { const r = rooms.get(String(code || '').toUpperCase().trim()); if (!r) throw Error('Partie introuvable'); return r; };
  const enter = (r, role, id) => { for (const x of socket.rooms) if (x !== socket.id) socket.leave(x); Object.assign(socket.data, { code: r.code, role, id }); socket.join(r.code); };
  const checkPin = (r, pin) => { if (String(pin) !== r.pin) throw Error('Code admin incorrect'); };

  on('tv:create', async ({ origin }, cb) => {
    let code; do code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[crypto.randomInt(24)]).join(''); while (rooms.has(code));
    const r = { code, pin: String(crypto.randomInt(1000, 10000)), players: new Map(), questions: [], i: 0, phase: 'lobby', end: 0, duration: 20 };
    const ip = Object.values(os.networkInterfaces()).flat().find(n => n.family === 'IPv4' && !n.internal);
    if (ip) origin = String(origin).replace(/\/\/(localhost|127\.0\.0\.1)/, '//' + ip.address);
    r.url = `${origin}/play?code=${code}`; r.qr = await QR.toDataURL(r.url, { width: 360, margin: 1 });
    rooms.set(code, r); enter(r, 'tv'); cb({ code, pin: r.pin, packs: ['Aléatoire', ...Object.keys(packs)] }); send(r);
  });
  on('tv:join', ({ code, pin }, cb) => {
    const r = find(code); checkPin(r, pin); enter(r, 'tv'); cb({ packs: ['Aléatoire', ...Object.keys(packs)] }); send(r);
  });
  on('play:join', ({ code, name, id }, cb) => {
    const r = find(code); let p = r.players.get(id);
    if (!p) {
      name = String(name || '').trim().slice(0, 16);
      if (!name) throw Error('Entre ton prénom');
      if ([...r.players.values()].some(x => x.name.toLowerCase() === name.toLowerCase())) throw Error('Prénom déjà pris');
      id = crypto.randomUUID(); p = { name, score: 0, answer: null, ok: false, gain: 0 }; r.players.set(id, p);
    }
    enter(r, 'play', id); cb({ id, code: r.code, name: p.name }); send(r);
  });
  on('play:answer', ({ choice }) => {
    const r = find(socket.data.code), p = r.players.get(socket.data.id);
    if (!p || r.phase !== 'question' || p.answer !== null || ![0, 1, 2, 3].includes(choice)) return;
    p.answer = choice; p.ok = choice === r.questions[r.i].good;
    p.gain = p.ok ? 1 : 0; p.score += p.gain;
    send(r);
  });
  on('admin:start', ({ pack, custom, duration, amount }, cb) => {
    const r = find(socket.data.code); if (socket.data.role !== 'tv') return;
    let list = pack === 'Aléatoire' ? Object.values(packs).flat() : packs[pack];
    if (custom && custom.trim()) {
      list = custom.trim().split('\n').filter(l => l.trim()).map((l, n) => {
        const x = l.split('|').map(s => s.trim());
        if (x.length !== 5 || x.some(s => !s)) throw Error(`Ligne ${n + 1} : question | bonne | fausse | fausse | fausse`);
        return x;
      });
    } else if (list) {
      const n = Math.min(+amount || 10, list.length);
      r.used ||= new Set();
      let fresh = list.filter(x => !r.used.has(x[0]));
      if (fresh.length < n) { r.used.clear(); fresh = list; }
      list = shuffle([...fresh]).slice(0, n);
      list.forEach(x => r.used.add(x[0]));
    }
    if (!list) throw Error('Choisis un pack');
    clearTimeout(r.timer);
    for (const p of r.players.values()) p.score = 0;
    r.questions = build(list); r.duration = Math.min(90, Math.max(5, +duration || 20)); r.i = 0; r.history = []; ask(r); cb({});
  });
  on('admin:action', ({ action }) => {
    const r = find(socket.data.code); if (socket.data.role !== 'tv') return;
    if (action === 'reveal') reveal(r);
    else if (action === 'next' && r.phase === 'reveal') { r.i++; ask(r); }
    else if (action === 'end') { clearTimeout(r.timer); r.phase = 'end'; send(r); }
    else if (action === 'lobby') { clearTimeout(r.timer); r.phase = 'lobby'; r.i = 0; send(r); }
  });
});
setInterval(() => { for (const [c, r] of rooms) if (Date.now() - r.touched > 6 * 3600e3) rooms.delete(c); }, 600e3);
server.listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
