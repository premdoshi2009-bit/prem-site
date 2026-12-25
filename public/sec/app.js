'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pause = ms => new Promise(r => setTimeout(r, ms));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// EDGAR writes many names in capitals ("FORD MOTOR CO"). Short words that could be initials stay as they are.
const SMALL = {INC:'Inc', CO:'Co', CORP:'Corp', LTD:'Ltd', THE:'The', AND:'and', OF:'of', FOR:'for', COM:'Com', NEW:'New', AIR:'Air', OIL:'Oil', GAS:'Gas', BIG:'Big', SUN:'Sun', RED:'Red', BED:'Bed'};
function pretty(name) {
  const s = String(name || '').replace(/\s*[\/\\]\s*([A-Z]{2,3}\s*[\/\\]?)?\s*$/, '');
  if (/[a-z]/.test(s)) return s;
  return s.replace(/[A-Z]+/g, (w, at) => SMALL[w] && !(at === 0 && /^(and|of|for)$/.test(SMALL[w])) ? SMALL[w] : w.length < 4 ? w : w[0] + w.slice(1).toLowerCase())
    .replace(/(['’])S\b/g, '$1s').replace(/\bMc([a-z])/g, (all, c) => 'Mc' + c.toUpperCase()).replace(/\bJpmorgan\b/g, 'JPMorgan');
}
const short = name => pretty(name).replace(/,?\s+(Inc|Incorporated|Corp|Corporation|Co|Ltd|Limited|plc|LLC|L\.?P)\.?$/i, '');
const bareName = name => short(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
const after = n => n <= 0 ? 'same day' : n === 1 ? 'the next day' : `${n} days later`;

/* ---------------- talking to the API ---------------- */
class ApiError extends Error { constructor(msg, kind, status) { super(msg); this.kind = kind; this.status = status; } }
async function api(path, as = 'json') {
  let r;
  try { r = await fetch(path, { signal: AbortSignal.timeout(45000) }); }
  catch (e) { throw new ApiError('The request timed out or the connection dropped.', 'network'); }
  if (as === 'buf' && r.ok) return new Uint8Array(await r.arrayBuffer());
  let body = null; try { body = await r.json(); } catch (e) {}
  if (!r.ok) throw new ApiError(body && body.message || `Request failed (${r.status}).`, body && body.error || 'server', r.status);
  return body;
}

/* ---------------- landing: real letters worth reading ---------------- */
// Quotes are word for word from the letters named by acc. [[ ]] marks the part under the red pen;
// find is a piece of the same sentence, used to jump to it when the letter opens.
const EXCHANGES = [
  { co:'Groupon', cik:1490281, acc:'0000000000-11-039811', date:'2011-06-30', find:'customers and merchants are all you care about',
    q:'Please balance the statements regarding the premise that [[your customers and merchants are all you care about]] with a discussion of your fiduciary duty to shareholders.',
    adate:'2011-07-14', aacc:'0001047469-11-006336', afind:'customers and merchants are not “all” the Company cares about', a:'… has revised the heading of the subject section to clarify that customers and merchants are not “all” the Company cares about.' },
  { co:'Google', cik:1288776, acc:'0000000000-13-062206', date:'2013-11-13', find:'primarily attributable to mobile advertising',
    q:'If the decline is primarily attributable to mobile advertising, explain why [[quantification of mobile activity would not be meaningful]].',
    adate:'2013-12-20', aacc:'0001288776-13-000074', afind:'refrigerators, car dashboards, thermostats, glasses, and watches', a:'… a few years from now, we and other companies could be serving ads and other content on refrigerators, car dashboards, thermostats, glasses, and watches …' },
  { co:'Allbirds', cik:1653909, acc:'0000000000-21-011158', date:'2021-09-14', find:'the following unsupportable statements',
    q:'Please remove the following unsupportable statements from the filing: … that you aspire to reward investors with [[“eye-popping” returns]] over the long-term.',
    adate:'2021-09-15', aacc:'0001628280-21-018719', afind:'pages 30, 106, 136, and 149', a:'In response to the Staff’s comment, the Company has revised the disclosure on pages 30, 106, 136, and 149 …' },
  { co:'Twitter', cik:1418091, acc:'0000000000-22-006544', date:'2022-06-15', find:'average number of false or spam accounts',
    q:'We note your estimate that the average number of false or spam accounts during fiscal 2021 continues to represent [[fewer than 5% of mDAU]].',
    adate:'2022-06-22', aacc:'0001193125-22-178858', afind:'internal review of a sample of accounts', a:'… is based on an internal review of a sample of accounts and the application of Twitter’s business judgment.' },
];
const PICKS = [
  { co:'Elon Musk', cik:1418091, acc:'0000000000-22-005977', yr:2022, find:'deal cannot move forward', hook:'He tweeted that the Twitter deal “cannot move forward”. The SEC asked why his filing didn’t say so' },
  { co:'Coinbase', cik:1679788, acc:'0000000000-20-011705', yr:2020, find:'your legal analysis as to why you believe you can conclude', hook:'Asked to explain why the crypto it trades aren’t securities' },
  { co:'Tesla', cik:1318605, acc:'0000000000-10-010920', yr:2010, find:'qualitative statement regarding', hook:'Told to stop calling the Lexus RX350 “prestigious”' },
  { co:'Lyft', cik:1759509, acc:'0000000000-19-000781', yr:2019, find:'driver support is', hook:'Asked to back up its “best-in-class” driver support' },
  { co:'Hertz', cik:1657853, acc:'0000000000-20-005640', yr:2020, find:'is a novel way', hook:'Told to say that selling stock while bankrupt is “a novel way” to raise money' },
  { co:'Reddit', cik:1713445, acc:'0000000000-22-002034', yr:2022, find:'we continue to object', hook:'“We continue to object” to leaving Bitcoin write-downs out of its adjusted earnings' },
];
// Letters EDGAR made public in the last few days, newest day first. Companies people can look up by ticker come first.
const NEW_FIRST = 6;
let newRows = [];
async function showNew() {
  const box = $('new'), list = $('new-list');
  if (newRows.length || box.dataset.on) return;
  box.dataset.on = '1'; box.hidden = false;
  list.innerHTML = Array(4).fill('<li class="sk-row" aria-hidden="true"><span class="sk"></span><span class="sk"></span></li>').join('');
  try {
    const { days: dates } = await api('/api/sec/new');
    const seen = new Set();
    for (const d of dates.slice(0, 5)) {
      let day; try { day = await api(`/api/sec/new?d=${d}`); } catch (e) { continue; }
      const fresh = day.companies.filter(x => !seen.has(x.cik)); fresh.forEach(x => seen.add(x.cik));
      newRows.push(...fresh.sort((a, b) => !a.ticker - !b.ticker).map(x => ({...x, day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`})));
      drawNew(false);
    }
  } catch (e) {}
  if (!newRows.length) { box.hidden = true; delete box.dataset.on; } else drawNew(true);
}
let newAll = false;
function drawNew(done) {
  const rows = newAll ? newRows : newRows.slice(0, NEW_FIRST), today = new Date().toISOString().slice(0, 4);
  $('new-list').innerHTML = rows.map(x => {
    const n = [plural(x.sec, 'SEC letter'), x.co ? plural(x.co, 'reply', 'replies') : 'no reply on file'].join(', ');
    return `<li><a href="?q=${x.cik}" data-company="${x.cik}"><span class="co">${esc(pretty(x.name))}</span><span class="hook">${n}, written ${fmtRange(x.first, x.last)}</span><span class="yr mono quiet">${fmtDate(x.day).replace(`, ${today}`, '')}</span></a></li>`;
  }).join('');
  const more = $('new-more'); more.hidden = !done || newAll || newRows.length <= NEW_FIRST;
  more.textContent = `Show all ${newRows.length}`;
}
$('new-more').onclick = () => { newAll = true; drawNew(true); };
$('new-list').onclick = e => { const a = e.target.closest('[data-company]'); if (a && plainClick(e)) { e.preventDefault(); lookup(a.dataset.company); } };

// Phrases worth looking up across every company.
const IDEAS = ['bitcoin', 'artificial intelligence', 'climate change', 'fantasy sports'];
$('ideas').innerHTML = '<span class="quiet">Or search all letters for</span>' + IDEAS.map(x => `<a class="link" href="${findHref(x)}" data-find="${esc(x)}">${esc(x)}</a>`).join('');
$('ideas').onclick = e => { const a = e.target.closest('[data-find]'); if (a && plainClick(e)) { e.preventDefault(); findPhrase(a.dataset.find); } };

const letterHref = x => `?q=${x.cik}&letter=${x.acc}`;
let exAt = 0;
function showExchange(first) {
  const x = EXCHANGES[exAt], box = $('exchange');
  const gap = days(x.date, x.adate);
  box.classList.remove('swap');
  box.innerHTML = `<article class="sheet ask"><div class="from mono"><b>The SEC to ${esc(x.co)}</b><span class="quiet">${fmtDate(x.date)}</span></div>
      <p class="quote">${esc(x.q).replace('[[', '<span class="pen">').replace(']]', '</span>')}</p></article>
    <article class="sheet answer"><div class="from mono"><b>${esc(x.co)}</b><span class="quiet">${after(gap)}</span></div>
      <p class="quote">${esc(x.a)}</p></article>`;
  if (!first) { void box.offsetWidth; box.classList.add('swap'); }
  $('open-ex').href = letterHref(x);
}
$('next-ex').onclick = () => { exAt = (exAt + 1) % EXCHANGES.length; showExchange(); };
$('open-ex').onclick = e => { if (plainClick(e)) { e.preventDefault(); goTo(EXCHANGES[exAt]); } };
const plainClick = e => !(e.metaKey || e.ctrlKey || e.shiftKey || e.button);
$('picks').innerHTML = PICKS.map((x, i) => `<li><a href="${letterHref(x)}" data-pick="${i}"><span class="co">${esc(x.co)}</span><span class="hook">${esc(x.hook)}</span><span class="yr mono quiet">${x.yr}</span></a></li>`).join('');
$('picks').onclick = e => { const a = e.target.closest('[data-pick]'); if (a && plainClick(e)) { e.preventDefault(); goTo(PICKS[a.dataset.pick]); } };
function goTo(x) { history.pushState({}, '', letterHref(x)); route(x.find); }

// Companies looked up on this device, newest first.
const RECENT = 'sec-recent';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT)) || []; } catch (e) { return []; } };
function remember(data) {
  const me = [data.tickers[0] || String(data.cik), pretty(data.name)];
  try { localStorage.setItem(RECENT, JSON.stringify([me, ...recent().filter(r => r[0] !== me[0])].slice(0, 5))); } catch (e) {}
}
function showTries() {
  const mine = recent().filter(r => Array.isArray(r) && r[0]);
  const list = mine.length ? mine.map(r => [r[0], /^\d+$/.test(r[0]) ? r[1] : r[0]]) : [['AAPL','AAPL'],['TSLA','TSLA'],['NFLX','NFLX'],['Peloton','Peloton']];
  $('tries').innerHTML = `<span class="quiet">${mine.length ? 'Looked up before' : 'Try'}</span>` + list.map(([q, label]) => `<button type="button" class="link" data-q="${esc(q)}">${esc(label)}</button>`).join('');
}
$('tries').onclick = e => { const b = e.target.closest('[data-q]'); if (b) lookup(b.dataset.q); };

/* ---------------- search box with suggestions ---------------- */
const status = $('status'), result = $('result'), input = $('q'), go = $('go'), sugg = $('sugg'), form = $('form');
let sAt = -1, sList = [], sRun = 0, sTimer = 0;
const sCache = new Map();
function hideSugg() { sRun++; clearTimeout(sTimer); sugg.hidden = true; sAt = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
function markSugg(i) {
  sAt = i;
  [...sugg.children].forEach((li, k) => li.setAttribute('aria-selected', k === i));
  if (i >= 0) input.setAttribute('aria-activedescendant', `s${i}`); else input.removeAttribute('aria-activedescendant');
}
async function suggest() {
  const q = input.value.trim().toLowerCase(), my = ++sRun;
  if (!q) return hideSugg();
  if (!sCache.has(q)) {
    try { sCache.set(q, (await api(`/api/sec/suggest?q=${encodeURIComponent(q)}`)).companies); }
    catch (e) { return; }   // search still works without suggestions
  }
  if (my !== sRun || document.activeElement !== input) return;
  drawSugg(q);
  // Companies without a ticker take a trip to SEC, so they join the list a moment later.
  if (q.length > 2 && !sOld.has(q)) {
    await pause(300); if (my !== sRun) return;
    try { sOld.set(q, (await api(`/api/sec/suggest?old=1&q=${encodeURIComponent(q)}`)).companies); } catch (e) { return; }
    if (my === sRun && document.activeElement === input && sOld.get(q).length) drawSugg(q, sAt >= 0 ? sList[sAt] : null);
  }
}
const sOld = new Map();
const tooShort = phrase => (phrase.match(/[\p{L}\d]/gu) || []).length < 2;   // nothing useful to look for
function drawSugg(q, keep) {
  const now = sCache.get(q), old = sOld.get(q) || [];
  sList = [...now.slice(0, old.length ? 7 - Math.min(3, old.length) : 7), ...old.slice(0, 3), ...(tooShort(input.value) ? [] : [{ find: input.value.trim() }])];
  sugg.innerHTML = sList.map((c, i) => c.find ? `<li id="s${i}" class="all" role="option" aria-selected="false" data-i="${i}"><span class="cn">Search every letter for “${esc(c.find)}”</span></li>` : `<li id="s${i}" role="option" aria-selected="false" data-i="${i}"><span class="mono${c.ticker ? '' : ' quiet'}">${esc(c.ticker || 'no ticker')}</span><span class="cn">${esc(pretty(c.name))}${c.now ? `<span class="quiet">, now ${esc(pretty(c.now))}</span>` : ''}</span></li>`).join('');
  if (!sList.length) { sugg.hidden = true; input.setAttribute('aria-expanded', 'false'); return markSugg(-1); }
  sugg.hidden = false; input.setAttribute('aria-expanded', 'true');
  markSugg(keep ? sList.findIndex(x => keep.find ? x.find : x.cik === keep.cik) : -1);
}
input.addEventListener('input', () => { clearTimeout(sTimer); sTimer = setTimeout(suggest, 90); });
input.addEventListener('focus', () => input.select());
input.addEventListener('blur', () => setTimeout(hideSugg, 120));
input.addEventListener('keydown', e => {
  if (e.key === 'Escape') return hideSugg();
  if (sugg.hidden || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const n = sList.length; markSugg(e.key === 'ArrowDown' ? (sAt + 1) % n : (sAt <= 0 ? n : sAt) - 1);
});
sugg.addEventListener('pointerdown', e => e.preventDefault());   // keep focus in the box
sugg.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pickSugg(sList[li.dataset.i]); });
function pickSugg(c) { hideSugg(); input.blur(); if (c.find) findPhrase(c.find); else lookup(c.ticker || String(c.cik)); }
form.addEventListener('submit', e => {
  e.preventDefault();
  if (!sugg.hidden && sAt >= 0) return pickSugg(sList[sAt]);
  hideSugg(); input.blur(); lookup(input.value);
});
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || $('reader').open || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
  e.preventDefault(); input.focus();
});

/* ---------------- page state ---------------- */
let run = 0;
let cur = null;      // { q, data, letters, threads, others, view, topic }

function setView(v) {
  if (document.body.dataset.view === v) return;
  document.body.dataset.view = v;
  if (v === 'home') document.querySelector('.pitch').insertBefore(form, document.querySelector('.hints')); else $('top').append(form);
}
function setBusy(b) { go.disabled = b; result.setAttribute('aria-busy', b ? 'true' : 'false'); }

// What the page is doing now, and how much is done (0 to 1).
function showProgress(text, frac) {
  const p = $('progress'); if (!p) return;
  p.querySelector('.ptext').textContent = text;
  p.querySelector('.fill').style.transform = `scaleX(${frac || 0})`;
  p.querySelector('.track').setAttribute('aria-valuenow', Math.round((frac || 0) * 100));
}
const progressHtml = () => `<div class="progress on" id="progress"><div class="ptext mono"></div><div class="track" role="progressbar" aria-label="Loading letters" aria-valuemin="0" aria-valuemax="100"><div class="fill"></div></div></div>`;
const skLetter = w => `<div class="sk-letter"><span class="sk"></span><div><span class="sk" style="width:38%"></span><span class="sk" style="width:${w}%"></span><span class="sk" style="width:${w - 14}%"></span></div></div>`;
const skThread = open => `<div class="sk-thread" aria-hidden="true"><span class="sk sk-ttl"></span><span class="sk sk-meta"></span>${open ? skLetter(94) + skLetter(86) : ''}</div>`;
function showSkeleton() {
  result.innerHTML = `<section class="company" aria-hidden="true"><h1><span class="sk"></span></h1><div class="facts"><span class="sk"></span></div></section>${progressHtml()}<div class="sk sk-chart"></div><div class="threads">${skThread(true) + skThread() + skThread()}</div>`;
}
function showNote(title, text, retry, phrase) {
  if (phrase && tooShort(phrase)) phrase = '';
  status.textContent = '';
  result.innerHTML = `<div class="note" role="alert"><h2>${esc(title)}</h2><p>${esc(text)}</p>${retry ? '<button class="btn second" type="button" id="retry">Try again</button>' : ''}${phrase ? `<button class="btn second" type="button" id="find-it">Search every letter for “${esc(phrase)}”</button>` : ''}</div>`;
  if (phrase) $('find-it').onclick = () => findPhrase(phrase);
  if (retry) $('retry').onclick = retry;
}

// Shows whatever the address bar says: the landing page, a company, or a company with one letter open.
function route(find) {
  const p = new URLSearchParams(location.search), q = (p.get('q') || '').trim(), acc = p.get('letter'), phrase = (p.get('find') || '').trim();
  if (phrase && !q) { closeReader(); return showFind(phrase, p.get('by') === 'co' ? 'co' : 'sec'); }
  if (phrase && typeof find !== 'string') find = phrase;
  if (!q) {
    run++; cur = null; closeReader(); setView('home'); setBusy(false); showTries(); showNew();
    result.innerHTML = ''; status.textContent = ''; input.value = ''; document.title = 'SEC comment letters · Prem Doshi';
    return;
  }
  if (!cur || cur.q !== q) lookup(q, false);
  if (acc && /^\d{10}-\d{2}-\d{6}$/.test(acc)) openReader(acc, typeof find === 'string' ? find : ''); else closeReader();
}
window.addEventListener('popstate', () => route());
$('home').onclick = e => { if (plainClick(e)) { e.preventDefault(); history.pushState({}, '', '/sec/'); route(); scrollTo(0, 0); } };

async function lookup(q, push = true) {
  q = q.trim();
  if (!q) return;
  const my = ++run;
  cur = { q, data: null, letters: [], threads: [], others: [], view: new Map(), topic: '' };
  setView('company');
  input.value = /^\d+$/.test(q) ? '' : q;
  if (push) { history.pushState({}, '', `?q=${encodeURIComponent(q)}`); scrollTo(0, 0); }
  document.title = `${q} · SEC comment letters`;
  setBusy(true);
  showSkeleton();
  const label = /^\d+$/.test(q) ? 'the company' : q;
  showProgress(`Finding ${label} on the SEC’s site…`, 0.03);
  status.textContent = `Finding ${label} on the SEC’s site`;
  // A link to one letter opens that letter again, not just the company behind it.
  const again = () => { if (!new URLSearchParams(location.search).get('letter')) return lookup(q, false); cur = null; route(rFind || undefined); };
  let data;
  try {
    data = await api(`/api/sec/company?q=${encodeURIComponent(q)}`);
    // Big banks have filed so much that the list comes in several parts.
    for (let part = 1; part < (data.parts || 1); part++) {
      if (my !== run) return;
      showProgress(`${pretty(data.name)} has a very long filing history, reading part ${part + 1} of ${data.parts}…`, 0.03);
      const older = await api(`/api/sec/company?q=${data.cik}&part=${part}&files=${data.files}`);
      data.letters.push(...older.letters); Object.assign(data.index, older.index);
    }
    data.letters?.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  } catch (e) {
    if (my !== run) return;
    setBusy(false);
    if (e.kind === 'not_found') return showNote(`No company found for “${q}”`, 'Check the ticker, or try the company’s name. This covers companies with letters on EDGAR, including ones that no longer trade. Those are found by name, not by their old ticker.', null, q);
    if (e.kind === 'sec_unavailable' || e.kind === 'network') return showNote('SEC isn’t answering right now', `${e.message} EDGAR is sometimes slow or down for maintenance. Try again in a minute.`, again);
    return showNote('Something went wrong', e.message, again);
  }
  if (my !== run) return;
  if (data.choices) {
    setBusy(false); status.textContent = '';
    result.innerHTML = `<div class="note"><h2>A few companies match “${esc(q)}”</h2><p>Pick one.</p></div>
      <div class="choices">${data.choices.map(c => `<button type="button" data-q="${esc(c.ticker || c.cik)}"><span class="cn">${esc(pretty(c.name))}${c.now ? `, now ${esc(pretty(c.now))}` : ''}</span><span class="mono quiet">${esc(c.ticker || 'no ticker')}</span></button>`).join('')}</div>`;
    result.querySelectorAll('[data-q]').forEach(b => b.onclick = () => lookup(b.dataset.q));
    return;
  }
  // A company that no longer trades goes by the name it had when its letters were written, not by what its shell is called now.
  const last = data.letters[0], then = !data.tickers.length && last && (data.former || []).filter(f => f[1] >= last.date).sort((a, b) => a[1].localeCompare(b[1]))[0];
  if (then && bareName(then[0]) !== bareName(data.name)) { data.now = data.name; data.name = then[0]; }
  else { const was = (data.former || []).slice().sort((a, b) => b[1].localeCompare(a[1])).find(f => bareName(f[0]) !== bareName(data.name)); if (was) data.was = was[0]; }
  cur.data = data;
  document.title = `${pretty(data.name)} · SEC comment letters`;
  if (!input.value && data.tickers[0]) input.value = data.tickers[0];
  remember(data);
  if (!data.letters.length) {
    setBusy(false); status.textContent = '';
    result.innerHTML = companyHead(data) + `<div class="note" style="margin-top:32px"><h2>No comment letters on EDGAR</h2><p>${esc(pretty(data.name))} has no SEC comment letters or responses on EDGAR. ${EARLIER[data.cik] ? 'Its older letters are still under its earlier name, linked above.' : 'Either the SEC hasn’t reviewed its filings with comments, or the letters aren’t public yet.'}</p></div>`;
    return;
  }
  try {
    await loadLetters(data, my);
  } catch (e) {
    if (my !== run) return;
    console.error(e);
    setBusy(false);
    showNote('Something went wrong reading these letters', 'Try again, or open the company’s filings on sec.gov.', () => lookup(q, false));
  }
}

/* ---------------- loading a company's letters ---------------- */
// Runs at most n of the given jobs at once, in the order they were added.
function pool(n) {
  let on = 0; const waiting = [];
  const next = () => { while (on < n && waiting.length) { on++; const [fn, ok, no] = waiting.shift(); fn().then(ok, no).finally(() => { on--; next(); }); } };
  return fn => new Promise((ok, no) => { waiting.push([fn, ok, no]); next(); });
}

const STALL_MS = 2500;   // a group of letters normally takes about a second; past this, start the next one meanwhile
const MAX_GROUPS = 3;    // groups being waited on at once, to stay under SEC's request limit
const PDFS_AT_ONCE = 3;

// Reads letters newest first and shows each review as soon as its letters are in.
async function loadLetters(data, my) {
  const letters = cur.letters = data.letters.map(x => ({...x}));
  const byAcc = new Map(letters.map(L => [L.acc, L]));
  const total = letters.length, failed = [], retry = [], pdfJobs = [], view = cur.view;
  const inPool = pool(PDFS_AT_ONCE);
  let done = 0, doing = 'Pulling letters from the SEC…', lastMove = Date.now(), drawTimer = 0;

  result.innerHTML = companyHead(data) + progressHtml() + chartHtml(letters) + '<div class="topics" id="topics" role="group" aria-label="Filter by topic"></div><div class="threads" id="threads"></div>';
  wireChart();
  status.textContent = `Pulling ${plural(total, 'letter')} from the SEC`;
  const tick = () => showProgress(`${Date.now() - lastMove > 4000 ? 'SEC is slow, still pulling…' : doing} ${done} of ${total}`, 0.05 + 0.95 * done / total);
  const draw = () => { drawTimer = 0; if (my === run) drawPartial(data, letters, view); };
  const ready = L => {
    L.ready = true; done++; lastMove = Date.now(); tick(); drawTimer ||= setTimeout(draw, 80);
    const m = markOf(L.acc); if (m && !L.failed) m.classList.add('in');
  };

  const getGroup = async (group, tries) => {
    for (let t = 1; ; t++) {
      try { return (await api(`/api/sec/letters?cik=${data.cik}&a=${group.map(L => L.acc).join(',')}`)).letters; }
      catch (e) { if (t >= tries || my !== run) return group.map(L => ({acc: L.acc, error: e.message})); await pause(1500); }
    }
  };
  const readPdf = async (L, info) => {
    if (my !== run) return;
    let text = '';
    L.file = info.file || L.doc;
    try { text = await pdfText(data.cik, L); }
    catch (e) { failed.push(L); L.failed = true; }
    if (my !== run) return;
    const usable = isText(text);
    analyze(L, usable ? {...info, head: text.slice(0, 6000), tail: text.length > 6000 ? text.slice(-2500) : ''} : info, data.name);
    if (usable) L.full = fixChars(text); else if (!L.failed) L.scanned = true;
    ready(L);
  };
  const take = (infos, lastTry) => {
    if (my !== run) return;
    for (const info of infos) {
      const L = byAcc.get(info.acc); if (!L || L.ready) continue;
      if (info.error && !lastTry) { retry.push(L); continue; }
      if (info.error) { failed.push(L); L.failed = true; analyze(L, {}, data.name); ready(L); continue; }
      // The short wait lets the server finish saving its copy of the PDF, so reading it isn't another trip to SEC.
      if (info.kind === 'pdf') { pdfJobs.push(pause(300).then(() => inPool(() => readPdf(L, info)))); continue; }
      analyze(L, info, data.name);
      // Short letters are already whole, unless they hold a table: those come from the full copy, which keeps its columns.
      if (L.head && !L.tail && !(info.kind === 'html' && /\n[$(]?\d[\d,.]*[)%]?\n+[$(]?\d[\d,.]*[)%]?\n/.test(L.head))) L.full = L.head;
      ready(L);
    }
  };

  tick(); draw();
  const clock = setInterval(() => { if (my === run) tick(); }, 1000);
  try {
    const waiting = new Set(), groups = [];
    for (let i = 0; i < total; i += 8) {
      const job = getGroup(letters.slice(i, i + 8), 2).then(infos => take(infos, false)).finally(() => waiting.delete(job));
      waiting.add(job); groups.push(job);
      // Normally one group at a time. If SEC stalls on one, move on and let it catch up.
      await Promise.race([job, pause(STALL_MS)]);
      while (waiting.size >= MAX_GROUPS) await Promise.race(waiting);
      if (my !== run) return;
    }
    await Promise.all(groups);
    // Letters SEC didn't answer the first time get one more try after a short pause.
    if (retry.length) {
      doing = 'Asking the SEC again…'; tick();
      await pause(2000);
      for (let i = 0; i < retry.length && my === run; i += 8) take(await getGroup(retry.slice(i, i + 8), 1), true);
    }
    if (my !== run) return;
    doing = 'Reading the PDF letters…'; tick();
    await Promise.all(pdfJobs);
  } finally { clearInterval(clock); clearTimeout(drawTimer); }
  if (my !== run) return;
  setBusy(false);
  render(data, letters, failed, view);
}
const isText = t => (t.match(/[A-Za-z]/g) || []).length > 60;
const pdfText = async (cik, L) => PDFText.extract(await api(`/api/sec/pdf?cik=${cik}&a=${L.acc}&name=${encodeURIComponent(L.file || L.doc)}`, 'buf'));

/* ---------------- the chart: every letter, by year ---------------- */
const markOf = acc => result.querySelector(`.mark[data-acc="${acc}"]`);
const secUrl = (L, cik) => `https://www.sec.gov/Archives/edgar/data/${cik}/${L.acc.replace(/-/g, '')}/${L.doc || L.acc + '.txt'}`;
function chartHtml(letters) {
  const asc = letters.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const [y0, m0] = parts(asc[0].date), [y1, m1] = parts(asc[asc.length - 1].date);
  // Two calendar years or less reads better by month.
  const monthly = (y1 * 12 + m1) - (y0 * 12 + m0) < 24;
  const cols = [];
  if (monthly) for (let k = y0 * 12 + m0 - 1; k <= y1 * 12 + m1 - 1; k++) cols.push([`${Math.floor(k / 12)}-${String(k % 12 + 1).padStart(2, '0')}`, k % 12 === 0 || !cols.length ? `${MON[k % 12]} ’${String(Math.floor(k / 12)).slice(2)}` : MON[k % 12]]);
  else for (let y = y0; y <= y1; y++) cols.push([String(y), String(y)]);
  const inCol = (key, form) => asc.filter(L => L.form === form && L.date.startsWith(key));
  let up = 1, down = 1;
  for (const [key] of cols) { up = Math.max(up, inCol(key, 'UPLOAD').length); down = Math.max(down, inCol(key, 'CORRESP').length); }
  const mark = Math.max(4, Math.min(12, Math.floor(104 / Math.max(up, down)) - 2));
  const h = n => n * (mark + 2) + 8;
  const stack = (key, form, cls) => `<div class="stack ${cls}">${inCol(key, form).map(L => `<i class="mark" data-acc="${L.acc}"></i>`).join('')}</div>`;
  const secN = asc.filter(L => L.form === 'UPLOAD').length;
  return `<figure class="chart" id="chart" aria-label="Letters by ${monthly ? 'month' : 'year'}: ${secN} from the SEC, ${asc.length - secN} from the company. Each one is listed below.">
    <figcaption class="mono"><span id="cap" class="quiet"></span><span class="keys" aria-hidden="true"><span class="s">The SEC</span><span>The company</span></span></figcaption>
    <div class="cols ${cols.length < 13 ? 'few' : ''} ${cols.length > 12 ? 'many' : cols.length > 7 ? 'some' : ''}" id="cols" aria-hidden="true" style="--mark:${mark}px;--up:${h(up)}px;--down:${h(down)}px">${cols.map(([key, label]) => `<div class="col">${stack(key, 'UPLOAD', 'up')}<div class="yr-l"><span>${label}</span></div>${stack(key, 'CORRESP', 'down')}</div>`).join('')}</div>
  </figure>`;
}
const CAP = 'Each mark is one letter';
function threadOf(acc) { return cur && cur.threads.find(t => t.letters.some(L => L.acc === acc)); }
function wireChart() {
  const cols = $('cols'), cap = $('cap'); cap.textContent = CAP;
  // The nearest mark in the column under the pointer, so small marks are still easy to hit.
  const near = e => {
    const col = e.target.closest('.col'); if (!col) return null;
    let best = null, d = 1e9;
    for (const m of col.querySelectorAll('.mark')) { const r = m.getBoundingClientRect(), k = Math.abs(e.clientY - (r.top + r.height / 2)); if (k < d) { d = k; best = m; } }
    return best;
  };
  let lit = null;
  const light = m => {
    if (m === lit) return; lit = m;
    if (!m) { cap.textContent = CAP; cap.className = 'quiet'; return dimChart(); }
    const L = cur.letters.find(x => x.acc === m.dataset.acc), t = threadOf(L.acc);
    cap.className = '';
    cap.textContent = `${L.form === 'UPLOAD' ? 'The SEC' : 'The company'} on ${fmtDate(L.date)}${t && t.label ? `, about ${t.label}` : ''}`;
    dimChart(new Set((t ? t.letters : [L]).map(x => x.acc)));
  };
  cols.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') light(near(e)); });
  cols.addEventListener('pointerleave', () => light(null));
  cols.addEventListener('click', e => { const m = near(e); if (m) showLetter(m.dataset.acc); });
}
// Fades every mark except the given letters. With none given, goes back to the topic being filtered, if any.
function dimChart(accs) {
  const cols = $('cols'); if (!cols) return;
  if (!accs && cur.topic) accs = new Set(cur.threads.filter(t => t.topics.includes(cur.topic)).flatMap(t => t.letters.map(L => L.acc)));
  cols.classList.toggle('dim', !!accs);
  if (accs) cols.querySelectorAll('.mark').forEach(m => m.classList.toggle('lit', accs.has(m.dataset.acc)));
}

/* ---------------- the list of reviews ---------------- */
// Companies that got a new number at the SEC after a merger or reorganization. Their older letters stay under the old number.
const EARLIER = {
  2115436: [34088, 'Exxon Mobil Corp'], 2012383: [1364742, 'the old BlackRock'], 2134688: [96021, 'Sysco Corp'],
  2161815: [1001085, 'the old Brookfield Corp'], 2155396: [1406234, 'Brookfield Infrastructure Partners L.P.'], 2154631: [1533232, 'Brookfield Renewable Partners L.P.'], 2058897: [1071371, 'Bancolombia'], 1652044: [1288776, 'Google Inc.'], 1744489: [1001039, 'the old Walt Disney Co'],
  1613103: [64670, 'Medtronic Inc'], 1730168: [1649338, 'Broadcom Pte. Ltd.'], 1649338: [1441634, 'Avago Technologies'],
  1707925: [884905, 'Praxair, now Linde Inc'], 1739940: [701221, 'the old Cigna'], 1571996: [826083, 'Dell Inc'], 833444: [53669, 'the old Johnson Controls'],
};
function companyHead(data) {
  const old = EARLIER[data.cik];
  const facts = [data.tickers.join(', '), [...new Set(data.exchanges)].filter(Boolean).join(', '), `CIK ${data.cik}`, data.now ? `now ${pretty(data.now)}` : data.was ? `formerly ${pretty(data.was)}` : ''].filter(Boolean);
  return `<section class="company"><h1>${esc(pretty(data.name))}</h1><div class="facts mono quiet">${facts.map(f => `<span>${esc(f)}</span>`).join('')}${old ? `<a class="link" href="?q=${old[0]}" data-company="${old[0]}">Older letters, under ${esc(old[1])}</a>` : ''}</div></section>`;
}

function letterHtml(L, cik, prev) {
  const sec = L.form === 'UPLOAD', url = esc(secUrl(L, cik));
  const when = `<div class="when mono">${fmtDate(L.date)}${prev ? `<span class="gap quiet">${after(days(prev.date, L.date))}</span>` : ''}</div>`;
  const who = `<div class="who"><b>${sec ? 'The SEC' : esc(pretty(L.who))}</b>${L.whoDetail ? `<span>, ${esc(L.whoDetail)}</span>` : ''}${L.closing ? '<span>, closing letter</span>' : ''}</div>`;
  // SEC didn't answer for this letter after both tries: put the way to read it where the preview would be.
  const text = L.failed ? `<p class="excerpt missing">SEC didn’t answer when this page asked for the letter, so there’s no preview.</p>`
    : L.scanned ? `<p class="excerpt missing">This letter is a scanned image, so there’s no text to show.</p>`
    : !L.excerpt ? `<p class="excerpt missing">No text preview for this letter.</p>` : `<p class="excerpt">${esc(L.excerpt)}</p>`;
  const read = L.scanned ? '' : `<button type="button" class="link" data-read="${L.acc}">Read the letter</button>`;
  return `<li class="letter ${sec ? 'sec' : 'co'}" id="l-${L.acc}">${when}<div class="body">${who}${text}<div class="acts">${read}<a class="link mono quiet" href="${url}" target="_blank" rel="noopener">sec.gov</a></div></div></li>`;
}

function threadHtml(t, cik) {
  const n = t.letters.length, d = days(t.first, t.last);
  return `<details class="thread">
      <summary>
        <h2 class="ttl">${esc(t.label || 'Filing not named in the letters')}</h2>
        <span class="toggle">${icon('down')}</span>
        <div class="tmeta mono quiet">
          <span>${fmtRange(t.first, t.last)}</span>
          <span>${plural(n, 'letter')}${d > 0 ? ` over ${plural(d, 'day')}` : ''}</span>
          <span>${t.closed ? 'Closed by the SEC' : 'No closing letter on EDGAR'}</span>
        </div>
      </summary>
      <ol class="letters">${t.letters.map((L, i) => letterHtml(L, cik, t.letters[i - 1])).join('')}</ol>
    </details>`;
}

// Puts rows into the list, leaving any that haven't changed exactly as they are, so a review someone
// opened, closed or is reading stays that way while the rest load.
function fillList(rows, view) {
  const list = $('threads'), next = new Map();
  rows.forEach((row, i) => {
    let v = view.get(row.key);
    if (!v || v.html !== row.html) {
      const box = document.createElement('div'); box.innerHTML = row.html;
      const el = box.firstElementChild;
      if (el.tagName === 'DETAILS') el.open = v ? v.el.open : i < 1;
      v = {html: row.html, el};
    }
    next.set(row.key, v);
  });
  const keep = new Set([...next.values()].map(v => v.el));
  for (const el of [...list.children]) if (!keep.has(el)) el.remove();
  let i = 0; for (const el of keep) { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); i++; }
  view.clear(); next.forEach((v, k) => view.set(k, v));
}
const threadRow = (t, cik) => ({key: t.letters[0].acc, html: threadHtml(t, cik)});

// While letters are still coming in: show the reviews that look complete, and placeholders for the rest.
// A review waits if a letter that hasn't loaded yet is close enough in time to belong to it.
const NEAR_DAYS = 150;
function drawPartial(data, letters, view) {
  const pending = letters.filter(L => !L.ready);
  const { threads } = buildThreads(letters.filter(L => L.ready), data.index || {});
  const waits = t => pending.some(L => days(L.date, t.first) <= NEAR_DAYS && days(t.last, L.date) <= NEAR_DAYS);
  cur.threads = threads.filter(t => !waits(t)); cur.threads.forEach(t => t.topics = threadTopics(t));
  const rows = threads.map(t => waits(t) ? null : threadRow(t, data.cik));
  while (rows.length && !rows[rows.length - 1]) rows.pop();
  const more = pending.length ? Math.max(2, 3 - rows.length) : 0;
  for (let i = 0; i < more; i++) rows.push(null);
  fillList(rows.map((r, i) => r || {key: `sk${i}`, html: skThread(i < 1)}), view);
  readerNav();
}

function render(data, letters, failed, view) {
  const { threads, others } = buildThreads(letters, data.index || {});
  Object.assign(cur, { threads, others });
  threads.forEach(t => t.topics = threadTopics(t));
  const years = letters.map(L => L.date.slice(0, 4)).sort(), y0 = years[0], y1 = years[years.length - 1];
  const wait = usualReply(threads);
  const p = $('progress');
  p.classList.remove('on');
  p.innerHTML = `<p class="summary"><b>${plural(letters.length, 'letter')}</b> in <b>${plural(threads.length, 'review')}</b>, ${y0 === y1 ? y0 : `${y0} to ${y1}`}. ${wait === null ? '' : wait <= 0 ? 'The company usually writes back the same day.' : `The company usually writes back in <b>${plural(wait, 'day')}</b>.`}</p>`;
  status.textContent = `Done. ${plural(letters.length, 'letter')} in ${plural(threads.length, 'review')}`;
  if (failed.length) {
    p.insertAdjacentHTML('afterend', `<p class="warn">SEC didn’t answer for ${plural(failed.length, 'letter')}, so ${failed.length === 1 ? 'it has' : 'they have'} no preview and the grouping may be off. <button class="link" type="button" id="again">Try again</button></p>`);
    $('again').onclick = () => lookup(cur.q, false);
  }
  fillList(threads.map(t => threadRow(t, data.cik)), view);
  let html = '';
  if (!threads.length) html += `<div class="note" style="margin:24px 0"><h2>No SEC reviews found</h2><p>EDGAR only has letters from ${esc(pretty(data.name))} to the SEC, with no SEC comment letters to group them under. They are listed below.</p></div>`;
  if (others.length) {
    html += `<details class="thread" id="others"${threads.length ? '' : ' open'}>
      <summary>
        <h2 class="ttl">Company letters outside a review</h2>
        <span class="toggle">${icon('down')}</span>
        <div class="tmeta mono quiet"><span>${plural(others.length, 'letter')}</span><span>No matching SEC letter on EDGAR, such as requests to speed up a registration</span></div>
      </summary>
      <ol class="letters">${others.map(L => letterHtml(L, data.cik)).join('')}</ol>
    </details>`;
  }
  $('threads').insertAdjacentHTML('afterend', html);
  showTopics();
  readerNav();
}

/* ---------------- topics ---------------- */
function showTopics() {
  const count = new Map();
  for (const t of cur.threads) for (const x of t.topics) count.set(x, (count.get(x) || 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const box = $('topics');
  if (cur.threads.length < 2 || !top.length) { box.hidden = true; return; }
  box.innerHTML = '<span class="lab mono quiet">Letters about</span>' + top.map(([name, n]) => `<button type="button" aria-pressed="false" data-topic="${esc(name)}">${esc(name)}<span class="n">${n}</span></button>`).join('');
  box.onclick = e => {
    const b = e.target.closest('[data-topic]'); if (!b) return;
    cur.topic = cur.topic === b.dataset.topic ? '' : b.dataset.topic;
    box.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.topic === cur.topic));
    filterThreads();
  };
}
function filterThreads() {
  let n = 0;
  for (const t of cur.threads) {
    const v = cur.view.get(t.letters[0].acc), show = !cur.topic || t.topics.includes(cur.topic);
    if (v) v.el.hidden = !show; if (show) n++;
  }
  if ($('others')) $('others').hidden = !!cur.topic;
  dimChart();
  status.textContent = cur.topic ? `${plural(n, 'review')} about ${cur.topic}` : 'Showing every review';
}

/* ---------------- reading one letter ---------------- */
const reader = $('reader'), rBody = $('r-body');
let rAcc = '', rFind = '', rPushed = false, rRun = 0;
let rShow = false;   // opened from the landing page, so the reply also opens at its quoted line

result.addEventListener('click', e => {
  const c = e.target.closest('[data-company]');
  if (c && plainClick(e)) { e.preventDefault(); return lookup(c.dataset.company); }
  const b = e.target.closest('[data-read]');
  if (b) return showLetter(b.dataset.read);
  const x = e.target.closest('.excerpt:not(.missing)');
  if (x && !String(getSelection())) showLetter(x.closest('.letter').id.slice(2));
});
function showLetter(acc, find) {
  const p = new URLSearchParams(location.search); p.set('letter', acc);
  history[reader.open ? 'replaceState' : 'pushState']({}, '', '?' + p);
  if (!reader.open) rPushed = true;
  openReader(acc, find);
}
function closeReader() {
  if (!reader.open) return;
  const acc = rAcc; rAcc = ''; rPushed = rShow = false; rRun++;
  reader.close(); document.documentElement.style.overflow = '';
  if (cur && cur.data) document.title = `${pretty(cur.data.name)} · SEC comment letters`;
  // Leave the list where the letter is, so it's easy to pick up from there.
  const li = $('l-' + acc);
  if (li) { const d = li.closest('details'); if (!d.hidden) { d.open = true; li.scrollIntoView({block: 'center'}); li.querySelector('button, a')?.focus({preventScroll: true}); } }
}
function leaveReader() {
  if (rPushed) return history.back();
  const p = new URLSearchParams(location.search); p.delete('letter'); p.delete('find');
  history.replaceState({}, '', '?' + p); closeReader();
}
$('r-close').onclick = leaveReader;
reader.addEventListener('cancel', e => { e.preventDefault(); leaveReader(); });
$('r-prev').onclick = () => step(-1);
$('r-next').onclick = () => step(1);
reader.addEventListener('keydown', e => { if (e.altKey || e.ctrlKey || e.metaKey) return; if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); });
let copyTimer = 0;
$('r-copy').onclick = async () => {
  let ok = true; try { await navigator.clipboard.writeText(location.href); } catch (e) { ok = false; }
  $('r-sub').textContent = ok ? 'Link copied' : 'Copy the link from the address bar';
  clearTimeout(copyTimer); copyTimer = setTimeout(readerNav, 1600);
};

const threadList = () => { const t = threadOf(rAcc); return t ? t.letters : []; };
function step(by) { const list = threadList(), i = list.findIndex(L => L.acc === rAcc), L = list[i + by]; if (i >= 0 && L) showLetter(L.acc, rShow && (EXCHANGES.find(x => x.aacc === L.acc) || {}).afind); }
function readerNav() {
  if (!reader.open) return;
  const list = threadList(), i = list.findIndex(L => L.acc === rAcc), L = cur && cur.letters.find(x => x.acc === rAcc);
  $('r-prev').disabled = i <= 0; $('r-next').disabled = i < 0 || i === list.length - 1;
  if (!L) return;
  const co = pretty(cur.data.name), title = L.form === 'UPLOAD' ? `The SEC to ${co}` : `${co} to the SEC`;
  $('r-title').textContent = L.form === 'UPLOAD' ? 'From the SEC' : `From ${co}`;
  $('r-sub').innerHTML = `${fmtDate(L.date)}${i > 0 ? `<span class="wide">, ${after(days(list[i - 1].date, L.date))}</span>` : ''}${i >= 0 ? ` <span class="nth">${i + 1} of ${list.length}</span>` : ''}`;
  document.title = `${title}, ${fmtDate(L.date)}`;
  const foot = $('r-foot');
  if (foot) foot.innerHTML = `${i >= 0 && i < list.length - 1 ? `<button class="btn" type="button" data-step>${list[i + 1].form === 'UPLOAD' ? 'What the SEC said next' : 'What the company said'}${icon('next')}</button>` : '<span></span>'}<a class="btn second" href="${esc(secUrl(L, cur.data.cik))}" target="_blank" rel="noopener">Original on sec.gov</a>`;
}
rBody.addEventListener('click', e => { if (e.target.closest('[data-step]')) step(1); });

// The whole text of a letter: already here for short ones and PDFs, otherwise asked for once.
async function fullText(L, cik) {
  if (L.full) return L.full;
  const r = await api(`/api/sec/letter?cik=${cik}&a=${L.acc}`);
  if (r.kind === 'pdf') { L.file = r.file; const t = await pdfText(cik, L); if (!isText(t)) L.scanned = true; else L.full = fixChars(t); }
  else L.full = fixChars(r.text);
  L.cut = r.cut;
  return L.full || '';
}
function tableHtml(rows) {
  const n = Math.max(...rows.map(r => r.length));
  return `<div class="tbl"><table>${rows.map(r => `<tr><td>${esc(r[0])}</td>${'<td></td>'.repeat(n - r.length)}${r.slice(1).map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
}
const blockHtml = b => b.kind === 'table' ? tableHtml(b.rows) : b.kind === 'grid' ? gridHtml(b.rows) : b.kind === 'lines' ? `<p class="lines">${b.lines.map(esc).join('<br>')}</p>` : `<p class="${b.kind}">${esc(b.text)}</p>`;
// A table from the letter, with its columns where the letter had them.
function gridHtml(rows) {
  const cell = ([text, w, h]) => `<td${w > 1 ? ` colspan="${+w}"` : ''}${h > 1 ? ` rowspan="${+h}"` : ''}${text.length > 32 ? ' class="wrap"' : ''}>${esc(text)}</td>`;
  return `<div class="tbl grid"><table>${rows.map(r => `<tr>${r.map(cell).join('')}</tr>`).join('')}</table></div>`;
}
const skSheet = '<div class="sheet" aria-hidden="true">' + [38, 30, 44].map(w => `<span class="sk" style="height:12px;margin:8px 0;width:${w}%"></span>`).join('') + '<br>' + [96, 92, 98, 64].map(w => `<span class="sk" style="height:12px;margin:16px 0;width:${w}%"></span>`).join('') + '</div>';

async function openReader(acc, find = '') {
  if (rAcc === acc && reader.open && !find) return;
  const my = ++rRun;
  rAcc = acc; rFind = find || ''; if (rFind) rShow = true;
  if (!reader.open) { reader.showModal(); document.documentElement.style.overflow = 'hidden'; }
  $('r-title').textContent = 'Opening the letter'; $('r-sub').textContent = '';
  rBody.innerHTML = skSheet; rBody.scrollTop = 0; rBody.focus({preventScroll: true});
  // Opened from a link: the company may still be loading.
  while (my === rRun && !(cur && cur.letters.length)) {
    if (cur && !go.disabled) return closeReader();   // the company couldn't be loaded; its message is on the page behind
    await pause(60);
  }
  if (my !== rRun) return;
  const L = cur.letters.find(x => x.acc === acc), cik = cur.data.cik, url = L && esc(secUrl(L, cik));
  if (!L) { rBody.innerHTML = '<div class="sheet"><p class="p">This letter isn’t in the company’s list on EDGAR.</p></div>'; $('r-title').textContent = 'Letter not found'; return; }
  readerNav();
  let text = '';
  try { text = await fullText(L, cik); } catch (e) { text = null; }
  if (my !== rRun) return;
  const foot = '<div class="rfoot" id="r-foot"></div>';
  if (!text) {
    rBody.innerHTML = `<div class="sheet"><p class="p">${L.scanned ? 'This letter is a scanned image, so there’s no text to show here.' : text === null ? 'SEC didn’t answer when this page asked for the letter.' : 'There’s no text in this letter.'} You can open the original on sec.gov.</p></div>${foot}`;
    return readerNav();
  }
  const paint = asked => {
    const blocks = layoutLetter(text, L.form === 'CORRESP', asked);
    const hasAsked = blocks.some(b => b.kind === 'asked');
    rBody.innerHTML = (hasAsked ? '<div class="legend mono quiet">Red line: the SEC’s question, quoted back</div>' : '')
      + `<article class="sheet">${blocks.map(blockHtml).join('')}${L.cut ? `<p class="folio">This letter is very long. The rest is in the <a href="${url}" target="_blank" rel="noopener">original on sec.gov</a>.</p>` : ''}</article>${foot}`;
    readerNav();
  };
  paint('');
  if (rFind) underline(rFind);
  const startAt = rBody.scrollTop;
  if (L.form === 'UPLOAD') return addAnswers(L, text, cik, my);
  // For a reply, get the letter it answers, to mark which paragraphs are the SEC's words.
  if (L.form === 'CORRESP') {
    while (my === rRun && !threadOf(acc) && go.disabled) await pause(150);
    const list = threadList(), i = list.findIndex(x => x.acc === acc), q = list.slice(0, Math.max(i, 0)).reverse().find(x => x.form === 'UPLOAD' && !x.closing);
    if (my !== rRun || !q) return;
    let asked = ''; try { asked = await fullText(q, cik); } catch (e) {}
    if (my !== rRun || !asked) return;
    const y = rBody.scrollTop; paint(dropPageBits(asked.split('\n').map(l => l.trim())).join(' '));
    if (rFind) underline(rFind);
    if (!rFind || Math.abs(y - startAt) > 8) rBody.scrollTop = y;   // stay put if they've started reading
  }
}
// Under each question in an SEC letter, what the company said about it, folded until asked for.
async function addAnswers(L, text, cik, my) {
  while (my === rRun && go.disabled) await pause(150);   // the review isn't complete until every letter is in
  const list = threadList(), i = list.findIndex(x => x.acc === L.acc), next = [];
  for (const x of list.slice(i + 1)) { if (x.form !== 'CORRESP' || next.length > 3) break; next.push(x); }
  if (my !== rRun || i < 0 || !next.length) return;
  const replies = [];
  for (const x of next) { try { replies.push({L: x, text: await fullText(x, cik)}); } catch (e) {} if (my !== rRun) return; }
  const found = pairAnswers(layoutLetter(text, false, ''), replies.filter(r => r.text)), sheet = rBody.querySelector('.sheet'), els = [...sheet.children];
  if (!found.length) return;
  const co = short(cur.data.name);
  for (const a of found) els[a.at].insertAdjacentHTML('afterend', `<details class="ans"><summary><span>${esc(co)}’s answer</span><span class="mono quiet">${after(days(L.date, a.L.date))}</span>${icon('down')}</summary><div>${a.blocks.map(blockHtml).join('')}</div></details>`);
  sheet.insertAdjacentHTML('beforebegin', `<div class="legend ans-bar"><span class="mono quiet">${plural(found.length, 'answer')} matched to the questions</span><button type="button" class="link">Open all</button></div>`);
  const all = rBody.querySelector('.ans-bar button');
  all.onclick = () => { const open = all.textContent === 'Open all'; sheet.querySelectorAll('.ans').forEach(d => { d.open = open; }); all.textContent = open ? 'Close all' : 'Open all'; };
}
// Finds a phrase in the open letter, puts the red pen under every mention and brings the first into view.
function underline(phrase) {
  for (const loose of [false, true]) {
    const re = phraseRe(phrase, loose); if (!re) return;
    const walk = document.createTreeWalker(rBody.querySelector('.sheet'), NodeFilter.SHOW_TEXT), nodes = [];
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('.ans')) nodes.push(walk.currentNode);
    let first = null;
    for (const node of nodes) {
      const html = []; let at = 0;
      for (const m of node.data.matchAll(re)) { html.push(document.createTextNode(node.data.slice(at, m.index))); const x = document.createElement('span'); x.className = 'pen found'; x.textContent = m[0]; html.push(x); at = m.index + m[0].length; first ||= x; }
      if (html.length) { html.push(document.createTextNode(node.data.slice(at))); node.replaceWith(...html); }
    }
    // Start at the first mention in the letter itself rather than in the address.
    if (first) { (rBody.querySelector('.sheet > p:not(.lines) .found') || first).scrollIntoView({block: 'center'}); return; }
  }
}

/* ---------------- a phrase, across every company ---------------- */
function findHref(phrase, by) { return `/sec/?find=${encodeURIComponent(phrase)}${by === 'co' ? '&by=co' : ''}`; }
function findPhrase(phrase, by) {
  phrase = phrase.trim(); if (!phrase) return;
  history.pushState({}, '', findHref(phrase, by)); scrollTo(0, 0); route();
}
const FILES_MAX = 2000;      // past this, read only the closest matches
const PER_SHOW = 10;
const finds = new Map();     // searches already done in this visit, so Back returns to them as they were
let findOn = null;

async function showFind(phrase, by) {
  const my = ++run, key = by + phrase.toLowerCase();
  cur = null; setView('company'); setBusy(false); input.value = phrase;
  document.title = `“${phrase}” in SEC comment letters`;
  let f = finds.get(key);
  const back = !!f;
  if (tooShort(phrase)) return showNote('Type a little more', 'A search across every letter needs at least two letters or numbers.');
  if (!f) f = { phrase, by, letters: new Map(), total: 0, big: false, partial: false, done: false, year: '', shown: PER_SHOW, y: 0, text: new Map() };
  findOn = f;
  const tab = (id, label) => `<button type="button" data-by="${id}" aria-pressed="${by === id}">${label}</button>`;
  result.innerHTML = `<section class="company"><h1>“${esc(phrase)}”</h1><div class="topics by" role="group" aria-label="Who wrote it">${tab('sec', 'In the SEC’s letters')}${tab('co', 'In company replies')}</div></section>
    ${progressHtml()}<div id="years"></div><ol class="hits" id="hits">${skHit.repeat(3)}</ol><div class="more" id="more"></div>`;
  result.querySelector('.by').onclick = e => { const b = e.target.closest('[data-by]'); if (b && b.dataset.by !== by) findPhrase(phrase, b.dataset.by); };
  if (!f.done) {
    finds.set(key, f);
    showProgress('Searching every letter on EDGAR…', 0.05); status.textContent = `Searching every letter for ${phrase}`;
    const page = async from => { for (let t = 0; ; t++) { try { return await api(`/api/sec/search?q=${encodeURIComponent(phrase)}&by=${by}&from=${from}`); } catch (e) { if (t || my !== run) throw e; await pause(1200); } } };
    const add = r => { for (const L of r.letters) if (!f.letters.has(L.acc)) f.letters.set(L.acc, L); };
    try {
      const first = await page(0); if (my !== run) return void finds.delete(key);
      f.total = first.total; f.big = f.total > FILES_MAX; add(first);
      const froms = []; for (let i = 100; i < Math.min(f.total, f.big ? 200 : 1e9); i += 100) froms.push(i);
      let done = 1; const inPool = pool(3);
      const tick = () => { if (my !== run) return; showProgress(`Reading the list… ${plural(f.letters.size, 'letter')} so far`, done / (froms.length + 1)); if (!f.big) drawYears(f); };
      tick();
      await Promise.all(froms.map(n => inPool(async () => { if (my !== run) return; try { add(await page(n)); } catch (e) { f.partial = true; } done++; tick(); })));
    } catch (e) {
      finds.delete(key); if (my !== run) return;
      return showNote('SEC’s search isn’t answering right now', `${e.message} It often works a moment later.`, () => showFind(phrase, by));
    }
    if (my !== run) return void finds.delete(key);
    f.done = true; if (f.partial) finds.delete(key);
  }
  const all = f.list = [...f.letters.values()]; if (!f.big) all.sort((a, b) => b.date.localeCompare(a.date));
  const p = $('progress'); p.classList.remove('on');
  const other = by === 'sec' ? 'company replies' : 'the SEC’s letters';
  if (!all.length) {
    p.innerHTML = ''; status.textContent = 'No letters found'; $('hits').innerHTML = '';
    $('hits').insertAdjacentHTML('beforebegin', `<div class="note"><h2>No letters say that</h2><p>${by === 'sec' ? 'No SEC letter' : 'No company reply'} on EDGAR has those exact words together. Try fewer words, or look in ${other}.</p></div>`);
    return;
  }
  const cos = new Set(all.map(L => L.cik)).size, ys = all.map(L => L.date.slice(0, 4)).sort(), y0 = ys[0], y1 = ys[ys.length - 1];
  p.innerHTML = `<p class="summary">${f.big ? `At least <b>${Math.floor(f.total / 2).toLocaleString('en-US')} letters</b> say this. These are the closest matches; add a word to narrow it down.`
    : `<b>${plural(all.length, 'letter')}</b> ${by === 'sec' ? 'to' : 'from'} <b>${plural(cos, 'company', 'companies')}</b>, ${y0 === y1 ? y0 : `${y0} to ${y1}`}.${f.partial ? ' SEC’s search dropped part of the list, so there may be more.' : ''}`}</p>`;
  status.textContent = `Done. ${plural(all.length, 'letter')}`;
  if (!f.big) drawYears(f);
  drawHits(f);
  if (back) scrollTo(0, f.y);
}
const skHit = '<li class="hit" aria-hidden="true"><span class="sk" style="width:180px"></span><span class="sk"></span><span class="sk" style="width:70%"></span></li>';
const hitsOf = f => f.year ? f.list.filter(L => L.date.startsWith(f.year)) : f.list;

// How many letters each year. Press a year to see only its letters.
function drawYears(f) {
  const n = {}; for (const L of f.letters.values()) { const y = L.date.slice(0, 4); n[y] = (n[y] || 0) + 1; }
  const ys = Object.keys(n).map(Number); if (ys.length < 2) return void ($('years').innerHTML = '');
  const a = Math.min(...ys), b = Math.max(...ys), top = Math.max(...Object.values(n)), cols = b - a + 1;
  const box = $('years');
  if (box.dataset.span !== `${a}-${b}`) {
    box.dataset.span = `${a}-${b}`;
    box.innerHTML = `<div class="years ${f.by}${cols > 12 ? ' many' : ''}" role="group" aria-label="Letters by year">${Array.from({length: cols}, (_, i) => `<button type="button" data-y="${a + i}"><span class="n mono"></span><span class="col-b"><i></i></span><span class="y mono">${a + i}</span></button>`).join('')}</div>`;
    box.onclick = e => { const x = e.target.closest('[data-y]'); if (!x || x.disabled || !f.done) return; f.year = f.year === x.dataset.y ? '' : x.dataset.y; f.shown = PER_SHOW; drawYears(f); drawHits(f); };
  }
  box.firstElementChild.classList.toggle('dim', !!f.year);
  for (const x of box.querySelectorAll('[data-y]')) {
    const c = n[x.dataset.y] || 0;
    x.querySelector('.n').textContent = c || ''; x.querySelector('i').style.transform = `scaleY(${c ? Math.max(0.02, c / top) : 0})`;
    x.disabled = !c; x.setAttribute('aria-pressed', f.year === x.dataset.y); x.setAttribute('aria-label', `${x.dataset.y}, ${plural(c, 'letter')}`);
  }
}

const quotePool = pool(3);
function drawHits(f) {
  const list = hitsOf(f), rows = list.slice(0, f.shown);
  $('hits').innerHTML = rows.map(L => `<li class="hit"><a href="?q=${L.cik}&letter=${L.acc}&find=${encodeURIComponent(f.phrase)}" data-hit="${L.acc}"><span class="who"><b>${esc(pretty(L.name))}</b></span><span class="mono quiet">${fmtDate(L.date)}</span><span class="say" data-say="${L.acc}"></span></a></li>`).join('');
  $('hits').onclick = e => {
    const a = e.target.closest('[data-hit]'); if (!a || !plainClick(e)) return;
    e.preventDefault(); f.y = scrollY; history.pushState({}, '', a.getAttribute('href')); route(f.phrase); rPushed = true;
  };
  $('more').innerHTML = list.length > f.shown ? `<button class="btn second" type="button">Show more</button><span class="mono quiet">${f.shown} of ${list.length}</span>` : '';
  const b = $('more').querySelector('button'); if (b) b.onclick = () => { f.shown += PER_SHOW; drawHits(f); };
  for (const L of rows) {
    if (f.text.has(L.acc)) { say(f, L); continue; }
    say(f, L);
    quotePool(async () => {
      if (findOn !== f || cur || f.text.has(L.acc)) return;
      let got = ''; try { const x = {acc: L.acc}; got = around(await fullText(x, L.cik), f.phrase); } catch (e) { return void say(f, L, 'SEC didn’t answer, so there’s no preview. Open the letter to try again.'); }
      f.text.set(L.acc, got); say(f, L);
    });
  }
}
function say(f, L, problem) {
  const el = document.querySelector(`[data-say="${L.acc}"]`); if (!el) return;
  if (problem) { el.textContent = problem; el.classList.add('quiet'); return; }
  if (!f.text.has(L.acc)) { el.innerHTML = '<span class="sk"></span><span class="sk" style="width:64%"></span>'; return; }
  const t = f.text.get(L.acc);
  if (t) el.innerHTML = `${esc(t[0])}<span class="pen">${esc(t[1])}</span>${esc(t[2])}`; else { el.textContent = 'Open the letter to see where it comes up.'; el.classList.add('quiet'); }
}

showExchange(true); showTries(); route();
