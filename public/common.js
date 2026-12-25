const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const SHAPES = ['▲', '◆', '●', '■'];
const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const socket = io();
let endsAt = 0;
socket.on('state', s => { endsAt = Date.now() + s.left; render(s); tick(); });
function tick() { const t = $('#timer'); if (t) t.textContent = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)); }
setInterval(tick, 250);
const board = (list, n = 10) => `<ol class="board">${list.slice(0, n).map(p => `<li><span>${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}</ol>`;
setInterval(() => { const b = $('#bar'); if (b) b.style.width = Math.max(0, (endsAt - Date.now()) / (b.dataset.d * 10)) + '%'; }, 100);
