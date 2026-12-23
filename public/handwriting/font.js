/* Turns a bank of letters into an installable TrueType font, in the browser. Every letter and number gets three versions,
   and the font swaps between them as you type, so two of the same letter in a row don't match. Loaded only when someone asks for a font. */
(function (G) {
const H = G.Hand, { XH, box, mv, prof, clear } = H, EM = 2048, K = EM * .48 / XH, SETS = 3, LOW = [...'abcdefghijklmnopqrstuvwxyz'];
const SAME = { "'": '‘’′', '"': '“”', '-': '‐‑–—', '·': '•∙⋅', 'μ': 'µ', 'Δ': '∆', 'Σ': '∑' }; // typed one way or the other, drawn the same

// ---- writing the bytes ----
class Bytes { constructor() { this.a = []; } u8(...v) { for (const x of v) this.a.push(x & 255); return this; } u16(...v) { for (const x of v) this.a.push(x >> 8 & 255, x & 255); return this; } u32(...v) { for (const x of v) this.a.push(x >>> 24, x >> 16 & 255, x >> 8 & 255, x & 255); return this; } add(b) { for (const x of b.a || b) this.a.push(x); return this; } get size() { return this.a.length; } }
const B = () => new Bytes();
// a header, then 16-bit offsets to the pieces, then the pieces
function linked(head, pieces) { const out = B(), n = head.size + pieces.length * 2; out.add(head); let at = n; for (const p of pieces) { out.u16(at); at += p.size; } for (const p of pieces) out.add(p); if (at > 65535) throw new Error('table too big'); return out; }
const coverage = ids => B().u16(1, ids.length, ...ids);

function outlineOf(cs) { // the page's curves are closed quadratic splines, which is exactly what TrueType stores
  const C = []; for (const c of cs) { let q = c.map(p => [Math.round(p[0]), Math.round(p[1])]).reverse(); q = q.filter((p, i) => { const r = q[(i + 1) % q.length]; return p[0] !== r[0] || p[1] !== r[1]; }); if (q.length < 3) continue; const a = q[q.length - 1], b = q[0]; C.push([[Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2), 1], ...q.map(p => [p[0], p[1], 0])]); }
  if (!C.length) return { b: B(), x0: 0, y0: 0, x1: 0, y1: 0, n: 0, c: 0 }; const P = C.flat(), xs = P.map(p => p[0]), ys = P.map(p => p[1]), lim = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }, o = B().u16(C.length, lim.x0, lim.y0, lim.x1, lim.y1); let e = -1; for (const c of C) o.u16(e += c.length); o.u16(0);
  const X = B(), Y = B(), F = B(); let px = 0, py = 0; P.forEach(([x, y, on], i) => { const dx = x - px, dy = y - py; px = x; py = y; let f = on | (i ? 0 : 64); // 64: strokes may overlap
    if (!dx) f |= 16; else if (Math.abs(dx) < 256) { f |= 2 | (dx > 0 ? 16 : 0); X.u8(Math.abs(dx)); } else X.u16(dx); if (!dy) f |= 32; else if (Math.abs(dy) < 256) { f |= 4 | (dy > 0 ? 32 : 0); Y.u8(Math.abs(dy)); } else Y.u16(dy); F.u8(f); });
  o.add(F).add(X).add(Y); while (o.size % 4) o.u8(0); return { b: o, ...lim, n: P.length, c: C.length }; }

// ---- the font ----
function make(bank, mode, name) {
  const W = new H.Writer(bank, mode, 11), m = W.m, g = bank.g, letter = k => /^[A-Za-z0-9]$/.test(k), chars = Object.keys(g).filter(k => k.length === 1 && k !== ' ').concat(Object.keys(H.ACC).filter(k => !g[k] && H.has(g, k)));
  // one drawing per version: the person's own first, then gently reshaped ones when they drew fewer than three
  const draw = (k, i) => { const b = H.base(k), v = g[b], own = v[i % v.length]; let cs = W.tidy(b, i < v.length ? own : W.fresh(b, own)); if (b !== k) cs = W.accent(k, cs); cs = W.warp(cs, 1, letter(b) ? .8 : .4); return mv(cs, 0, Math.max(-40, Math.min(40, W.gauss(0, m.bounce * (letter(b) ? .5 : .2))))); };
  const glyphs = [{ cs: [[[40, 0], [330, 0], [330, 640], [40, 640]], [[85, 45], [85, 595], [285, 595], [285, 45]]], adv: 370 }, { cs: [], adv: m.space - 30 }], id = {}, alt = [];
  for (const k of chars) { id[k] = glyphs.length; glyphs.push({ k, v: 0, cs: draw(k, 0) }); }
  for (const k of chars) if (/\p{L}|\d/u.test(k)) { const row = [id[k]]; for (let i = 1; i < SETS; i++) { row.push(glyphs.length); glyphs.push({ k, v: i, cs: draw(k, i) }); } alt.push(row); }

  // spacing: how far apart each pair sits on the page, split into the room a letter always gets and a small correction per pair
  const width = i => box(glyphs[i].cs).x1, shape = {}; for (const k of chars) { const [left, right] = prof(glyphs[id[k]].cs); shape[k] = { left, right, w: width(id[k]) }; } W.m = { ...m, gs: 0 };
  const pair = (a, b) => { const p = shape[a], q = shape[b]; if ('.:'.includes(a) || '.:'.includes(b)) return p.w + ('.:'.includes(b) ? 45 : 80); const d = clear(q.left, p.right); return Math.max(d < 5e3 ? W.gap(a, b) - d : p.w + m.gap, p.w * .5, p.w - 210); };
  const some = LOW.filter(k => id[k]), avg = a => a.reduce((s, v) => s + v, 0) / (a.length || 1), mean = avg(some.flatMap(a => some.map(b => pair(a, b)))), R = {}, L = {}; for (const k of chars) { R[k] = avg(some.map(b => pair(k, b))) - mean; L[k] = avg(some.map(a => pair(a, k))) - mean; }
  for (const [i, x] of glyphs.entries()) if (x.k) { x.adv = Math.max(60, mean + R[x.k] + L[x.k] + width(i) - shape[x.k].w); x.cs = mv(x.cs, L[x.k] + 30, 0); }

  const cmap = new Map([[32, 1], [160, 1]]); for (const k of chars) { cmap.set(k.codePointAt(0), id[k]); for (const s of SAME[k] || '') if (!id[s]) cmap.set(s.codePointAt(0), id[k]); }
  const n = glyphs.length, O = glyphs.map(x => outlineOf(x.cs.map(c => c.map(p => [p[0] * K, p[1] * K])))), adv = glyphs.map(x => Math.round(x.adv * K)), T = {}, inked = O.filter(o => o.n), lo = f => Math.min(...inked.map(o => o[f])), hi = f => Math.max(...inked.map(o => o[f])), top = Math.max(1700, hi('y1')), low = Math.max(560, -lo('y0'));
  T.glyf = B(); const loca = O.map(o => { const at = T.glyf.size; T.glyf.add(o.b); return at; }); T.loca = B().u32(...loca, T.glyf.size);
  T.head = B().u16(1, 0, 1, 0).u32(0, 0x5F0F3CF5).u16(0b1011, EM).u32(0, 3849984000, 0, 3849984000).u16(lo('x0'), lo('y0'), hi('x1'), hi('y1'), 0, 8, 2, 1, 0);
  T.hhea = B().u16(1, 0, top, -low, 0, Math.max(...adv), lo('x0'), Math.min(...O.map((o, i) => o.n ? adv[i] - o.x1 : 0)), hi('x1'), 1, 0, 0, 0, 0, 0, 0, 0, n);
  T.hmtx = B(); O.forEach((o, i) => T.hmtx.u16(adv[i], o.x0));
  T.maxp = B().u32(0x10000).u16(n, Math.max(...O.map(o => o.n)), Math.max(...O.map(o => o.c)), 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0);
  const codes = [...cmap.keys()].sort((a, b) => a - b), seg = []; for (const c of codes) { const s = seg[seg.length - 1]; if (s && c === s[1] + 1 && cmap.get(c) - c === s[2]) s[1] = c; else seg.push([c, c, cmap.get(c) - c]); } seg.push([65535, 65535, 1]); const sc = seg.length, es = Math.floor(Math.log2(sc)), sr = 2 * 2 ** es;
  const f4 = B().u16(4, 16 + sc * 8, 0, sc * 2, sr, es, sc * 2 - sr, ...seg.map(s => s[1]), 0, ...seg.map(s => s[0]), ...seg.map(s => s[2]), ...seg.map(() => 0)); T.cmap = B().u16(0, 2, 0, 3).u32(20).u16(3, 1).u32(20).add(f4);
  const ps = name.replace(/[^A-Za-z0-9]/g, ''), words = [[0, 'Drawn by hand by the person who made this font.'], [1, name], [2, 'Regular'], [3, ps + ' 1.0'], [4, name], [5, 'Version 1.0'], [6, ps + '-Regular'], [13, 'This is your own handwriting. Use it for anything you like.']], str = B(); T.name = B().u16(0, words.length, 6 + words.length * 12); for (const [i, t] of words) { T.name.u16(3, 1, 0x409, i, t.length * 2, str.size); for (const c of t) str.u16(c.charCodeAt(0)); } T.name.add(str);
  T['OS/2'] = B().u16(4, Math.round(avg(adv)), 400, 5, 0, 1330, 1434, 0, 287, 1330, 1434, 0, 983, 102, 530, 0).u8(3, 0, 0, 0, 0, 0, 0, 0, 0, 0).u32(7, 0, 0, 0).add([...'NONE'].map(c => c.charCodeAt(0))).u16(0x40, codes[0], codes[codes.length - 1], top, -low, 0, top, low).u32(0x13, 0).u16(Math.round(XH * K), Math.round(XH * 1.6 * K), 0, 32, 3);
  T.post = B().u32(0x30000, 0).u16(-150, 100).u32(0, 0, 0, 0, 0); T.gasp = B().u16(1, 1, 0xFFFF, 15);

  // swapping versions: after a letter from set 1 comes set 2, then set 3, then set 1 again, counting across a space
  const sorted = [0, 1, 2].map(i => alt.map(r => r[i]).sort((a, b) => a - b)), rows = alt.slice().sort((a, b) => a[0] - b[0]);
  const rule = (before, to) => { const cov = before.map(coverage).concat(coverage(sorted[0])), o = B().u16(3, before.length); let at = 14 + before.length * 2 + 2; before.forEach((_, i) => { o.u16(at); at += cov[i].size; }); o.u16(1, at, 0, 1, 0, to); cov.forEach(c => o.add(c)); return o; };
  const layout = (tag, lookups) => { const list = lookups.map((_, i) => i), scripts = linkedTags([['DFLT'], ['latn']], () => B().u16(4, 0, 0, 0xFFFF, 1, 0)), feats = linkedTags([[tag]], () => B().u16(0, tag === 'calt' ? 1 : list.length, ...(tag === 'calt' ? [0] : list))), L = linked(B().u16(lookups.length), lookups); return B().u16(1, 0, 10, 10 + scripts.size, 10 + scripts.size + feats.size).add(scripts).add(feats).add(L); };
  const linkedTags = (tags, f) => { const o = B().u16(tags.length), p = tags.map(f); let at = 2 + tags.length * 6; tags.forEach(([t], i) => { o.add([...t].map(c => c.charCodeAt(0))).u16(at); at += p[i].size; }); p.forEach(x => o.add(x)); return o; };
  const single = i => { const sub = B().u16(2, 6 + rows.length * 2, rows.length, ...rows.map(r => r[i])).add(coverage(rows.map(r => r[0]))); return linked(B().u16(1, 0, 1), [sub]); };
  if (rows.length) T.GSUB = layout('calt', [linked(B().u16(6, 0, 4), [rule([sorted[0]], 1), rule([sorted[1]], 2), rule([[1], sorted[0]], 1), rule([[1], sorted[1]], 2)]), single(1), single(2)]);

  // the small correction for each pair, shared by every version of a letter
  const cls = chars.filter(k => !H.ACC[k]), num = Object.fromEntries(cls.map((k, i) => [k, i + 1])), of = glyphs.map(x => x.k ? num[x.k] || num[H.base(x.k)] || 0 : 0), cover = of.flatMap((c, i) => c ? [i] : []), classes = () => B().u16(1, 0, n, ...of), size = cls.length + 1, cell = B().u16(...Array(size).fill(0));
  for (const a of cls) { cell.u16(0); for (const b of cls) cell.u16(Math.max(-600, Math.min(400, Math.round((pair(a, b) - mean - R[a] - L[b]) * K)))); }
  const cv = coverage(cover), c1 = classes(), h = 16 + cell.size; T.GPOS = layout('kern', [linked(B().u16(2, 0, 1), [B().u16(2, h, 4, 0, h + cv.size, h + cv.size + c1.size, size, size).add(cell).add(cv).add(c1).add(classes())])]);

  const tags = Object.keys(T).sort(), t = tags.length, e = Math.floor(Math.log2(t)), out = B().u32(0x10000).u16(t, 16 * 2 ** e, e, t * 16 - 16 * 2 ** e), sum = a => { let s = 0; for (let i = 0; i < a.length; i += 4) s = (s + ((a[i] << 24 | (a[i + 1] || 0) << 16 | (a[i + 2] || 0) << 8 | (a[i + 3] || 0)) >>> 0)) >>> 0; return s; }; let at = 12 + t * 16;
  for (const k of tags) { out.add([...k].map(c => c.charCodeAt(0))).u32(sum(T[k].a), at, T[k].size); at += T[k].size + 3 & ~3; } let headAt = 0; for (const k of tags) { if (k === 'head') headAt = out.size; out.add(T[k]); while (out.size % 4) out.u8(0); }
  const file = new Uint8Array(out.a); new DataView(file.buffer).setUint32(headAt + 8, (0xB1B0AFBA - sum(file)) >>> 0); return file; }
G.HandFont = { make };
})(typeof window === 'undefined' ? globalThis : window);
