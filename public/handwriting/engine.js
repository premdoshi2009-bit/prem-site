/* Writing engine: turns a bank of someone's letters into pages. Units: lowercase height = 430, y up, baseline = 0.
   bank = {g:{key:[contours,...]}, roots:[{cs,xc,yc}], bars:[cs], lp:[cs], rp:[cs]}; contour = [[x,y],...] */
(function (G) {
const XH = 430, AXIS = XH * .5, OPS = '=≠≈+−×÷<>≤≥±→';
const MODES = { // whole-word chance, pull toward joined pieces, wobble, bounce, size drift, letter gap, word gap, line slope, ragged edge,
  // lean (forward slant), squash (width), fade (letters shrink toward the end of a word), link (chance of a connecting stroke), tidy (pull onto the line and to one size), vary (how far each letter is reshaped from the one it's based on)
  neat: { word: 0, join: -9, wob: .3, bounce: 3, size: .008, gap: 74, gs: 4, space: 500, ss: 16, slope: .0004, edge: .6, lean: 0, squash: 1.04, fade: 0, link: 0, tidy: .9 },
  normal: { word: .4, join: -.3, wob: .42, bounce: 5, size: .012, gap: 58, gs: 6, space: 460, ss: 26, slope: .001, edge: 1.2, lean: .02, squash: 1, fade: 0, link: 0, tidy: .75, vary: 20 },
  sloppy: { word: .97, join: .6, wob: 1.95, bounce: 54, size: .12, gap: 58, gs: 34, space: 330, ss: 120, slope: .013, edge: 10, lean: .45, squash: 1.1, flat: .84, fade: .32, link: .94, tidy: 0, vary: 18 } };
const PAPERS = { // points: width, height, line pitch, first baseline, left, right margin, letter height in mm
  lined: [612, 792, 20.126, 90.71, 87.87, 25.5, 2.75], grid: [612, 792, 20.126, 90.71, 56.69, 25.5, 2.75],
  blank: [612, 792, 20.126, 90.71, 56.69, 25.5, 2.75], notebook: [455.04, 588.45, 16, 47.6, 14.2, 20, 2] };

const pts = cs => [].concat(...cs), mv = (cs, dx, dy) => cs.map(c => c.map(p => [p[0] + dx, p[1] + dy]));
const map = (cs, f) => cs.map(c => c.map(p => f(p[0], p[1])));
function box(cs) { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const q of cs) for (const p of q) { if (p[0] < a) a = p[0]; if (p[0] > c) c = p[0]; if (p[1] < b) b = p[1]; if (p[1] > d) d = p[1]; } return { x0: a, y0: b, x1: c, y1: d }; }
function fitLine(P) { const n = P.length || 1; let sx = 0, sy = 0, xx = 0, xy = 0; for (const [x, y] of P) { sx += x; sy += y; xx += x * x; xy += x * y; } const d = n * xx - sx * sx, k = d ? (n * xy - sx * sy) / d : 0; return [k, (sy - k * sx) / n]; }
const area = c => { let A = 0; for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; A += (p[0] * q[1] - q[0] * p[1]) / 2; } return A; };
// ---- pen thickness: moves every edge of the ink out or in, and slows down where a gap or a thin stroke would close up ----
function edge(cs, d) {
  const S = []; cs.forEach((c, n) => c.forEach((p, i) => { const q = c[(i + 1) % c.length]; S.push([p[0], p[1], q[0] - p[0], q[1] - p[1], n, i]); })); const way = Math.sign(d), max = Math.abs(d);
  return cs.map((c, n) => { const L = c.length, dir = [], far = c.map((p, i) => { const a = c[(i + L - 1) % L], b = c[(i + 1) % L], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[1] - a[1]) / l * way, uy = -(b[0] - a[0]) / l * way; dir.push([ux, uy]); let near = max / .3;
      for (const s of S) { if (s[4] === n && (s[5] === i || s[5] === (i + L - 1) % L)) continue; const den = ux * s[3] - uy * s[2]; if (Math.abs(den) < 1e-9) continue; const wx = s[0] - p[0], wy = s[1] - p[1], t = (wx * s[3] - wy * s[2]) / den; if (t <= 0 || t >= near) continue; const u = (wx * uy - wy * ux) / den; if (u >= 0 && u <= 1) near = t; } return Math.min(max, near * .3); });
    const even = far.map((v, i) => Math.min(v, (far[(i + L - 1) % L] + v * 2 + far[(i + 1) % L]) / 4)); return c.map((p, i) => [p[0] + dir[i][0] * even[i], p[1] + dir[i][1] * even[i]]); }); }
function thick(b, t) { // the same letters written with a thinner (t < 1) or thicker (t > 1) pen
  if (!b || !(Math.abs(t - 1) > .01)) return b; const d = b.pen * (t - 1) / 2, to = (cs, low) => { const e = edge(cs, d), q = box(e); return mv(e, -q.x0, low ? -q.y0 : 0); }, all = (v, low) => (v || []).map(cs => to(cs, low)), g = {}; for (const k in b.g) g[k] = all(b.g[k]);
  return { ...b, g, pen: b.pen * t, bars: all(b.bars), lp: all(b.lp, true), rp: all(b.rp, true), roots: b.roots.map(r => { const e = edge(r.cs, d), q = box(e); return { cs: mv(e, -q.x0, -q.y0), xc: r.xc - q.x0, yc: r.yc - q.y0 }; }) }; }
const NB = 79;
function prof(cs) { // left and right silhouette by height band
  const L = new Float64Array(NB).fill(1e4), R = new Float64Array(NB).fill(-1e4);
  const put = (x, y) => { const i0 = Math.max(0, Math.min(NB - 1, Math.round((y + 520) / 20))); for (let j = -3; j < 4; j++) { const i = Math.max(0, Math.min(NB - 1, i0 + j)), s = Math.abs(j) * 7; if (x + s < L[i]) L[i] = x + s; if (x - s > R[i]) R[i] = x - s; } };
  for (const c of cs) for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; put(p[0], p[1]); put((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }
  return [L, R]; }
const clear = (L, R) => { let m = 1e9; for (let i = 0; i < NB; i++) m = Math.min(m, L[i] - R[i]); return m; };
function outline(P, w) { // a pen stroke along a polyline, used only when a person gave no sample of a simple mark
  const n = P.length, a = [], b = []; const Q = []; for (let i = 0; i < n - 1; i++) for (let t = 0, d = Math.min(.5, 22 / Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1])); t < 1 - d / 2; t += d) Q.push([P[i][0] + (P[i + 1][0] - P[i][0]) * t, P[i][1] + (P[i + 1][1] - P[i][1]) * t]); Q.push(P[n - 1]);
  Q.forEach((p, i) => { const u = Q[Math.max(0, i - 1)], v = Q[Math.min(Q.length - 1, i + 1)], l = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1, nx = -(v[1] - u[1]) / l * w / 2, ny = (v[0] - u[0]) / l * w / 2; a.push([p[0] + nx, p[1] + ny]); b.unshift([p[0] - nx, p[1] - ny]); });
  const o = a.concat(b); return area(o) < 0 ? o.reverse() : o; }

// ---- accented letters: the person's own letter plus a small mark in their pen, so nobody has to draw them ----
// strokes for each mark, centred on x = 0 and resting on y = 0; a single point is a dot
const MARKS = { '\u0300': [[[-48, 105], [38, 0]]], '\u0301': [[[-38, 0], [48, 105]]], '\u0302': [[[-78, 0], [0, 90], [78, 0]]], '\u0303': [[[-100, 15], [-50, 62], [0, 38], [50, 12], [100, 60]]], '\u0304': [[[-85, 20], [85, 28]]], '\u0306': [[[-75, 75], [-35, 12], [35, 12], [75, 75]]], '\u0307': [[[0, 30]]], '\u0308': [[[-66, 30]], [[66, 36]]], '\u030a': [[[0, 0], [42, 16], [54, 52], [34, 90], [0, 102], [-36, 88], [-52, 50], [-38, 14], [4, 0]]], '\u030b': [[[-80, 0], [-20, 105]], [[20, 0], [80, 105]]], '\u030c': [[[-78, 90], [0, 0], [78, 90]]],
  '\u0326': [[[0, 10], [18, -45], [-5, -105], [-50, -95]]], '\u0327': [[[0, 10], [18, -45], [-5, -105], [-50, -95]]], '\u0328': [[[10, 10], [-25, -50], [0, -105], [45, -95]]] };
const ACC = { '¿': ['?', 'turn'], '¡': ['!', 'turn'], 'ø': ['o', '/'], 'Ø': ['O', '/'], 'ł': ['l', '/'], 'Ł': ['L', '/'], 'đ': ['d', '-'], 'Đ': ['D', '-'], 'ı': ['i', ''] }; // letter -> the letter it's made from, and its mark
for (let c = 0xC0; c < 0x21C; c++) { const k = String.fromCharCode(c), d = k.normalize('NFD'); if ((c < 0x180 || c > 0x217) && d.length === 2 && /[A-Za-z]/.test(d[0]) && MARKS[d[1]]) ACC[k] = [d[0], d[1]]; }
const base = c => ACC[c] ? ACC[c][0] : c, has = (g, c) => !!(g[c] || (ACC[c] && g[ACC[c][0]]));

// ---- reading the typed text ----
const SUB = { '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '*': '×', '⋅': '·', '∙': '·', '\u00a0': ' ', 'µ': 'μ', '∆': 'Δ', '∑': 'Σ', '\t': ' ', '…': '...', '•': '·', '′': "'", '²': '^2', '³': '^3', '½': '{1}/{2}', '¼': '{1}/{4}', '¾': '{3}/{4}', '‐': '-', '‑': '-', '‒': '-', '―': '-', '„': '"', '‚': "'", '«': '"', '»': '"', 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'Æ': 'Ae', 'Œ': 'Oe' }, PAIR = { '(': ')', '[': ']', '{': '}' }, LET = 'A-Za-zÀ-ÖØ-öø-ſȘ-ț', RUN = new RegExp(`[${LET}]+|[^]`, 'gu'), WORD = new RegExp(`^[${LET}]+$`);
const HIDDEN = /[\u00ad\u200b-\u200f\u2060\ufe0e\ufe0f\ufeff]/g; // characters with no shape that come along with pasted text
function close(w, i) { let d = 0; for (let j = i; j < w.length; j++) { if (PAIR[w[j]]) d++; else if (')]}'.includes(w[j]) && --d === 0) return j; } return -1; }
function strip(w) { w = w.trim(); while ('({'.includes(w[0] || ' ') && close(w, 0) === w.length - 1) w = w.slice(1, -1).trim(); return w; }
function stack(w) { w = strip(w); let d = 0; const cut = []; for (let i = 0; i < w.length; i++) { const c = w[i]; if (PAIR[c]) d++; else if (')]}'.includes(c)) d--; else if (!d && c === '/') cut.push(i); else if (!d && '+−='.includes(c)) return w; }
  if (cut.length !== 1 || (w[cut[0] - 1] === '}' && w[cut[0] + 1] === '{')) return w; return '{' + strip(w.slice(0, cut[0])) + '}/{' + strip(w.slice(cut[0] + 1)) + '}'; }
function tokens(s) {
  const w = [...s.normalize('NFC').replace(HIDDEN, '')].map(c => SUB[c] || c).join('').replace(/sqrt\(/g, '√(').replace(/sqrt\{/g, '√{'), out = []; let i = 0, buf = '';
  const flush = () => { for (const m of buf.match(RUN) || []) out.push(['txt', m]); buf = ''; };
  while (i < w.length) { const c = w[i];
    if (/\s/.test(c)) { flush(); out.push(['sp']); i++; continue; }
    if ((c === '^' || c === '_') && i + 1 < w.length) { flush(); let t; const j = w[i + 1] === '{' ? close(w, i + 1) : -1; if (j > 0) { t = w.slice(i + 2, j); i = j + 1; } else { t = w[i + 1]; i += 2; } if ((t === '−' || t === '-') && i < w.length) t += w[i++];
      const e = tokens(t), up = c === '^', l = out[out.length - 1]; if (l && l[0] === 'scr' && !l[up ? 1 : 2]) { l[up ? 1 : 2] = e; } else out.push(up ? ['scr', e, null] : ['scr', null, e]); continue; }
    if (c === '√' && i + 1 < w.length) { flush(); let t; const j = '({'.includes(w[i + 1]) ? close(w, i + 1) : -1; if (j > 0) { t = stack(w.slice(i + 2, j)); i = j + 1; } else { t = w.slice(i + 1).match(/^\d+(\.\d+)?|^[^]/)[0]; i += 1 + t.length; const m = w.slice(i).match(/^([\^_](\{[^}]*\}|[^]))+/); if (m) { t += m[0]; i += m[0].length; } } out.push(['root', tokens(t)]); continue; }
    if (c === '{') { const j = close(w, i); if (j > 0 && w.slice(j + 1, j + 3) === '/{') { const k = close(w, j + 2); if (k > 0) { flush(); out.push(['frac', tokens(w.slice(i + 1, j).trim()), tokens(w.slice(j + 3, k).trim())]); i = k + 1; continue; } } if (j > 0) { flush(); out.push(...tokens(w.slice(i + 1, j))); i = j + 1; continue; } }
    if (c === '(' || c === '[') { const j = close(w, i); if (j > 0 && /\}\/\{|√/.test(w.slice(i, j))) { flush(); out.push(['big', tokens(w.slice(i + 1, j)), c]); i = j + 1; continue; } }
    buf += c; i++; }
  flush(); return out.filter(n => !((n[0] === 'root' || n[0] === 'big') && !n[1].length)); }
function words(line) { const out = [], keep = []; let cur = ''; for (let i = 0; i < line.length; i++) { const c = line[i];
    if (PAIR[c]) { const j = close(line, i); keep.push(j > 0 && (c === '{' || line[i - 1] === '√' || line.slice(Math.max(0, i - 4), i) === 'sqrt' || /\}\/\{|√/.test(line.slice(i, j)))); } else if (')]}'.includes(c) && keep.length) { keep.pop(); cur += c; continue; }
    if (/\s/.test(c) && !keep.some(Boolean)) { if (cur) out.push(cur); cur = ''; } else cur += c; } if (cur) out.push(cur); return out; }
const isMath = N => N.some(n => n[0] !== 'txt' || /[0-9=≠≈+−×·÷<>≤≥±√∫πθωαμΔΣ^/\[(]/.test(n[1])) || (N.length === 1 && N[0][1].length === 1);
function leaves(N, f) { for (const n of N) if (n[0] === 'txt') [...n[1]].forEach(f); else for (const e of n.slice(1)) if (Array.isArray(e)) leaves(e, f); }
function missing(text, bank) { const s = new Set(); for (const l of text.split('\n')) for (const w of words(l)) leaves(tokens(w), c => { if (!has(bank.g, c)) s.add(c); }); return [...s]; }
const full = N => (N || []).some(n => n[0] !== 'sp');
function prune(N, g) { return N.map(n => n[0] === 'txt' ? (WORD.test(n[1]) ? ['txt', [...n[1]].filter(c => has(g, c)).join('')] : (has(g, n[1]) ? n : ['txt', ''])) : n[0] === 'sp' ? n : [n[0], ...n.slice(1).map(e => Array.isArray(e) ? prune(e, g) : e)]).filter(n => n[0] !== 'txt' || n[1]).filter(n => n[0] === 'sp' || n[0] === 'txt' || (n[0] === 'frac' ? full(n[1]) && full(n[2]) : n[0] === 'scr' ? full(n[1]) || full(n[2]) : full(n[1]))); }

class Writer {
  constructor(bank, mode, seed) { this.b = bank; this.m = MODES[mode]; this.mode = mode; this.s = (seed + { neat: 101, normal: 7919, sloppy: 104729 }[mode]) >>> 0; this.recent = {}; }
  rnd() { let t = this.s += 0x6D2B79F5; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }
  gauss(m, s) { return m + s * Math.sqrt(-2 * Math.log(1 - this.rnd())) * Math.cos(6.283185 * this.rnd()); }
  uni(a, b) { return a + (b - a) * this.rnd(); }
  any(a) { return a[Math.floor(this.rnd() * a.length)]; }
  fresh(k, cs) { // a new letter based on one the person drew: bends it smoothly, so the pen thickness holds, and changes how far tall and hanging parts reach
    const A = this.m.vary; if (!A || !/^[A-Za-z0-9]+$/.test(k)) return cs;
    const g = s => Math.max(-1.7, Math.min(1.7, this.gauss(0, 1))) * s, W = [0, 1, 2].map(() => { const t = this.uni(0, 6.283), f = 6.283 / this.uni(800, 1500); return [Math.cos(t) * f, Math.sin(t) * f, this.uni(0, 6.283), g(A), g(A)]; }), up = 1 + g(A * .005), dn = 1 + g(A * .008), wide = 1 + g(A * .0045), lean = g(A * .003);
    return cs.map(c => { const dot = (k === 'i' || k === 'j') && box([c]).y0 > XH * .95, ox = dot ? g(A * 1.2) : 0, oy = dot ? g(A) : 0; return c.map(([x, y]) => { let X = x * wide + y * lean + ox, Y = (y > XH ? XH + (y - XH) * up : y < 0 ? y * dn : y) + oy; for (const w of W) { const s = Math.sin(x * w[0] + y * w[1] + w[2]); X += w[3] * s; Y += w[4] * s; } return [X, Y]; }); }); }
  pick(k) { const v = this.b.g[k], rec = this.recent[k] || (this.recent[k] = []), n = v.length, keep = n === 2 && this.rnd() < .35 ? 0 : Math.min(n - 1, Math.max(1, Math.floor(n * .6))), last = keep ? rec.slice(-keep) : [], o = v.map((_, i) => i).filter(i => !last.includes(i)), i = this.any(o); rec.push(i); return this.fresh(k, v[i]); }
  split(w) { const g = this.b.g, m = this.m, hit = k => Array.isArray(g[k]) && this.rnd() < (g[k].length > 1 ? m.word : m.word * .8);
    if (w.length > 1 && hit(w)) return [w];
    const low = w[0].toLowerCase() + w.slice(1); if (w.length > 2 && low !== w && hit(w.slice(1))) return [w[0], w.slice(1)];
    const best = [[0, []]]; for (let i = 0; i < w.length; i++) for (let j = i + 1; j <= Math.min(w.length, i + 6); j++) { const k = w.slice(i, j); if (j - i > 1 && (!g[k] || this.mode === 'neat' || (i === 0 && j === w.length))) continue; const c = best[i][0] + 1 + (j - i > 1 ? this.gauss(-m.join, .45) : 0); if (!best[j] || c < best[j][0]) best[j] = [c, best[i][1].concat(k)]; }
    return best[w.length][1]; }
  warp(cs, sc, damp) { const w = this.m.wob * damp, g = s => this.gauss(0, s), a = g(1.5 * w) * Math.PI / 180, sh = g(.04 * w) + this.m.lean, sx = sc * this.m.squash * (1 + g(.05 * w)), sy = sc * (this.m.flat || 1) * (1 + g(.045 * w)), p1 = this.rnd() * 6, p2 = this.rnd() * 6, k1 = g(8 * w), k2 = g(8 * w), ca = Math.cos(a), sa = Math.sin(a);
    const o = map(cs, (X, Y) => { const x = X + sh * Y + k1 * Math.sin(Y / 165 + p1), y = Y + k2 * Math.sin(X / 200 + p2); return [(x * ca - y * sa) * sx, (x * sa + y * ca) * sy]; }); return mv(o, -box(o).x0, 0); }
  tidy(k, cs) { const t = this.m.tidy; if (!t || !/^[A-Za-z]$/.test(k)) return cs; const b = box(cs), flat = !/[gjpqy]/.test(k), f = /[acemnorsuvwxz]/.test(k) ? Math.pow(XH / (b.y1 - b.y0), t) : 1; return map(cs, (x, y) => [x * f, (flat ? y - b.y0 * t : y) * f]); }
  shape(k) { const b = base(k); if (b !== k && this.b.g[k]) return this.pick(k); const cs = this.tidy(b, this.pick(b)); return b === k ? cs : this.accent(k, cs); }
  accent(k, cs) { // puts the mark on: above or below the letter, or through it
    const m = ACC[k][1], pen = (this.b.pen || 62) * .92, j = this.gauss(0, 7); let q = box(cs); const at = (P, x, y) => P.map(l => l.length > 1 ? outline(l.map(p => [p[0] + x, p[1] + y]), pen) : Array.from({ length: 12 }, (_, i) => [l[0][0] + x + pen * .62 * Math.cos(i * .5236), l[0][1] + y + pen * .58 * Math.sin(i * .5236)]));
    if (m === 'turn') return map(cs, (x, y) => [q.x0 + q.x1 - x, q.y0 + XH * 1.12 - y]);
    if (m === '/') { const l = 'lL'.includes(ACC[k][0]), y = (q.y0 + q.y1) / 2, x = l && k === 'Ł' ? q.x0 + 40 : (q.x0 + q.x1) / 2; return cs.concat(at([l ? [[-85, -30], [85, 45]] : [[q.x0 - x - 25, q.y0 - y - 35], [q.x1 - x + 25, q.y1 - y + 35]]], x, y)); }
    if (m === '-') return cs.concat(at([[[-90, 0], [90, 8]]], k === 'đ' ? q.x1 - 45 : q.x0 + 35, k === 'đ' ? q.y1 * .8 : (q.y0 + q.y1) / 2));
    if (/[ij]/.test(ACC[k][0]) && cs.length > 1 && !'\u0326\u0327\u0328'.includes(m || '#')) { const low = cs.filter(c => box([c]).y0 <= XH * .95); if (low.length) { cs = low; q = box(cs); } } if (!m) return cs;
    const under = '\u0326\u0327\u0328'.includes(m), h = q.y1 - q.y0, near = pts(cs).filter(p => under ? p[1] < q.y0 + h * .3 : p[1] > q.y1 - h * .3).map(p => p[0]), x = m === '\u0328' ? Math.max(...near) - 45 : (Math.min(...near) + Math.max(...near)) / 2;
    return cs.concat(at(MARKS[m], x + j, under ? q.y0 : q.y1 + 58 + pen / 2)); }
  link(a, b, sc) { // the quick stroke a rushed pen leaves between two letters
    if (!a) return null; let p = null, q = null; for (const v of pts(a)) if (v[1] < XH * .55 * sc && v[1] > -XH * .12 && (!p || v[0] > p[0])) p = v; for (const v of pts(b)) if (v[1] < XH * .95 * sc && v[1] > XH * .1 * sc && (!q || v[0] < q[0])) q = v; if (!p || !q) return null; const w = (this.b.pen || 62) * .62, d = q[0] - p[0]; if (d < -30 || d > 230 || Math.abs(q[1] - p[1]) > XH * .8) return null; const s = [p[0] - w * .6, p[1]], e = [q[0] + w * .6, q[1]]; return outline([s, [(s[0] + e[0]) / 2, Math.min(s[1], e[1]) + (Math.abs(e[1] - s[1])) * .25], e], w); }
  gap(a, b) { const x = base(a[a.length - 1]), y = base(b[0]), g = this.m.gap + this.gauss(0, this.m.gs); if (x === '·' || y === '·') return 95;
    if (OPS.includes(x) || OPS.includes(y)) return 125; if (x === '∫') return 100; if ('([√'.includes(x) || ')]!?'.includes(y)) return 75; if (x === '/' || y === '/' || y === '°') return 88; if (',;'.includes(y)) return 62;
    if (/\d/.test(x + y)) return Math.max(g, 62); if (/[A-Z]/.test(x)) return Math.max(g, 50); if ('il1'.includes(x) || 'il1'.includes(y)) return g + 26; if ('rtf'.includes(x) || 'tf'.includes(y)) return g - 14; return g; }
  frac(n, d, sc) { const k = sc > .8 ? .86 * sc : .9 * sc, [N, nw] = this.row(n, k, true), [D, dw] = this.row(d, k, true), w = Math.max(nw, dw) + this.uni(70, 130) * sc, ax = AXIS * (sc > .8 ? 1 : .8), sl = Math.max(-.01, Math.min(this.gauss(.05, .03), 80 / w));
    const b = this.any(this.b.bars), [bk, bb] = fitLine(pts(b)), f = w / box(b).x1, bar = map(b, (x, y) => [x * f, y - bk * x - bb + sl * (x * f - w / 2) + ax]);
    const put = (c, cw, up) => { c = mv(c, (w - cw) / 2 + this.gauss(0, 12), 0); const g = this.uni(62, 88) * Math.max(sc, .75); let dy = up ? -1e9 : 1e9; for (const p of pts(c)) { const y = ax + sl * (p[0] - w / 2); dy = up ? Math.max(dy, y + g - p[1]) : Math.min(dy, y - g - p[1]); } return mv(c, 0, dy); };
    return put(N, nw, true).concat(put(D, dw, false), bar); }
  root(inner, sc) { let [I, iw] = this.row(inner, sc, true); const b = box(I), bot = Math.min(b.y0 + XH * .12, -20), h = Math.max(b.y1 - bot + this.uni(75, 110), XH * 1.9), t = this.any(this.b.roots), { xc, yc } = t, ky = h / yc, kx = Math.min(1, Math.max(.62, Math.sqrt(ky))), xs = xc * kx, x0 = xs * .86 + this.uni(60, 95); let W = x0 + iw + this.uni(40, 110);
    const Q = pts(t.cs), end = Math.max(...Q.map(p => p[0])), top = (x, y) => x > xc && (y > yc - 95 || x > xc + 170), k = fitLine(Q.filter(p => top(p[0], p[1])))[0], sl = Math.max(0, Math.min(this.gauss(.06, .025), 110 / W));
    let o = map(t.cs, (x, y) => !top(x, y) ? [x * kx, y * ky + bot] : [xs + (x - xc) * (W - xs) / (end - xc), h + (y - yc) - k * (x - xc) + sl * (xs + (x - xc) * (W - xs) / (end - xc) - xs) + bot]); I = mv(I, x0, 0);
    for (let n = 0; n < 12; n++) { const R = pts(o), P = pts(I); let m = 1e9; for (let i = 0; i < P.length; i += 3) for (const r of R) m = Math.min(m, Math.hypot(P[i][0] - r[0], P[i][1] - r[1])); if (m > 62) break; const f = (W + 14 - xs) / (W - xs); I = mv(I, 14, 0); o = map(o, (x, y) => [x > xs ? xs + (x - xs) * f : x, x > xs * .5 ? y + 6 * Math.max(0, Math.min(1, (y - bot) / h)) : y]); W += 14; }
    return I.concat(o); }
  paren(inner, sc, ch) { let [I] = this.row(inner, sc, true); const b = box(I), lo = b.y0 - 25, H = b.y1 + 25 - lo; const one = v => { const g = this.any(v), q = box(g), T = q.y1 - q.y0, f = H / T * this.uni(.96, 1.05), kx = ch === '[' ? 1 : Math.min(1, .55 + .25 * H / T); return map(g, (x, y) => [(x - q.x0) * kx, (y - q.y0) * f + lo]); };
    const l = one(ch === '[' ? this.b.g['['] || this.b.lp : this.b.lp), r = one(ch === '[' ? this.b.g[']'] || this.b.rp : this.b.rp); I = mv(I, 72 - clear(prof(I)[0], prof(l)[1]), 0); return l.concat(I, mv(r, 72 - clear(prof(r)[0], prof(I)[1]), 0)); }
  row(N, sc, calm) { // lays parsed pieces out left to right; returns [strokes, width]
    const m = this.m, cal = calm ? .4 : 1, tall = N.some(n => ['frac', 'root', 'big'].includes(n[0])), math = isMath(N), tilt = tall || calm ? 0 : this.gauss(0, .012 * m.wob), bob = tall ? 0 : this.gauss(0, m.bounce) * cal * sc; let x = 0, out = [], pv = null, end = 0, space = 0, tail = null;
    const put = (cs, k, join) => { const [L, R] = prof(cs), W = box(cs).x1; if (pv) { const [pk, pR, pW] = pv, big = pk === '#' || k === '#'; let adv;
        if ('.:'.includes(pk) || '.:'.includes(k)) adv = pW + ('.:'.includes(k) ? 45 : 80) * sc;
        else { const d = clear(L, pR); let g = this.gap(pk, k); if (math) g = Math.max(g, pk.length === 1 && k.length === 1 ? 64 : 50); if (big) g = Math.max(g, 62); g *= Math.max(sc, .7); adv = d < 5e3 ? g - d : pW + m.gap * sc; adv = Math.max(adv, pW * .5, pW - 210 * sc); if (big) adv = Math.max(adv, pW + (',;'.includes(k) ? 60 : 14)); else if (math) adv = Math.max(adv, pW - 70 * sc); }
        x += adv + space; if (join && m.link && !space && this.rnd() < m.link) { const q = this.link(tail, mv(cs, x, tilt * x), sc); if (q) out.push(q); } }
      space = 0; for (const c of cs) out.push(c.map(p => [p[0] + x, p[1] + tilt * x])); pv = [k, R, W]; tail = join ? mv(cs, x, tilt * x) : null; end = Math.max(end, x + W); };
    for (const n of N) { const t = n[0];
      if (t === 'sp') space = 170 * sc;
      else if (t === 'txt') { const run = n[1], al = WORD.test(run); const ks = al && !math ? this.split(run) : [...run]; let seen = 0; for (const k of ks) { const z = sc * (al && !math && run.length > 2 ? 1 + m.fade * .25 - m.fade * seen / (run.length - 1) : 1); seen += k.length; const cs = this.warp(this.shape(k), z, k.length > 2 ? .55 : al && !math ? 1 : .65); put(mv(cs, 0, (this.gauss(0, m.bounce * .55) * cal * sc + bob) * (al ? 1 : .4) + (k === '°' ? 50 * sc : 0)), k, al && !math); } }
      else if (t === 'frac') put(this.frac(n[1], n[2], sc), '#'); else if (t === 'root') put(this.root(n[1], sc), '#'); else if (t === 'big') put(this.paren(n[1], sc, n[2]), '#');
      else { const [pk, , pW] = pv || ['', 0, 0], k = sc > .7 ? .62 : .72, P = pts(out), last = pv ? P.filter(p => p[0] > x) : [[0, 0]]; let top = -1e9, bot = 1e9; for (const p of last) { top = Math.max(top, p[1]); bot = Math.min(bot, p[1]); } const ends = [end], big = pk === '#';
        for (const [e, up] of [[n[1], true], [n[2], false]]) { if (!full(e)) continue; let [cs] = this.row(e, sc * k, true); let dx, dy;
          if (pk === '∫') { dy = (up ? top - XH * .45 * sc : bot - XH * .05 * sc) - box(cs).y0; dx = pW + (up ? 25 : -pW * .3) * sc; } else { dy = up ? (big ? top - XH * .5 * sc : XH * .82 * sc) : (big ? bot + XH * .05 * sc : -XH * .28 * sc); dx = pk && 'fFTPVY/'.includes(pk) && !up ? pW * .8 : pW + 22 * sc; }
          cs = mv(cs, x + dx, dy); out.push(...cs); ends.push(box(cs).x1); }
        end = Math.max(...ends); pv = ['2', prof(out)[1], end]; x = 0; } }
    return [out, end]; }
  word(w) { const N = prune(tokens(w), this.b.g); if (!N.some(n => n[0] !== 'sp')) return null; const tall = N.some(n => ['frac', 'root', 'big'].includes(n[0]) || (n[0] === 'txt' && n[1] === '∫')); return this.row(N, 1 + this.gauss(0, this.m.size), false).concat(tall); }
}
function layout(text, bank, o) { // -> {pages:[[contour in points, y down]], paper}
  const W = new Writer(bank, o.mode, o.seed), M = W.m, [PW, PH, pitch, top, left, rm, dsize] = PAPERS[o.paper], right = PW - rm, u = dsize * (o.scale || 1) * 72 / 25.4 / XH, bottom = PH - .35 * pitch, pages = [[]]; let drift = 0, lean = W.gauss(M.slope * .45, M.slope * .8);
  const start = ind => { lean = M.slope * .45 + .85 * (lean - M.slope * .45) + W.gauss(0, M.slope * .3); drift = .45 * drift + W.gauss(0, M.edge * .6); return [left + ind * 4.82 + Math.max(-4, drift), lean, W.rnd() * 6]; };
  // a word too long for a whole line (a web address, say) is cut into pieces that fit
  const cut = (w, room) => { const r = W.word(w), c = [...w]; if (!r) return []; if (r[1] * u <= room || c.length < 2 || /[{}()\[\]^_√]/.test(w)) return [r]; const n = Math.max(1, Math.min(c.length - 1, Math.floor(c.length * room / (r[1] * u) * .92))), o = []; for (let i = 0; i < c.length; i += n) o.push(...cut(c.slice(i, i + n).join(''), room)); return o; };
  const lines = []; for (const para of text.replace(/\s+$/, '').split('\n')) { const ind = Math.min(40, para.length - para.trimStart().length); let [x0, sl, ph] = start(ind), x = x0, cur = [], big = false; const ws = words(para).flatMap(w => cut(w, right - left - ind * 4.82 - 12)); if (!ws.length) { lines.push(null); continue; }
    for (const [cs, e, b] of ws) { if (x + e * u > right && x > x0 + 1) { lines.push([cur, x0, sl, ph, big]); cur = []; big = false; [x0, sl, ph] = start(ind); x = x0; } cur.push([cs, x]); big = big || b; x += (e + Math.max(190, W.gauss(M.space, M.ss))) * u; } lines.push([cur, x0, sl, ph, big]); }
  const step = o.paper === 'lined' ? 1 : .5, base = o.paper === 'notebook' ? 1 : 1.3; let row = -1, low = 0, was = false;
  for (const L of lines) { if (!L) { row = Math.ceil(row - 1e-6) + 1; low = Math.max(0, low - pitch); continue; } const [cur, , sl, ph, tall] = L, b = box([].concat(...cur.map(c => c[0]))), hi = b.y1 * u, lo = -b.y0 * u; row += Math.max(1, tall || was ? (low + hi + XH * .28 * u) / pitch : 1); row = tall ? Math.ceil(row / step - 1e-6) * step : Math.ceil(row - 1e-6);
    if (top + row * pitch + (tall ? lo : 0) > bottom) { pages.push([]); row = tall ? Math.ceil(Math.max(0, (hi - top * .8) / pitch)) : 0; }
    for (const [cs, x] of cur) { const by = top + row * pitch - base - (x - left) * sl + M.bounce * .035 * Math.sin(x / 88 + ph); const pg = pages[pages.length - 1]; for (const c of cs) pg.push(c.map(p => [p[0] * u + x, by - p[1] * u])); (pg.ends = pg.ends || []).push(pg.length); } low = lo; was = tall; }
  return { pages, paper: o.paper }; }
function trace(p, move, curve) { // closed smooth curve through the contour's control points
  const n = p.length, mid = i => [(p[i][0] + p[(i + 1) % n][0]) / 2, (p[i][1] + p[(i + 1) % n][1]) / 2]; let c = mid(n - 1); move(c[0], c[1]); for (let i = 0; i < n; i++) { const q = p[i], e = mid(i); curve(c[0] + 2 / 3 * (q[0] - c[0]), c[1] + 2 / 3 * (q[1] - c[1]), e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1]), e[0], e[1]); c = e; } }
function rules(paper) { // [color, width, [x0,y0,x1,y1]...] and page color
  const [W, H, pitch, top] = PAPERS[paper], v = (x) => [x, 0, x, H], h = y => [0, y, W, y], r = []; let bg = '#ffffff';
  if (paper === 'lined') { const a = []; for (let y = top; y < H; y += pitch) a.push(h(y)); r.push(['#9ebde0', .55, a], ['#e67f85', .55, [v(76.5)]]); }
  if (paper === 'grid') { const a = []; for (let x = 0; x < W; x += pitch) a.push(v(x)); for (let y = top % pitch; y < H; y += pitch) a.push(h(y)); r.push(['#d1d6db', .4, a]); }
  if (paper === 'notebook') { bg = '#f8f7ea'; const a = []; for (let x = 15.6; x < W; x += 16) a.push(v(x)); for (let y = 15.6; y < H; y += 16) a.push(h(y)); r.push(['#dcddda', .7, a]); }
  return { bg, r }; }
function inkOn(ctx, page, a, b, ink) { ctx.fillStyle = ink; ctx.beginPath(); for (const c of page.slice(a, b)) trace(c, (x, y) => ctx.moveTo(x, y), (...q) => ctx.bezierCurveTo(...q)); ctx.fill(); }
function draw(ctx, page, paper, ink, k) { const [W, H] = PAPERS[paper], R = rules(paper); ctx.setTransform(k, 0, 0, k, 0, 0); ctx.fillStyle = R.bg; ctx.fillRect(0, 0, W, H); for (const [c, w, a] of R.r) { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath(); for (const l of a) { ctx.moveTo(l[0], l[1]); ctx.lineTo(l[2], l[3]); } ctx.stroke(); } ctx.fillStyle = ink; ctx.beginPath(); for (const c of page) trace(c, (x, y) => ctx.moveTo(x, y), (...a) => ctx.bezierCurveTo(...a)); ctx.fill(); }
function pdfOps(page, paper, ink) { const [, H] = PAPERS[paper], R = rules(paper), f = n => +n.toFixed(2), rgb = h => [1, 3, 5].map(i => f(parseInt(h.slice(i, i + 2), 16) / 255)).join(' '), [W] = PAPERS[paper], o = [`${rgb(R.bg)} rg 0 0 ${W} ${H} re f`]; for (const [c, w, a] of R.r) { o.push(`${rgb(c)} RG ${w} w`); for (const l of a) o.push(`${f(l[0])} ${f(H - l[1])} m ${f(l[2])} ${f(H - l[3])} l`); o.push('S'); } o.push(rgb(ink) + ' rg'); for (const c of page) trace(c, (x, y) => o.push(`${f(x)} ${f(H - y)} m`), (a, b, d, e, g, h) => o.push(`${f(a)} ${f(H - b)} ${f(d)} ${f(H - e)} ${f(g)} ${f(H - h)} c`)); o.push('f'); return o.join('\n'); }
G.Hand = { XH, MODES, PAPERS, Writer, layout, thick, area, draw, inkOn, pdfOps, trace, box, mv, map, pts, outline, missing, tokens, words, has, base, ACC, MARKS, prof, clear };
})(typeof window === 'undefined' ? globalThis : window);
