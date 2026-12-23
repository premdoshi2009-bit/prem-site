/* "Which one is really me?": someone writes a few words by hand, the page writes the same words from their letters, and the two go on one
   picture for friends to guess. Everything happens in the browser. Loaded only when someone opens the game. */
(function (G) {
const H = G.Hand, { box, mv, map, trace } = H;

// how thick the pen looks: ink area over the length of its edge
function penOf(cs) { let A = 0, P = 0; for (const c of cs) for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; A += (p[0] * q[1] - q[0] * p[1]) / 2; P += Math.hypot(p[0] - q[0], p[1] - q[1]); } return P ? 2 * Math.abs(A) / P : 0; }
const repen = (cs, pen) => { const now = penOf(cs), b = box(cs); if (!now) return cs; const o = H.thick({ pen: now, g: { x: [cs] }, bars: [], lp: [], rp: [], roots: [] }, Math.max(.6, Math.min(1.7, pen / now))).g.x[0]; return mv(o, b.x0 - box(o).x0, 0); };

// ---- how someone writes a line: how joined it is, how it leans, and the room between words ----
const area = c => { let A = 0; for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; A += p[0] * q[1] - q[0] * p[1]; } return A / 2; }, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function slant(cs) { // the lean that stacks the most ink into upright strokes
  const P = []; for (const c of cs) for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length], n = Math.max(1, Math.round(Math.abs(p[1] - q[1]) / 12)); for (let t = 0; t < n; t++) P.push([p[0] + (q[0] - p[0]) * t / n, p[1] + (q[1] - p[1]) * t / n]); }
  let best = 0, top = -1; for (let s = -.4; s <= .8; s += .04) { const h = {}; let v = 0; for (const [x, y] of P) { const k = Math.round((x - s * y) / 24); h[k] = (h[k] || 0) + 1; } for (const k in h) v += h[k] * h[k]; if (v > top) { top = v; best = s; } } return best; }
function habits(cs, text) { const outer = cs.filter(c => area(c) > 0), letters = text.replace(/\s/g, ''), dots = (text.match(/[ij!?:;=%"]/g) || []).length, n = text.trim().split(/\s+/).length - 1, iv = outer.map(c => box([c])).sort((a, b) => a.x0 - b.x0), gaps = []; let end = iv.length ? iv[0].x1 : 0; for (const b of iv) { if (b.x0 > end) gaps.push(b.x0 - end); end = Math.max(end, b.x1); } gaps.sort((a, b) => b - a);
  return { joined: clamp(1 - (outer.length - dots - 1) / Math.max(1, letters.length - 1), 0, 1), lean: slant(cs), space: n && gaps.length >= n ? gaps.slice(0, n).reduce((a, b) => a + b, 0) / n : 0 }; }

function typed(text, bank, seed, like) { // the page's own version, on one line, in the manner of `like`
  const W = new H.Writer(bank, 'normal', seed), j = like ? like.joined : 0; if (like) W.m = { ...W.m, link: j > .12 ? Math.min(.95, j * 1.15) : 0, gap: W.m.gap - 34 * j + like.gap, gs: 12, wob: .6, bounce: 9 }; if (like) { const shape = W.shape.bind(W); W.shape = k => repen(shape(k), bank.pen); } /* one pen for the whole line */ let X = 0, o = []; for (const w of H.words(text)) { const r = W.word(w); if (!r) continue; const b = box(r[0]); o = o.concat(mv(r[0], X - b.x0, 0)); X += b.x1 - b.x0 + (like && like.space ? clamp(like.space, 180, 900) + W.gauss(0, 30) : W.gauss(W.m.space, W.m.ss)); } return o; }
// the page writes the line, copying the size, pen, lean and spacing of the real one so those don't give it away. The letters are always the saved ones.
function match(real, text, bank, seed) { const size = cs => { const b = box(cs); return [Math.max(1, b.x1 - b.x0), Math.max(1, b.y1 - b.y0)]; }, plain = size(typed(text, bank, seed)), r = box(real), now = size(real), f = Math.pow(plain[1] / now[1], .7) * Math.pow(plain[0] / now[0], .3); real = map(real, (x, y) => [(x - r.x0) * f, y * f]);
  const raw = penOf(real), pen = clamp(raw, bank.pen * .8, bank.pen * 1.35); if (Math.abs(raw / pen - 1) > .03) real = repen(real, pen); const mine = H.thick(bank, pen / bank.pen), like = { ...habits(real, text), gap: 0 }, want = size(real)[0]; let made;
  for (let i = 0; i < 5; i++) { made = typed(text, mine, seed, like); const s = clamp(like.lean - slant(made), -.35, .35); made = map(made, (x, y) => [x + y * s, y]); like.gap = clamp(like.gap + (want - size(made)[0]) / Math.max(3, text.replace(/\s/g, '').length) * .8, -55, 90); }
  return { real, made: mv(made, -box(made).x0, 0), big: raw / bank.pen }; } // big: over 1 when the writing was small, so its pen looks thick

// ---- the picture ----
const SITE = 'premdoshi.com/handwriting', FONT = '"Instrument Sans", system-ui, sans-serif';
function picture(c, o, ink, answer) { // o: { a, b } in letter units, and which one is by hand
  const x = c.getContext('2d'), W = c.width = 1080, Hh = c.height = 1350, bs = [o.a, o.b].map(box), k = Math.min(...bs.map(b => Math.min(800 / (b.x1 - b.x0), 250 / (Math.max(b.y1, 430) - Math.min(b.y0, -120))))); x.fillStyle = '#e2e2df'; x.fillRect(0, 0, W, Hh); x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  x.fillStyle = '#1a1b1e'; x.font = `600 76px ${FONT}`; x.fillText(answer ? 'Did you get it?' : 'Which one is really me?', W / 2, 150); x.fillStyle = '#54565b'; x.font = `400 36px ${FONT}`; x.fillText('I wrote one by hand. The other one is typed.', W / 2, 216);
  [o.a, o.b].forEach((cs, i) => { const y = 280 + i * 460, b = bs[i], hand = o.hand === 'ab'[i], line = y + 262; x.save(); x.translate(W / 2, y + 200); x.rotate([-.008, .007][i]); x.translate(-W / 2, -y - 200); x.shadowColor = 'rgb(0 0 0 / .16)'; x.shadowBlur = 36; x.shadowOffsetY = 12; x.fillStyle = '#fff'; x.fillRect(60, y, 960, 400); x.shadowColor = 'transparent';
    x.lineWidth = 2.5; x.strokeStyle = '#b9cfea'; for (let n = -1; n < 2; n++) { const Y = line + n * 104; x.beginPath(); x.moveTo(60, Y); x.lineTo(1020, Y); x.stroke(); } x.strokeStyle = '#eda9ad'; x.beginPath(); x.moveTo(160, y); x.lineTo(160, y + 400); x.stroke();
    x.fillStyle = answer && hand ? '#2340c4' : '#1a1b1e'; x.font = `600 56px ${FONT}`; x.fillText('AB'[i], 110, y + 92); if (answer) { x.textAlign = 'right'; x.font = `600 34px ${FONT}`; x.fillStyle = hand ? '#2340c4' : '#54565b'; x.fillText(hand ? 'By hand' : 'Typed', 990, y + 82); x.textAlign = 'center'; }
    const ox = 180 + (820 - (b.x1 - b.x0) * k) / 2 - b.x0 * k; x.fillStyle = ink; x.beginPath(); for (const q of cs) trace(q.map(p => [p[0] * k + ox, line - p[1] * k]), (a, d) => x.moveTo(a, d), (...a) => x.bezierCurveTo(...a)); x.fill(); x.restore(); });
  x.fillStyle = '#1a1b1e'; x.font = `500 38px ${FONT}`; x.fillText(`Make your own, free: ${SITE}`, W / 2, 1272); }

// ---- the pad and the buttons ----
const $ = i => document.getElementById(i), tell = t => { $('gameMsg').textContent = t; }, PW = 360, PH = 120, BASE = 80, XHT = 30, PEN = 5.4 * XHT / 40, Q = 4; // the pen is as thick next to these letters as it was next to the ones on the letter pad
const IDEAS = ['thank you', 'see you soon', 'miss you', 'good morning', 'love you mom', 'hi grandma']; let kit, lines = [], cur = null, set = null, idea = 0, answer = false;
function paint() { const c = $('gamePad'), x = c.getContext('2d'); c.width = PW * Q; c.height = PH * Q; x.strokeStyle = '#9ebde0'; x.lineWidth = 3; x.beginPath(); x.moveTo(0, BASE * Q); x.lineTo(c.width, BASE * Q); x.stroke(); x.setLineDash([10, 12]); x.lineWidth = 1.5; x.beginPath(); x.moveTo(0, (BASE - XHT) * Q); x.lineTo(c.width, (BASE - XHT) * Q); x.stroke(); x.setLineDash([]); kit.strokes(x, Q, '#1a1a21', lines, PEN); $('gameUndo').disabled = $('gameWipe').disabled = $('gameGo').disabled = !lines.length; }
function shapes() { // the strokes as outlines, made the same way as the saved letters
  const q = 80 / XHT, w = Math.round(PW * q), h = Math.round(PH * q), c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); kit.strokes(x, q, '#000', lines, PEN); const d = x.getImageData(0, 0, w, h).data, F = new Float32Array(w * h); for (let i = 0; i < F.length; i++) F[i] = 1 - d[i * 4] / 255; return G.Sheets.outlineField(F, w, h, .5, BASE * q, 1); }
const words = () => $('gameText').value.trim().replace(/\s+/g, ' ');
const step = show => { $('gameDraw').hidden = show; $('gameShow').hidden = !show; };
function show() { picture($('gamePic'), set, kit.ink, answer); $('gameAns').textContent = answer ? 'Hide the answer' : 'Show the answer'; $('gameAns').setAttribute('aria-pressed', answer); $('gameSay').textContent = answer ? `${set.hand.toUpperCase()} is the one you wrote by hand. Send this one after they guess.` : 'Send this to a friend and ask them to pick A or B.'; }
async function make() { const t = words(), none = t ? H.missing(t, kit.own) : []; if (!t) return tell('Type the words you\'re going to write first.'); if (none.length) return tell(`You haven't added these yet: ${none.join(' ')}. Pick other words, or add them first.`);
  const cs = shapes(); if (!cs) return tell('That was too small to use. Try it bigger.'); const m = match(cs, t, kit.own, Math.floor(Math.random() * 1e9)); if (m.big > 1.6) return tell('Your writing is a lot smaller than the letters you saved. Clear it and write a bit bigger.');
  const first = Math.random() < .5; set = { a: first ? m.real : m.made, b: first ? m.made : m.real, hand: first ? 'a' : 'b' }; answer = false; tell(''); try { await Promise.all([`600 76px`, `500 38px`, `400 36px`].map(f => document.fonts.load(`${f} ${FONT}`))); } catch {} step(true); show(); $('game').scrollTop = 0; }
const file = () => answer ? 'which-one-answer.png' : 'which-one-is-me.png';
function wire() { const c = $('gamePad'), pt = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * PW, (e.clientY - r.top) / r.height * PH, e.pointerType === 'pen' && e.pressure ? .65 + e.pressure * .7 : 1]; };
  for (const t of ['touchstart', 'touchmove']) c.addEventListener(t, e => { if (e.cancelable) e.preventDefault(); }, { passive: false }); // iPhone Safari scrolls mid-word otherwise
  c.onpointerdown = e => { e.preventDefault(); $('gameText').blur(); cur = [pt(e)]; lines.push(cur); try { c.setPointerCapture(e.pointerId); } catch {} paint(); }; c.onpointermove = e => { if (!cur) return; for (const v of e.getCoalescedEvents && e.getCoalescedEvents().length ? e.getCoalescedEvents() : [e]) { const p = pt(v), l = cur[cur.length - 1]; if (Math.hypot(p[0] - l[0], p[1] - l[1]) > .5) cur.push(p); } paint(); }; c.onpointerup = c.onpointercancel = () => cur = null;
  $('gameUndo').onclick = () => { lines.pop(); paint(); }; $('gameWipe').onclick = () => { lines = []; tell(''); paint(); }; $('gameNew').onclick = () => { idea++; $('gameText').value = IDEAS[idea % IDEAS.length]; lines = []; tell(''); paint(); }; $('gameText').onkeydown = e => { if (e.key === 'Enter') $('gameText').blur(); };
  $('gameGo').onclick = make; $('gameX').onclick = () => $('game').close(); $('gameAns').onclick = () => { answer = !answer; tell(''); show(); }; $('gameBack').onclick = () => { lines = []; tell(''); step(false); paint(); };
  $('gameSave').onclick = async () => kit.save(file(), await kit.blob($('gamePic'), 'image/png'), null, 'gameMsg');
  $('gameShare').onclick = async () => { try { await navigator.share({ files: [new File([await kit.blob($('gamePic'), 'image/png')], file(), { type: 'image/png' })] }); tell(''); } catch (e) { if (e.name !== 'AbortError') tell('Sharing didn\'t work here. Save the picture instead.'); } }; }
let ready = false; function open(k) { kit = k; if (!ready) { ready = true; wire(); $('gameText').value = IDEAS[0]; } $('gameShare').hidden = !k.canShare; $('gameSave').classList.toggle('main', !k.canShare); lines = []; tell(''); step(false); $('game').showModal(); paint(); $('gameX').blur(); }

G.HandGame = { open, match, habits, penOf, picture };
})(typeof window === 'undefined' ? globalThis : window);
