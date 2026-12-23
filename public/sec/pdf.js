'use strict';
/* ---------------- reading PDFs (older SEC letters have no text version) ---------------- */
const PDFText = (() => {
  const MAX_PAGES = 40;
  const latin = new TextDecoder('latin1');
  const win = Array.from({length:256}, (_, b) => new TextDecoder('windows-1252').decode(Uint8Array.of(b)));
  const GLYPH = {space:' ',exclam:'!',quotedbl:'"',numbersign:'#',dollar:'$',percent:'%',ampersand:'&',quotesingle:"'",quoteright:'’',quoteleft:'‘',
    quotedblleft:'“',quotedblright:'”',parenleft:'(',parenright:')',asterisk:'*',plus:'+',comma:',',hyphen:'-',minus:'-',period:'.',slash:'/',
    zero:'0',one:'1',two:'2',three:'3',four:'4',five:'5',six:'6',seven:'7',eight:'8',nine:'9',colon:':',semicolon:';',less:'<',equal:'=',
    greater:'>',question:'?',at:'@',bracketleft:'[',backslash:'\\',bracketright:']',underscore:'_',braceleft:'{',bar:'|',braceright:'}',
    endash:'–',emdash:'—',bullet:'•',section:'§',fi:'fi',fl:'fl',ff:'ff',ffi:'ffi',ffl:'ffl',ellipsis:'…',registered:'®',copyright:'©',
    trademark:'™',degree:'°',nbspace:' ',dagger:'†',paragraph:'¶',quotesinglbase:'‚',quotedblbase:'„'};
  const glyph = n => GLYPH[n] ?? (n.length === 1 ? n : (/^uni([0-9A-Fa-f]{4})$/.exec(n) ? String.fromCharCode(parseInt(n.slice(3), 16)) : ''));

  async function inflate(bytes) {
    const run = async fmt => {
      const ds = new DecompressionStream(fmt);
      const w = ds.writable.getWriter(); w.write(bytes).catch(() => {}); w.close().catch(() => {});
      const r = ds.readable.getReader(); const out = []; let n = 0;
      try { for (;;) { const {done, value} = await r.read(); if (done) break; out.push(value); n += value.length; } } catch (e) { /* keep what decoded */ }
      const all = new Uint8Array(n); let o = 0; for (const p of out) { all.set(p, o); o += p.length; } return all;
    };
    try { return await run((bytes[0] & 0x0f) === 8 ? 'deflate' : 'deflate-raw'); } catch (e) { return new Uint8Array(0); }
  }

  // Raw value of /Key in a dictionary string: a nested dict, array, reference, name or number.
  function val(dict, key) {
    const m = new RegExp('/' + key + '(?![A-Za-z0-9])\\s*').exec(dict);
    if (!m) return null;
    const i = m.index + m[0].length;
    if (dict.startsWith('<<', i)) {
      let depth = 0, j = i;
      while (j < dict.length) {
        if (dict.startsWith('<<', j)) { depth++; j += 2; continue; }
        if (dict.startsWith('>>', j)) { depth--; j += 2; if (!depth) break; continue; }
        j++;
      }
      return dict.slice(i, j);
    }
    if (dict[i] === '[') { const j = dict.indexOf(']', i); return dict.slice(i, j < 0 ? dict.length : j + 1); }
    const ref = /^(\d+)\s+(\d+)\s+R/.exec(dict.slice(i, i + 30));
    if (ref) return ref[0];
    const tok = /^(\/[^\s/<>[\]()]+|[^\s/<>[\]()]+)/.exec(dict.slice(i, i + 80));
    return tok ? tok[0] : null;
  }

  function* tokens(c) {
    const n = c.length; let i = 0;
    const delim = ch => ' \n\r\t\f\0/[]()<>{}%'.includes(ch);
    while (i < n) {
      const ch = c[i];
      if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f' || ch === '\0') { i++; continue; }
      if (ch === '%') { while (i < n && c[i] !== '\n' && c[i] !== '\r') i++; continue; }
      if (ch === '(') {
        let depth = 1, j = i + 1, out = '';
        while (j < n && depth) {
          const d = c[j];
          if (d === '\\') {
            const e = c[j + 1];
            if (e >= '0' && e <= '7') { let k = j + 1, oct = ''; while (k < j + 4 && c[k] >= '0' && c[k] <= '7') oct += c[k++]; out += String.fromCharCode(parseInt(oct, 8) & 255); j = k; continue; }
            if (e === '\r' || e === '\n') { j += 2; if (e === '\r' && c[j] === '\n') j++; continue; }
            out += ({n:'\n', r:'\r', t:'\t', b:'\b', f:'\f'})[e] ?? e; j += 2; continue;
          }
          if (d === '(') depth++;
          else if (d === ')' && !--depth) { j++; break; }
          out += d; j++;
        }
        yield {t:'str', v:out}; i = j; continue;
      }
      if (ch === '<') {
        if (c[i + 1] === '<') { yield {t:'op', v:'<<'}; i += 2; continue; }
        const j = c.indexOf('>', i); let h = c.slice(i + 1, j < 0 ? n : j).replace(/\s+/g, ''); if (h.length % 2) h += '0';
        let out = ''; for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
        yield {t:'str', v:out}; i = j < 0 ? n : j + 1; continue;
      }
      if (ch === '>' && c[i + 1] === '>') { yield {t:'op', v:'>>'}; i += 2; continue; }
      if (ch === '[' || ch === ']') { yield {t:ch}; i++; continue; }
      if (ch === '/') { let j = i + 1; while (j < n && !delim(c[j])) j++; yield {t:'name', v:c.slice(i + 1, j)}; i = j; continue; }
      if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '+' || ch === '.') {
        let j = i + 1; while (j < n && ((c[j] >= '0' && c[j] <= '9') || c[j] === '.')) j++;
        yield {t:'num', v:parseFloat(c.slice(i, j)) || 0}; i = j; continue;
      }
      let j = i; while (j < n && !delim(c[j])) j++;
      if (j === i) { i++; continue; }
      const op = c.slice(i, j); i = j;
      if (op === 'BI') { const e = c.indexOf('EI', i); i = e < 0 ? n : e + 2; continue; }
      yield {t:'op', v:op};
    }
  }

  const mul = (a, b) => [a[0]*b[0] + a[1]*b[2], a[0]*b[1] + a[1]*b[3], a[2]*b[0] + a[3]*b[2], a[2]*b[1] + a[3]*b[3],
    a[4]*b[0] + a[5]*b[2] + b[4], a[4]*b[1] + a[5]*b[3] + b[5]];

  async function extract(buf) {
    const s = latin.decode(buf);
    const objs = new Map();
    const objRe = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = objRe.exec(s))) {
      const start = m.index + m[0].length;
      const end0 = s.indexOf('endobj', start);
      const sm = /stream\r?\n/g; sm.lastIndex = start;
      const st = sm.exec(s);
      let next;
      if (st && (end0 < 0 || st.index < end0)) {
        const dict = s.slice(start, st.index), ds = st.index + st[0].length;
        const len = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
        let de = len ? ds + Number(len[1]) : -1;
        if (de < 0 || !s.slice(de, de + 24).includes('endstream')) de = s.indexOf('endstream', ds);
        if (de < 0) de = s.length;
        objs.set(Number(m[1]), {dict, ds, de});
        next = s.indexOf('endobj', de);
      } else {
        objs.set(Number(m[1]), {dict: s.slice(start, end0 < 0 ? s.length : end0)});
        next = end0;
      }
      objRe.lastIndex = next < 0 ? s.length : next;
    }
    const data = async o => {
      if (o.data) return o.data;
      let b = buf.subarray(o.ds, o.de);
      if (/\/FlateDecode/.test(o.dict)) b = await inflate(b);
      else if (/\/Filter/.test(o.dict)) b = new Uint8Array(0);
      return (o.data = b);
    };
    // Objects packed inside object streams
    for (const o of [...objs.values()]) {
      if (o.ds == null || !/\/Type\s*\/ObjStm/.test(o.dict)) continue;
      const d = latin.decode(await data(o));
      const N = Number((/\/N\s+(\d+)/.exec(o.dict) || [])[1] || 0), first = Number((/\/First\s+(\d+)/.exec(o.dict) || [])[1] || 0);
      const nums = d.slice(0, first).trim().split(/\s+/).map(Number);
      for (let i = 0; i < N; i++) {
        const on = nums[2*i], off = nums[2*i + 1], nx = i + 1 < N ? nums[2*i + 3] : d.length - first;
        if (!objs.has(on)) objs.set(on, {dict: d.slice(first + off, first + nx)});
      }
    }
    const deref = v => { if (v == null) return null; const r = /^(\d+)\s+\d+\s+R/.exec(v); return r ? objs.get(Number(r[1])) || null : {dict: v}; };

    // Pages in reading order
    const pages = [];
    const walk = (node, res, depth) => {
      if (!node || depth > 24 || pages.length >= MAX_PAGES) return;
      const r = val(node.dict, 'Resources') ?? res;
      if (/\/Type\s*\/Pages\b/.test(node.dict)) {
        for (const k of (val(node.dict, 'Kids') || '').matchAll(/(\d+)\s+\d+\s+R/g)) walk(objs.get(Number(k[1])), r, depth + 1);
      } else pages.push({node, res: r});
    };
    const catalog = [...objs.values()].find(o => /\/Type\s*\/Catalog/.test(o.dict));
    if (catalog) walk(deref(val(catalog.dict, 'Pages')), null, 0);
    if (!pages.length) for (const o of objs.values()) if (/\/Type\s*\/Page(?![s\w])/.test(o.dict) && pages.length < MAX_PAGES) pages.push({node: o, res: val(o.dict, 'Resources')});

    const fontCache = new Map();
    const hexU = h => { if (h.length <= 2) return String.fromCharCode(parseInt(h || '0', 16)); let out = ''; for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.substr(i, 4), 16)); return out; };
    async function fontInfo(num) {
      if (fontCache.has(num)) return fontCache.get(num);
      const f = {bytes: 1, map: null, enc: null, widths: null, first: 0};
      fontCache.set(num, f);
      const o = objs.get(num); if (!o) return f;
      const d = o.dict;
      if (/\/Subtype\s*\/Type0/.test(d)) f.bytes = 2;
      const tu = deref(val(d, 'ToUnicode'));
      if (tu && tu.ds != null) {
        const cm = latin.decode(await data(tu)); const map = new Map();
        const cs = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(cm); if (cs) f.bytes = Math.max(1, cs[1].length / 2);
        for (const b of cm.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
          for (const x of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(x[1], 16), hexU(x[2]));
        for (const b of cm.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
          for (const x of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
            const lo = parseInt(x[1], 16), hi = parseInt(x[2], 16); if (hi - lo > 4096) continue;
            if (x[3][0] === '[') { const arr = [...x[3].matchAll(/<([0-9a-fA-F]*)>/g)].map(y => hexU(y[1])); for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, arr[c - lo]); }
            else { const base = x[3].slice(1, -1), head = base.slice(0, -4), last = parseInt(base.slice(-4) || '0', 16); for (let c = lo; c <= hi; c++) map.set(c, hexU(head + (last + c - lo).toString(16).padStart(4, '0'))); }
          }
        if (map.size) f.map = map;
      }
      if (!f.map) {
        const enc = win.slice();
        const eo = deref(val(d, 'Encoding'));
        const diffs = eo && val(eo.dict, 'Differences');
        if (diffs) { let code = 0; for (const t of diffs.matchAll(/(\d+)|\/([^\s/[\]]+)/g)) { if (t[1]) code = Number(t[1]); else enc[code++ & 255] = glyph(t[2]); } }
        f.enc = enc;
      }
      const fc = val(d, 'FirstChar'), w = deref(val(d, 'Widths'));
      if (fc && w) { f.first = Number(fc); f.widths = (w.dict.match(/-?[\d.]+/g) || []).map(Number); }
      return f;
    }
    async function fontsFor(resVal) {
      const res = deref(resVal); if (!res) return {};
      const fd = deref(val(res.dict, 'Font')); if (!fd) return {};
      const out = {};
      for (const x of fd.dict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) out[x[1]] = await fontInfo(Number(x[2]));
      return out;
    }

    let text = '';
    for (const page of pages) {
      const fonts = await fontsFor(page.res);
      let content = '';
      for (const r of (val(page.node.dict, 'Contents') || '').matchAll(/(\d+)\s+\d+\s+R/g)) {
        const o = objs.get(Number(r[1])); if (o && o.ds != null) content += latin.decode(await data(o)) + '\n';
      }
      const items = [];
      let ctm = [1,0,0,1,0,0], stack = [], tm = [1,0,0,1,0,0], lm = tm, font = null, size = 10, lead = 0, tc = 0, tw = 0, th = 1;
      let ops = [], arr = null;
      const show = str => {
        const f = font || {bytes: 1, enc: win};
        let t = '', w = 0;
        for (let i = 0; i < str.length; i += f.bytes) {
          const code = f.bytes === 2 ? (str.charCodeAt(i) << 8) | (str.charCodeAt(i + 1) || 0) : str.charCodeAt(i);
          const ch = f.map ? (f.map.get(code) ?? '') : (f.enc || win)[code & 255] || '';
          t += ch;
          const gw = f.widths && code >= f.first && f.widths[code - f.first] != null ? f.widths[code - f.first] / 1000 : 0.5;
          w += (gw * size + tc + (ch === ' ' ? tw : 0)) * th;
        }
        const g = mul(tm, ctm);
        const scale = Math.hypot(g[0], g[1]) || 1;
        items.push({x: g[4], y: g[5], s: t, h: Math.abs(size * (Math.hypot(g[2], g[3]) || 1)) || 10, w: w * scale});
        tm = mul([1,0,0,1,w,0], tm);
      };
      for (const tk of tokens(content)) {
        if (tk.t === '[') { arr = []; continue; }
        if (tk.t === ']') { ops.push(arr || []); arr = null; continue; }
        if (tk.t !== 'op') { (arr || ops).push(tk.v); continue; }
        const o = ops; ops = [];
        switch (tk.v) {
          case 'q': stack.push(ctm); break;
          case 'Q': ctm = stack.pop() || ctm; break;
          case 'cm': if (o.length >= 6) ctm = mul(o.slice(-6), ctm); break;
          case 'BT': tm = lm = [1,0,0,1,0,0]; break;
          case 'Tf': font = fonts[o[0]] || null; size = Number(o[1]) || size; break;
          case 'TD': lead = -(o[1] || 0); // falls through
          case 'Td': lm = mul([1,0,0,1,o[0] || 0,o[1] || 0], lm); tm = lm; break;
          case 'Tm': if (o.length >= 6) tm = lm = o.slice(-6); break;
          case 'T*': lm = mul([1,0,0,1,0,-lead], lm); tm = lm; break;
          case 'TL': lead = o[0] || 0; break;
          case 'Tc': tc = o[0] || 0; break;
          case 'Tw': tw = o[0] || 0; break;
          case 'Tz': th = (o[0] ?? 100) / 100; break;
          case 'Tj': if (typeof o[0] === 'string') show(o[0]); break;
          case "'": lm = mul([1,0,0,1,0,-lead], lm); tm = lm; if (typeof o[0] === 'string') show(o[0]); break;
          case '"': tw = o[0] || 0; tc = o[1] || 0; lm = mul([1,0,0,1,0,-lead], lm); tm = lm; if (typeof o[2] === 'string') show(o[2]); break;
          case 'TJ':
            for (const e of (Array.isArray(o[0]) ? o[0] : [])) {
              if (typeof e === 'string') show(e);
              else tm = mul([1,0,0,1,-e / 1000 * size * th,0], tm);
            }
            break;
        }
      }
      let out = '', last = null;
      for (const it of items) {
        if (!it.s) continue;
        if (last && Math.abs(it.y - last.y) > Math.max(2, last.h * 0.5)) out += (last.y - it.y > last.h * 1.9 ? '\n\n' : '\n');
        else if (last) { const gap = it.x - (last.x + last.w); if (gap > last.h * 0.15 && !/\s$/.test(out) && !/^\s/.test(it.s)) out += ' '; }
        out += it.s; last = it;
      }
      text += out + '\n\n';
    }
    return text.replace(/[\u0000-\u0008\u000b\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  return { extract: async buf => { try { return await extract(buf); } catch (e) { return ''; } } };
})();
