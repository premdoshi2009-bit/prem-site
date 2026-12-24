// API for the /sec comment letter page. Serves /api/sec/* by fetching from EDGAR;
// every other request goes straight to the static files in ./public, and an address
// that doesn't exist gets ./public/404.html.
//
//   GET /api/sec/company?q=AAPL         company + list of comment letters (UPLOAD / CORRESP)
//                                       a very long filing history comes in parts: add &part=1&files=73 for the next one
//   GET /api/sec/letters?cik=..&a=..    text of up to 8 letters (accession numbers, comma separated)
//   GET /api/sec/pdf?cik=..&a=..&name=  a letter's PDF, for letters that SEC only publishes as PDF
//   GET /api/sec/suggest?q=app          up to 8 companies for the search box; add &old=1 for ones without a ticker
//   GET /api/sec/letter?cik=..&a=..     one letter in full, for reading on the page
//   GET /api/sec/search?q=..&by=sec     letters from every company that contain a phrase (by=sec or by=co)
//   GET /api/sec/new                    the last days EDGAR published filings; add ?d=20261221 for that day's letters
//
// /api/handwriting/* (accounts for the handwriting maker) lives in handwriting.js, and its own address in address.js.

import { address } from './address.js';
import { handwriting } from './handwriting.js';

const SEC_PER_SECOND = 8;      // SEC allows 10 requests per second; stay under it
const SEC_TIMEOUT_MS = 12000;  // give up on a slow SEC answer after this long
const MAX_BATCH = 8;
const FILES_PER_PART = 24;     // this server may make 50 requests per visit; banks' filing lists can be over 70 files

const TTL = {
  tickers: 24 * 3600,          // ticker list changes rarely
  company: 6 * 3600,           // new letters show up now and then
  letter: 30 * 24 * 3600,      // a filed letter never changes
  missing: 24 * 3600,          // a letter EDGAR answered 404 for
  search: 24 * 3600,           // which letters contain a phrase
  days: 3600,                  // the list of days with new filings; EDGAR adds one each evening
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const there = address(request, env, url);
    if (there) return there;
    if (url.pathname.startsWith('/api/handwriting/')) return handwriting(request, env);
    if (!url.pathname.startsWith('/api/sec/')) return page(request, env, url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'method', message: 'Only GET is supported.' }, 405);
    }
    const c = { env, ctx, origin: url.origin };
    try {
      if (url.pathname === '/api/sec/company') return await company(url, c);
      if (url.pathname === '/api/sec/letters') return await letters(url, c);
      if (url.pathname === '/api/sec/pdf') return await pdf(url, c);
      if (url.pathname === '/api/sec/suggest') return await suggest(url, c);
      if (url.pathname === '/api/sec/letter') return await fullLetter(url, c);
      if (url.pathname === '/api/sec/search') return await search(url, c);
      if (url.pathname === '/api/sec/new') return await newLetters(url, c);
      return json({ error: 'not_found', message: 'Unknown endpoint.' }, 404);
    } catch (e) {
      if (e instanceof SecError) return json({ error: 'sec_unavailable', message: e.message }, e.status);
      console.error(e && e.stack || e);
      return json({ error: 'server', message: 'Something went wrong on this end.' }, 500);
    }
  },
};

// A file from ./public, or the "page not found" page (still sent as a 404) when there is none.
async function page(request, env, url) {
  const r = await env.ASSETS.fetch(request);
  if (r.status !== 404) return r;
  const missing = await env.ASSETS.fetch(new URL('/404', url));
  return missing.ok ? new Response(missing.body, { status: 404, headers: missing.headers }) : r;
}

/* ---------------- talking to SEC ---------------- */

// retryable: SEC was slow, limiting or having trouble, so the same request may work a moment later.
class SecError extends Error {
  constructor(message, status = 502, retryable = false) { super(message); this.status = status; this.retryable = retryable; }
}

const RETRY_PAUSE_MS = 1500;

// Runs fn; if SEC was slow or limiting, waits a moment and runs it again (once, unless told otherwise).
async function withRetry(fn, what, times = 1, pauseMs = RETRY_PAUSE_MS) {
  for (let n = 0; ; n++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof SecError) || !e.retryable || n >= times) throw e;
      console.warn(`Retrying ${what} after: ${e.message}`);
      await sleep(pauseMs);
    }
  }
}

// Turns a failure while reading SEC's answer (timeout, dropped connection) into a retryable SecError.
async function readBody(p) {
  try { return await p; }
  catch (e) {
    if (e instanceof SecError) throw e;
    throw new SecError(e && e.name === 'TimeoutError' ? 'SEC is taking too long to answer.' : 'SEC stopped answering partway through.', 504, true);
  }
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

// One request to SEC. Returns the Response, or null for 404. Throws SecError when SEC is slow, down or refusing;
// callers wrap it in withRetry. The timeout also covers reading the body.
async function secFetch(u, c) {
  if (!c.env.SEC_USER_AGENT) throw new SecError('The SEC contact header is not set up on this server.', 500);
  await takeSlot();
  let r;
  try {
    r = await fetch(u, {
      headers: { 'User-Agent': c.env.SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate' },
      signal: AbortSignal.timeout(Number(c.env.SEC_TIMEOUT_MS) || SEC_TIMEOUT_MS),
    });
  } catch (e) {
    throw new SecError(e && e.name === 'TimeoutError'
      ? 'SEC is taking too long to answer.' : 'SEC could not be reached.', 504, true);
  }
  if (r.status === 404) return null;
  if (r.ok) return r;
  console.warn(`SEC ${r.status} for ${u}`, (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
  // 403 and 429 are how SEC says "slow down"; 5xx is SEC having trouble.
  if (r.status === 403 || r.status === 429) throw new SecError('SEC is limiting requests right now.', 503, true);
  throw new SecError(`SEC returned an error (${r.status}).`, 502, r.status >= 500);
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
    const j = await withRetry(async () => {
      const r = await secFetch('https://www.sec.gov/files/company_tickers.json', c);
      if (!r) throw new SecError('SEC ticker list is missing.', 502);
      return readBody(r.json());
    }, 'ticker list');
    text = JSON.stringify(Object.values(j).map(x => [String(x.ticker), Number(x.cik_str), String(x.title)]));
    cachePut(c, 'tickers-v1', text, TTL.tickers);
  }
  tickerRows = JSON.parse(text);
  tickerRowsAt = Date.now();
  return tickerRows;
}

// Lower case, without accents or apostrophes, so "McDonald's" finds MCDONALDS CORP and "Estée" finds ESTEE.
const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f'\u2018\u2019`]/g, '').toLowerCase();
const squash = s => plain(s).replace(/[^a-z0-9]+/g, '');
const normName = s => plain(s).replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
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
  // Nothing matched word for word: try without the spaces, so "jp morgan" finds JPMORGAN CHASE.
  const run = squash(nq);
  if (!byCik.size && run.length > 3) for (const [ticker, cik, title] of rows) {
    if (!byCik.has(cik) && squash(normName(title)).startsWith(run)) byCik.set(cik, { cik, name: title, ticker, rank: 1 });
  }
  const list = [...byCik.values()].sort((a, b) => a.rank - b.rank || a.name.length - b.name.length);
  if (!list.length) return {};
  const exactNames = list.filter(x => x.rank === 0);
  if (list.length === 1 || exactNames.length === 1) return { cik: (exactNames[0] || list[0]).cik };
  return { choices: list.slice(0, 12).map(({ cik, name, ticker }) => ({ cik, name, ticker })) };
}

// Forms that never get a comment letter of their own; left out of the filing index to keep it small.
const SKIP_FORM = /^([345](\/A)?$|144|424|497|FWP|SC 13[DFG]|13F|D$|D\/A|CORRESP|UPLOAD|SD|EFFECT|S-8|IRANNOTICE|25-NSE|15-1|CERT|8-A12)/;

// Sorts a list of filings into comment letters and everything a letter could be about.
function takeFilings(f, letters, index) {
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
}

// Older filings live in extra files, numbered from 1. Reads one part's worth of them.
async function takeOlder(cik, part, files, letters, index, c) {
  const pad = String(cik).padStart(10, '0');
  for (let n = part * FILES_PER_PART + 1; n <= Math.min(files, (part + 1) * FILES_PER_PART); n++) {
    const name = `CIK${pad}-submissions-${String(n).padStart(3, '0')}.json`;
    takeFilings(await withRetry(async () => {
      const r = await secFetch(`https://data.sec.gov/submissions/${name}`, c);
      if (!r) throw new SecError('Part of the filing history is missing on SEC right now.', 502);
      return readBody(r.json());
    }, name), letters, index);
  }
}

async function loadPart(cik, part, files, c) {
  const key = `part-v1-${cik}-${part}-${files}`;
  const hit = await cacheGetText(c, key);
  if (hit) return hit;
  const letters = [], index = {};
  await takeOlder(cik, part, files, letters, index, c);
  const text = JSON.stringify({ letters, index });
  cachePut(c, key, text, TTL.company);
  return text;
}

async function loadCompany(cik, c) {
  const key = `company-v4-${cik}`;
  const cachedText = await cacheGetText(c, key);
  if (cachedText) return cachedText;

  const pad = String(cik).padStart(10, '0');
  const sub = await withRetry(async () => {
    const r = await secFetch(`https://data.sec.gov/submissions/CIK${pad}.json`, c);
    return r ? readBody(r.json()) : null;
  }, `submissions ${cik}`);
  if (!sub) return null;

  const letters = [];
  const index = {};
  takeFilings(sub.filings.recent, letters, index);
  const files = (sub.filings.files || []).length;
  await takeOlder(cik, 0, files, letters, index, c);
  letters.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));

  const text = JSON.stringify({
    cik: Number(cik), name: sub.name, tickers: sub.tickers || [], exchanges: sub.exchanges || [],
    former: (sub.formerNames || []).map(f => [String(f.name || ''), String(f.to || '').slice(0, 10)]).filter(f => f[0]),
    letters, index, files, parts: Math.max(1, Math.ceil(files / FILES_PER_PART)), fetched: new Date().toISOString(),
  });
  cachePut(c, key, text, TTL.company);
  return text;
}

async function company(url, c) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (!q) return json({ error: 'bad_request', message: 'Type a ticker or company name.' }, 400);
  const part = Number(url.searchParams.get('part')), files = Number(url.searchParams.get('files'));
  if (url.searchParams.has('part')) {
    if (!/^\d{1,10}$/.test(q) || !Number.isInteger(part) || !Number.isInteger(files) || part < 1 || files > 999 || part * FILES_PER_PART >= files) return json({ error: 'bad_request', message: 'Bad history request.' }, 400);
    return new Response(await loadPart(Number(q), part, files, c), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' } });
  }
  const res = /^\d{1,10}$/.test(q) ? { cik: Number(q) } : resolveQuery(q, await loadTickers(c));
  if (res.choices) return json({ choices: res.choices }, 200, 3600);
  const notFound = () => json({ error: 'not_found', message: `No company on EDGAR matches “${q}”.` }, 404);
  if (!res.cik) {
    // Not trading under a ticker today: it may have been bought, gone bankrupt or gone private.
    const old = await oldCompanies(q, c);
    const same = old.filter(x => normName(x.name) === normName(q));
    if (old.length === 1 || same.length === 1) res.cik = (same[0] || old[0]).cik;
    else if (old.length) return json({ choices: old.slice(0, 12) }, 200, 3600);
    else return notFound();
  }
  const text = await loadCompany(res.cik, c);
  if (!text) return notFound();
  return new Response(text, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
  });
}

// Companies for what's typed so far. SEC lists tickers biggest company first, so ties keep that order.
async function suggest(url, c) {
  const q = plain((url.searchParams.get('q') || '').trim()).slice(0, 40), run = squash(q);
  if (!q) return json({ companies: [] }, 200, 3600);
  if (url.searchParams.get('old')) return json({ companies: q.length < 3 ? [] : (await oldCompanies((url.searchParams.get('q') || '').slice(0, 40), c)).slice(0, 4) }, 200, 3600);
  const t = q.replace(/[./\s]/g, '-');
  const best = new Map();
  for (const [ticker, cik, title] of await loadTickers(c)) {
    const tk = ticker.toLowerCase(), name = plain(title);
    let rank = -1;
    if (tk === t) rank = 0;
    else if (name.startsWith(q)) rank = 1;
    else if (tk.startsWith(t)) rank = 2;
    else if (q.length > 1 && name.includes(' ' + q)) rank = 3;
    else if (run.length > 3 && squash(name).startsWith(run)) rank = 4;
    if (rank < 0) continue;
    const prev = best.get(cik);
    if (!prev || rank < prev.rank) best.set(cik, { ticker, cik, name: title, rank });
  }
  const companies = [...best.values()].sort((a, b) => a.rank - b.rank).slice(0, 8)
    .map(({ ticker, cik, name }) => ({ ticker, cik, name }));
  return json({ companies }, 200, 3600);
}

// Companies found by a name today's ticker list doesn't have: ones that stopped trading, and ones that changed their name.
async function oldCompanies(q, c) {
  q = q.toLowerCase().replace(/[^\p{L}\d&.' -]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = normName(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const key = `old-v3-${encodeURIComponent(q)}`;
  let text = await cacheGetText(c, key);
  if (!text) {
    const today = new Date().toISOString().slice(0, 10);
    const buckets = await withRetry(async () => {
      const r = await secFetch(`https://efts.sec.gov/LATEST/search-index?entityName=${encodeURIComponent(q)}&forms=UPLOAD,CORRESP&dateRange=custom&startdt=2001-01-01&enddt=${today}`, c);
      const j = r && await readBody(r.json());
      if (!j || !j.hits) throw new SecError('SEC\u2019s search is having trouble right now.', 502, true);
      return ((j.aggregations || {}).entity_filter || {}).buckets || [];
    }, `companies named ${q}`, 3, 700);
    const listed = new Map(), found = new Map();
    for (const [ticker, cik, title] of await loadTickers(c)) if (!listed.has(cik)) listed.set(cik, { ticker, title });
    const fits = name => { const parts = normName(name).split(' '); return words.every(w => parts.some(p => p.startsWith(w))); };
    for (const b of buckets) {
      const m = /^(.*?)\s*(?:\([^()]*\)\s*)?\(CIK (\d+)\)$/.exec(String(b.key)); if (!m) continue;
      const cik = Number(m[2]), name = m[1].trim(), now = listed.get(cik);
      if (!fits(name) || (now && fits(now.title))) continue;   // the ticker list already finds it
      const x = found.get(cik) || { ticker: now ? now.ticker : '', cik, name, now: now ? now.title : undefined, n: 0 };
      x.n += Number(b.doc_count) || 0; found.set(cik, x);
    }
    // Names that start with what was typed first, then whoever has the most letters.
    const lead = x => normName(x.name).startsWith(words.join(' ')) ? 0 : 1;
    text = JSON.stringify([...found.values()].sort((a, b) => lead(a) - lead(b) || b.n - a.n).map(({ n, ...x }) => x));
    cachePut(c, key, text, TTL.search);
  }
  return JSON.parse(text);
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
  // Run in parallel; secFetch spaces the actual SEC requests out. One letter failing never sinks the batch.
  const out = await Promise.all(accs.map(acc => loadLetter(Number(cik), acc, c).catch(e => {
    if (!(e instanceof SecError)) console.error(`letter ${acc}`, e && e.stack || e);
    return { acc, error: e instanceof SecError ? e.message : 'This letter could not be read.' };
  })));
  const anyFailed = out.some(x => x.error);
  return json({ letters: out }, 200, anyFailed ? 0 : 86400);
}

// Cached letters come straight back. Otherwise fetch from SEC, retrying once if SEC was slow or limiting.
// Only a successful read is cached; a failure throws and leaves the cache untouched.
async function loadLetter(cik, acc, c) {
  const key = `letter-v1-${acc}`;
  const hit = await cacheGetText(c, key);
  if (hit) return JSON.parse(hit);

  const { result, pdf, missing } = await withRetry(() => fetchLetter(cik, acc, c), `letter ${acc}`);
  if (pdf) cachePut(c, `pdf-v1-${acc}`, pdf, TTL.letter, 'application/pdf');
  // A letter EDGAR doesn't have (404) is cached for a shorter time, in case it shows up later.
  cachePut(c, key, JSON.stringify(result), missing ? TTL.missing : TTL.letter);
  return result;
}

async function fetchLetter(cik, acc, c) {
  const r = await secFetch(`${archiveBase(cik, acc)}/${acc}.txt`, c);
  if (!r) return { result: { acc, kind: 'none' }, missing: true };
  const raw = await readBody(readSubmission(r));
  const info = parseSubmission(raw);
  if (info.pdf) {
    // SEC publishes some letters only as PDF. The decoded PDF is cached so the page can read it without another SEC trip.
    return { result: { acc, form: info.form, ref: info.ref, kind: 'pdf', file: info.file }, pdf: info.pdf };
  }
  const text = info.text || '';
  return {
    result: {
      acc, form: info.form, ref: info.ref, kind: text.trim() ? info.kind : 'none',
      head: text.slice(0, 6000), tail: text.length > 6000 ? text.slice(-2500) : '',
    },
  };
}

/* ---------------- a phrase, across every company ---------------- */

// One page (100 files) of EDGAR's full-text search, kept to comment letters. A letter can be there twice, as a PDF
// and as text, so files are folded into letters; total and next count files, which is how EDGAR pages them.
const SEARCH_PAGE = 100;
async function search(url, c) {
  const q = (url.searchParams.get('q') || '').replace(/["\u201C\u201D<>\\]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^([\s\S]{0,300})(?:\s[\s\S]*)?$/, '$1').slice(0, 300);   // cut a long one between words, never inside one
  const by = url.searchParams.get('by') === 'co' ? 'CORRESP' : 'UPLOAD';
  const from = Math.min(9900, Math.max(0, Math.floor(Number(url.searchParams.get('from')) / SEARCH_PAGE) * SEARCH_PAGE || 0));
  if ((q.match(/[\p{L}\d]/gu) || []).length < 2) return json({ error: 'bad_request', message: 'Type at least two letters.' }, 400);
  const key = `search-v1-${by}-${from}-${encodeURIComponent(q.toLowerCase())}`;
  const hit = await cacheGetText(c, key);
  if (hit) return json(JSON.parse(hit), 200, 3600);
  const today = new Date().toISOString().slice(0, 10);
  const j = await withRetry(async () => {
    const r = await secFetch(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(`"${q}"`)}&forms=${by}&dateRange=custom&startdt=2001-01-01&enddt=${today}&from=${from}`, c);
    const body = r && await readBody(r.json());
    if (!body || !body.hits || !Array.isArray(body.hits.hits)) throw new SecError('SEC\u2019s search is having trouble right now.', 502, true);
    return body.hits;
  }, `search ${by} ${from}`, 3, 700);   // this service often fails once or twice, then works
  const found = new Map();
  for (const h of j.hits) {
    const x = h._source || {}, cik = Number((x.ciks || [])[0]);
    if (!ACC.test(x.adsh || '') || !cik || found.has(x.adsh)) continue;
    const name = String((x.display_names || [])[0] || '').replace(/\s*\(CIK \d+\)\s*$/, '').replace(/\s+\([^()]*\)\s*$/, '').trim();
    found.set(x.adsh, { acc: x.adsh, cik, name, date: x.file_date });
  }
  const total = Number(j.total && j.total.value) || 0, next = from + SEARCH_PAGE;
  const out = { total, next: j.hits.length && next < Math.min(total, 10000) ? next : null, letters: [...found.values()] };
  cachePut(c, key, JSON.stringify(out), TTL.search);
  return json(out, 200, 3600);
}

/* ---------------- letters that just became public ---------------- */

// EDGAR dates a letter by the day it was sent, which can be months before anyone may read it. Its index for each day
// lists what was published that day, so that is where new letters show up.
const DAY_INDEX = 'https://www.sec.gov/Archives/edgar/daily-index';
const DAYS_SHOWN = 6;
async function newLetters(url, c) {
  const d = url.searchParams.get('d');
  if (d === null) return json({ days: await publishedDays(c) }, 200, 900);
  if (!/^20\d{6}$/.test(d) || !(await publishedDays(c)).includes(d)) return json({ error: 'not_found', message: 'No filings listed for that day.' }, 404);
  const key = `newday-v1-${d}`;
  let text = await cacheGetText(c, key);
  if (!text) {
    const index = await withRetry(async () => {
      const r = await secFetch(`${quarterOf(d)}/form.${d}.idx`, c);
      if (!r) throw new SecError('SEC has not posted that day yet.', 502);
      return readBody(r.text());
    }, `new letters ${d}`);
    text = JSON.stringify({ day: d, companies: lettersInIndex(index, await loadTickers(c)) });
    cachePut(c, key, text, TTL.letter);
  }
  return json(JSON.parse(text), 200, 3600);
}
const quarterOf = d => `${DAY_INDEX}/${d.slice(0, 4)}/QTR${Math.ceil(Number(d.slice(4, 6)) / 3)}`;

async function publishedDays(c) {
  const hit = await cacheGetText(c, 'days-v1');
  if (hit) return JSON.parse(hit);
  const now = new Date(), days = [];
  // Early in a quarter the last few days are still in the one before.
  for (let back = 0; back < 2 && days.length < DAYS_SHOWN; back++) {
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back * 3, 1));
    const j = await withRetry(async () => {
      const r = await secFetch(`${DAY_INDEX}/${at.getUTCFullYear()}/QTR${Math.floor(at.getUTCMonth() / 3) + 1}/index.json`, c);
      return r ? readBody(r.json()) : null;
    }, 'list of days');
    for (const x of (j && j.directory && j.directory.item) || []) { const m = /^form\.(\d{8})\.idx$/.exec(x.name); if (m) days.push(m[1]); }
  }
  const list = days.sort().reverse().slice(0, DAYS_SHOWN);
  if (list.length) cachePut(c, 'days-v1', JSON.stringify(list), TTL.days);
  return list;
}

// Lines look like "UPLOAD   Company Name   1234567   20260422   edgar/data/…". They are sorted by form, so jump to each block.
function lettersInIndex(index, tickers) {
  const byCik = new Map();
  for (const form of ['UPLOAD', 'CORRESP']) {
    let i = index.indexOf(`\n${form} `);
    while (i >= 0 && index.startsWith(`${form} `, i + 1)) {
      const end = index.indexOf('\n', i + 1), line = index.slice(i + 1, end < 0 ? undefined : end);
      const m = /^\S+\s+(.+?)\s+(\d{1,10})\s+(\d{4})-?(\d\d)-?(\d\d)\s+edgar\//.exec(line);
      if (m) {
        const cik = Number(m[2]), date = `${m[3]}-${m[4]}-${m[5]}`;
        const x = byCik.get(cik) || { cik, name: m[1], ticker: '', sec: 0, co: 0, first: date, last: date };
        x[form === 'UPLOAD' ? 'sec' : 'co']++;
        if (date < x.first) x.first = date;
        if (date > x.last) x.last = date;
        byCik.set(cik, x);
      }
      i = end;
    }
  }
  for (const [ticker, cik] of tickers) { const x = byCik.get(cik); if (x && !x.ticker) x.ticker = ticker; }
  return [...byCik.values()].filter(x => x.sec);
}

const FULL_MAX = 400000;   // characters; a few company letters run to hundreds of pages

// The whole text of one letter. Letters SEC only has as a PDF come back as kind 'pdf' and the page reads the PDF itself.
async function fullLetter(url, c) {
  const cik = url.searchParams.get('cik') || '';
  const acc = url.searchParams.get('a') || '';
  if (!/^\d{1,10}$/.test(cik) || !ACC.test(acc)) return json({ error: 'bad_request', message: 'Bad letter request.' }, 400);
  const key = `full-v3-${acc}`;
  const hit = await cacheGetText(c, key);
  if (hit) return json(JSON.parse(hit), 200, 86400);
  const info = await withRetry(async () => {
    const r = await secFetch(`${archiveBase(Number(cik), acc)}/${acc}.txt`, c);
    return r ? parseSubmission(await readBody(readSubmission(r)), true) : null;
  }, `full letter ${acc}`);
  if (!info) return json({ error: 'not_found', message: 'That letter is not on EDGAR.' }, 404);
  if (info.pdf) {
    cachePut(c, `pdf-v1-${acc}`, info.pdf, TTL.letter, 'application/pdf');
    return json({ acc, kind: 'pdf', file: info.file }, 200, 86400);
  }
  const text = info.text || '';
  const out = { acc, kind: text.trim() ? info.kind : 'none', text: text.slice(0, FULL_MAX), cut: text.length > FULL_MAX };
  cachePut(c, key, JSON.stringify(out), TTL.letter);
  return json(out, 200, 86400);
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

function parseSubmission(raw, tables) {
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
  if (/<(html|body|p|div|font|table)[\s>]/i.test(main.body)) return { form, ref, kind: 'html', text: tables ? htmlWithTables(main.body) : htmlToText(main.body) };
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

// The letter's text, with each table of figures kept on a line of its own: a marker, then its rows as
// [text, columns wide, rows tall]. Other tables only hold the page layout, so they become plain text.
const TABLE_MARK = '\u241E';
function htmlWithTables(h) {
  const kept = [];
  // Footnote numbers become raised ones, so "2018" with note 1 doesn't read as "20181".
  h = h.replace(/<sup\b[^>]*>((?:\s|&nbsp;|<\/?(?:font|b|i|span)\b[^>]*>)*\(?\d{1,2}\)?(?:\s|&nbsp;|<\/?(?:font|b|i|span)\b[^>]*>)*)<\/sup>/gi,
    (all, n) => n.replace(/<[^>]*>/g, '').replace(/[()]/g, '').replace(/\d/g, d => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]));
  const html = h.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table\s*>/gi, (all, inside) => {
    const rows = [];
    for (const [, tr] of inside.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/tr|<tr\b|$)/gi)) {
      const cells = [];
      for (const [, attrs, body] of tr.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]|<t[dh]\b|$)/gi)) {
        const span = k => Math.min(60, Math.max(1, Number((attrs.match(new RegExp(`${k}\\s*=\\s*["']?(\\d+)`, 'i')) || [])[1]) || 1));
        cells.push([htmlToText(body).replace(/\s+/g, ' '), span('colspan'), span('rowspan')]);
      }
      if (cells.some(x => x[0])) rows.push(cells);
    }
    const figures = r => r.filter(x => /^[$(\s-]*\d[\d,.]*[)%\s]*$/.test(x[0])).length;
    if (rows.filter(r => figures(r) > 1).length < 2) return all;
    kept.push(TABLE_MARK + JSON.stringify(rows));
    return `\n\n${TABLE_MARK}${kept.length - 1};\n\n`;
  });
  return htmlToText(html).replace(new RegExp(`${TABLE_MARK}(\\d+);`, 'g'), (all, n) => kept[n] || '');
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

  const buf = await withRetry(async () => {
    const r = await secFetch(`${archiveBase(cik, acc)}/${name}`, c);
    return r ? readBody(r.arrayBuffer()) : null;
  }, `pdf ${acc}`);
  if (!buf) return json({ error: 'not_found', message: 'That PDF is not on EDGAR.' }, 404);
  cachePut(c, `pdf-v1-${acc}`, buf, TTL.letter, 'application/pdf');
  return new Response(buf, { headers });
}
