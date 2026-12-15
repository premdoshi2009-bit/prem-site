// API for the /sec comment letter page. Serves /api/sec/* by fetching from EDGAR;
// every other request goes straight to the static files in ./public, unchanged.
//
//   GET /api/sec/company?q=AAPL         company + list of comment letters (UPLOAD / CORRESP)
//   GET /api/sec/letters?cik=..&a=..    text of up to 8 letters (accession numbers, comma separated)
//   GET /api/sec/pdf?cik=..&a=..&name=  a letter's PDF, for letters that SEC only publishes as PDF

const SEC_PER_SECOND = 8;      // SEC allows 10 requests per second; stay under it
const SEC_TIMEOUT_MS = 12000;  // give up on a slow SEC answer after this long
const MAX_BATCH = 8;

const TTL = {
  tickers: 24 * 3600,          // ticker list changes rarely
  company: 6 * 3600,           // new letters show up now and then
  letter: 30 * 24 * 3600,      // a filed letter never changes
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/sec/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'method', message: 'Only GET is supported.' }, 405);
    }
    const c = { env, ctx, origin: url.origin };
    try {
      if (url.pathname === '/api/sec/company') return await company(url, c);
      if (url.pathname === '/api/sec/letters') return await letters(url, c);
      if (url.pathname === '/api/sec/pdf') return await pdf(url, c);
      return json({ error: 'not_found', message: 'Unknown endpoint.' }, 404);
    } catch (e) {
      if (e instanceof SecError) return json({ error: 'sec_unavailable', message: e.message }, e.status);
      console.error(e && e.stack || e);
      return json({ error: 'server', message: 'Something went wrong on this end.' }, 500);
    }
  },
};

/* ---------------- talking to SEC ---------------- */

class SecError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Spaces out requests from this isolate so they never exceed SEC_PER_SECOND.
let nextSlot = 0;
async function takeSlot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + Math.ceil(1000 / SEC_PER_SECOND);
  if (at > now) await sleep(at - now);
}

// Returns the Response, or null for 404. Throws SecError when SEC is slow, down or refusing.
async function secFetch(u, c) {
  if (!c.env.SEC_USER_AGENT) throw new SecError('The SEC contact header is not set up on this server.', 500);
  for (let attempt = 0; attempt < 2; attempt++) {
    await takeSlot();
    let r;
    try {
      r = await fetch(u, {
        headers: { 'User-Agent': c.env.SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate' },
        signal: AbortSignal.timeout(Number(c.env.SEC_TIMEOUT_MS) || SEC_TIMEOUT_MS),
      });
    } catch (e) {
      if (attempt === 0) continue;
      throw new SecError(e && e.name === 'TimeoutError'
        ? 'SEC is taking too long to answer.' : 'SEC could not be reached.', 504);
    }
    if (r.status === 404) return null;
    if (r.ok) return r;
    console.warn(`SEC ${r.status} for ${u}`, (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
    // 403 and 429 are how SEC says "slow down"; 5xx is SEC having trouble.
    if (attempt === 0 && (r.status === 403 || r.status === 429 || r.status >= 500)) {
      await sleep(1500);
      continue;
    }
    if (r.status === 403 || r.status === 429) throw new SecError('SEC is limiting requests right now.', 503);
    throw new SecError(`SEC returned an error (${r.status}).`, 502);
  }
}

/* ---------------- caching: per-isolate memory, then the Cache API ---------------- */

const mem = new Map();
function memGet(k) {
  const v = mem.get(k);
  if (!v) return undefined;
  if (v.exp < Date.now()) { mem.delete(k); return undefined; }
  return v.val;
}
function memSet(k, val, ttl) {
  mem.set(k, { val, exp: Date.now() + ttl * 1000 });
  if (mem.size > 400) mem.delete(mem.keys().next().value);
}
const cacheReq = (c, key) => new Request(`${c.origin}/__sec-cache/${key}`);

async function cacheGetText(c, key) {
  const m = memGet(key);
  if (m !== undefined) return m;
  const hit = await caches.default.match(cacheReq(c, key));
  if (!hit) return null;
  const text = await hit.text();
  memSet(key, text, 300);
  return text;
}
function cachePut(c, key, body, ttl, type) {
  if (typeof body === 'string') memSet(key, body, Math.min(ttl, 3600));
  const res = new Response(body, {
    headers: { 'Content-Type': type || 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
  });
  c.ctx.waitUntil(caches.default.put(cacheReq(c, key), res).catch(() => {}));
}

function json(obj, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

/* ---------------- company lookup ---------------- */

let tickerRows = null, tickerRowsAt = 0;

async function loadTickers(c) {
  if (tickerRows && Date.now() - tickerRowsAt < TTL.tickers * 1000) return tickerRows;
  let text = await cacheGetText(c, 'tickers-v1');
  if (!text) {
    const r = await secFetch('https://www.sec.gov/files/company_tickers.json', c);
    if (!r) throw new SecError('SEC ticker list is missing.', 502);
    const j = await r.json();
    text = JSON.stringify(Object.values(j).map(x => [String(x.ticker), Number(x.cik_str), String(x.title)]));
    cachePut(c, 'tickers-v1', text, TTL.tickers);
  }
  tickerRows = JSON.parse(text);
  tickerRowsAt = Date.now();
  return tickerRows;
}

const normName = s => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|lp|holdings?|group|the|sa|nv|ag)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();

// -> { cik } | { choices: [...] } | {}
function resolveQuery(q, rows) {
  if (/^\d{1,10}$/.test(q)) return { cik: Number(q) };
  const t = q.toUpperCase().replace(/\s+/g, '').replace(/[./]/g, '-');
  const exact = rows.find(r => r[0].toUpperCase() === t);
  if (exact) return { cik: exact[1] };

  const nq = normName(q);
  if (!nq) return {};
  const byCik = new Map();
  for (const [ticker, cik, title] of rows) {
    const nt = normName(title);
    let rank = -1;
    if (nt === nq) rank = 0;
    else if (nt.startsWith(nq + ' ') || nt.startsWith(nq)) rank = 1;
    else if ((' ' + nt + ' ').includes(' ' + nq + ' ')) rank = 2;
    else if (nt.includes(nq)) rank = 3;
    if (rank < 0) continue;
    const prev = byCik.get(cik);
    if (!prev || rank < prev.rank) byCik.set(cik, { cik, name: title, ticker, rank });
  }
  const list = [...byCik.values()].sort((a, b) => a.rank - b.rank || a.name.length - b.name.length);
  if (!list.length) return {};
  const exactNames = list.filter(x => x.rank === 0);
  if (list.length === 1 || exactNames.length === 1) return { cik: (exactNames[0] || list[0]).cik };
  return { choices: list.slice(0, 12).map(({ cik, name, ticker }) => ({ cik, name, ticker })) };
}

// Forms that never get a comment letter of their own; left out of the filing index to keep it small.
const SKIP_FORM = /^(3|4|5|144|424|FWP|SC 13|13F|D$|D\/A|CORRESP|UPLOAD|SD|EFFECT|S-8|IRANNOTICE|25-NSE|15-1|CERT|8-A12)/;

async function loadCompany(cik, c) {
  const key = `company-v1-${cik}`;
  const cachedText = await cacheGetText(c, key);
  if (cachedText) return cachedText;

  const pad = String(cik).padStart(10, '0');
  const r = await secFetch(`https://data.sec.gov/submissions/CIK${pad}.json`, c);
  if (!r) return null;
  const sub = await r.json();

  const letters = [];
  const index = {};
  const take = f => {
    for (let i = 0; i < f.accessionNumber.length; i++) {
      const form = f.form[i];
      if (form === 'UPLOAD' || form === 'CORRESP') {
        letters.push({
          acc: f.accessionNumber[i], form, date: f.filingDate[i],
          time: f.acceptanceDateTime ? f.acceptanceDateTime[i] : '', doc: f.primaryDocument[i] || '',
        });
      } else if (!SKIP_FORM.test(form)) {
        index[f.accessionNumber[i]] = [form, f.filingDate[i], f.reportDate ? f.reportDate[i] : ''];
      }
    }
  };
  take(sub.filings.recent);
  // Older filings live in extra files listed under filings.files.
  for (const file of sub.filings.files || []) {
    const fr = await secFetch(`https://data.sec.gov/submissions/${file.name}`, c);
    if (!fr) throw new SecError('Part of the filing history is missing on SEC right now.', 502);
    take(await fr.json());
  }
  letters.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));

  const text = JSON.stringify({
    cik: Number(cik), name: sub.name, tickers: sub.tickers || [], exchanges: sub.exchanges || [],
    letters, index, fetched: new Date().toISOString(),
  });
  cachePut(c, key, text, TTL.company);
  return text;
}

async function company(url, c) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!q) return json({ error: 'bad_request', message: 'Type a ticker or company name.' }, 400);
  const res = /^\d{1,10}$/.test(q) ? { cik: Number(q) } : resolveQuery(q, await loadTickers(c));
  if (res.choices) return json({ choices: res.choices }, 200, 3600);
  const notFound = () => json({ error: 'not_found', message: `No company on EDGAR matches “${q}”.` }, 404);
  if (!res.cik) return notFound();
  const text = await loadCompany(res.cik, c);
  if (!text) return notFound();
  return new Response(text, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
  });
}

/* ---------------- letters ---------------- */

const ACC = /^\d{10}-\d{2}-\d{6}$/;
const archiveBase = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}`;

async function letters(url, c) {
  const cik = url.searchParams.get('cik') || '';
  const accs = (url.searchParams.get('a') || '').split(',').filter(Boolean);
  if (!/^\d{1,10}$/.test(cik) || !accs.length || accs.length > MAX_BATCH || !accs.every(a => ACC.test(a))) {
    return json({ error: 'bad_request', message: 'Bad letter request.' }, 400);
  }
  // Run in parallel; secFetch spaces the actual SEC requests out.
  const out = await Promise.all(accs.map(acc => loadLetter(Number(cik), acc, c).catch(e => {
    if (!(e instanceof SecError)) throw e;
    return { acc, error: e.message };
  })));
  const anyFailed = out.some(x => x.error);
  return json({ letters: out }, 200, anyFailed ? 0 : 86400);
}

async function loadLetter(cik, acc, c) {
  const key = `letter-v1-${acc}`;
  const hit = await cacheGetText(c, key);
  if (hit) return JSON.parse(hit);

  const r = await secFetch(`${archiveBase(cik, acc)}/${acc}.txt`, c);
  if (!r) {
    const missing = { acc, kind: 'none' };
    cachePut(c, key, JSON.stringify(missing), TTL.letter);
    return missing;
  }
  const raw = await readSubmission(r);
  const info = parseSubmission(raw);

  let result;
  if (info.pdf) {
    // SEC publishes some letters only as PDF. Keep the decoded PDF so the page can read it without another SEC trip.
    cachePut(c, `pdf-v1-${acc}`, info.pdf, TTL.letter, 'application/pdf');
    result = { acc, form: info.form, ref: info.ref, kind: 'pdf', file: info.file };
  } else {
    const text = info.text || '';
    result = {
      acc, form: info.form, ref: info.ref, kind: text.trim() ? info.kind : 'none',
      head: text.slice(0, 6000), tail: text.length > 6000 ? text.slice(-2500) : '',
    };
  }
  cachePut(c, key, JSON.stringify(result), TTL.letter);
  return result;
}

// Reads the full submission text. Company letters can carry huge exhibits, so for those
// stop once the first document (the letter itself) is complete.
async function readSubmission(r) {
  const reader = r.body.getReader();
  const dec = new TextDecoder('utf-8');
  let text = '';
  const cap = 8 * 1024 * 1024;
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    text += dec.decode(value, { stream: true });
    if (bytes > cap) { reader.cancel().catch(() => {}); break; }
    if (!/CONFORMED SUBMISSION TYPE:\s*UPLOAD/.test(text.slice(0, 4000)) && text.includes('</SEC-HEADER>')) {
      const firstDocEnd = text.indexOf('</DOCUMENT>');
      if (firstDocEnd > 0) { reader.cancel().catch(() => {}); break; }
    }
  }
  return text;
}

function parseSubmission(raw) {
  const header = raw.slice(0, Math.max(0, raw.indexOf('</SEC-HEADER>')) || 4000);
  const form = (header.match(/CONFORMED SUBMISSION TYPE:\s*(\S+)/) || [])[1] || '';
  const ref = (header.match(/PUBLIC REFERENCE ACCESSION NUMBER:\s*(\d{10}-\d{2}-\d{6})/) || [])[1] || '';

  const docs = [];
  const re = /<DOCUMENT>([\s\S]*?)(?:<\/DOCUMENT>|$)/g;
  let m;
  while ((m = re.exec(raw))) {
    const d = m[1];
    const t = d.indexOf('<TEXT>');
    docs.push({
      type: ((d.match(/<TYPE>([^\n<]+)/) || [])[1] || '').trim(),
      file: ((d.match(/<FILENAME>([^\n<]+)/) || [])[1] || '').trim(),
      body: t >= 0 ? d.slice(t + 6).replace(/<\/TEXT>\s*$/, '') : d,
    });
  }
  // SEC's own letters come with a text version (type TEXT-EXTRACT) on newer filings.
  const extract = docs.find(d => d.type === 'TEXT-EXTRACT');
  if (extract) return { form, ref, kind: 'text', text: tidy(stripSgml(extract.body)) };

  const main = docs[0];
  if (!main) return { form, ref, kind: 'none', text: '' };
  if (/<PDF>/i.test(main.body)) {
    const pdf = uudecode(main.body);
    return { form, ref, kind: 'pdf', file: main.file, pdf: pdf && pdf.length > 100 ? pdf : null, text: '' };
  }
  if (/<(html|body|p|div|font|table)[\s>]/i.test(main.body)) return { form, ref, kind: 'html', text: htmlToText(main.body) };
  return { form, ref, kind: 'text', text: tidy(stripSgml(main.body)) };
}

function uudecode(s) {
  const lines = s.split(/\r?\n/);
  let i = lines.findIndex(l => /^begin \d+ /.test(l));
  if (i < 0) return null;
  const out = new Uint8Array(s.length);
  let o = 0;
  for (i++; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === 'end') break;
    if (!l) continue;
    const n = (l.charCodeAt(0) - 32) & 63;
    if (!n) continue;
    let w = 0;
    for (let j = 1; w < n; j += 4) {
      const a = (((l.charCodeAt(j) || 32) - 32) & 63), b = (((l.charCodeAt(j + 1) || 32) - 32) & 63);
      const c2 = (((l.charCodeAt(j + 2) || 32) - 32) & 63), d = (((l.charCodeAt(j + 3) || 32) - 32) & 63);
      const trio = [(a << 2) | (b >> 4), ((b & 15) << 4) | (c2 >> 2), ((c2 & 3) << 6) | d];
      for (const x of trio) if (w < n) { out[o++] = x & 255; w++; }
    }
  }
  return out.slice(0, o);
}

const stripSgml = s => s.replace(/<\/?(PAGE|S|C|FN|CAPTION|TABLE|PRE)>/gi, '');

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  mdash: '—', ndash: '–', sect: '§', bull: '•', middot: '·', hellip: '…', copy: '©', reg: '®', trade: '™', zwnj: '', zwj: '' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n === 160 ? ' ' : (n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '');
    }
    const v = ENT[e.toLowerCase()];
    return v === undefined ? all : v;
  });
}

function htmlToText(h) {
  let s = h.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|center|blockquote)\s*>/gi, '\n')
    .replace(/<(p|div|tr|li|h[1-6]|table|center|blockquote)(\s[^>]*)?>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return tidy(decodeEntities(s));
}

function tidy(s) {
  return s.replace(/\r/g, '').replace(/[ \t ]+/g, ' ')
    .split('\n').map(l => l.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------------- PDF passthrough ---------------- */

async function pdf(url, c) {
  const cik = url.searchParams.get('cik') || '';
  const acc = url.searchParams.get('a') || '';
  const name = url.searchParams.get('name') || '';
  if (!/^\d{1,10}$/.test(cik) || !ACC.test(acc) || !/^[\w.-]{1,80}\.pdf$/i.test(name)) {
    return json({ error: 'bad_request', message: 'Bad PDF request.' }, 400);
  }
  const headers = { 'Content-Type': 'application/pdf', 'Cache-Control': 'public, max-age=86400' };
  const hit = await caches.default.match(cacheReq(c, `pdf-v1-${acc}`));
  if (hit) return new Response(hit.body, { headers });

  const r = await secFetch(`${archiveBase(cik, acc)}/${name}`, c);
  if (!r) return json({ error: 'not_found', message: 'That PDF is not on EDGAR.' }, 404);
  const buf = await r.arrayBuffer();
  cachePut(c, `pdf-v1-${acc}`, buf, TTL.letter, 'application/pdf');
  return new Response(buf, { headers });
}
