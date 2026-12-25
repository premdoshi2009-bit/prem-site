'use strict';
/* ---------------- dates ---------------- */
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const parts = iso => iso.split('-').map(Number);
const fmtDate = iso => { if (!iso) return ''; const [y,m,d] = parts(iso); return `${MON[m-1]} ${d}, ${y}`; };
const fmtRange = (a, b) => {
  if (a === b) return fmtDate(a);
  const [ya,ma,da] = parts(a), [yb] = parts(b);
  return ya === yb ? `${MON[ma-1]} ${da} – ${fmtDate(b)}` : `${fmtDate(a)} – ${fmtDate(b)}`;
};
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const MONTH_RE = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/gi;
const monthIndex = m => 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m.slice(0,3).toLowerCase()) / 3;
function isoDates(s) {
  const out = new Set();
  for (const m of s.matchAll(MONTH_RE)) out.add(`${m[3]}-${String(monthIndex(m[1]) + 1).padStart(2,'0')}-${m[2].padStart(2,'0')}`);
  return out;
}
const shortMonths = s => s.replace(MONTH_RE, (all, mo, d, y) => `${MON[monthIndex(mo)]} ${d}, ${y}`);

/* ---------------- reading a letter ---------------- */
const CLOSE_RE = /\b(completed|concluded) (its|our|the) review\b|\bno further comments\b|\bdo(es)? not have any (further|additional) comments\b|\bhave no (further|additional) comments\b|\bhave not reviewed and will not review\b/i;
const SALUTE_RE = /\b(Dear\s[^:;,]{2,90}[:;,]|Ladies and Gentlemen\s*[:,;]|Gentlemen\s*:|To Whom It May Concern\s*:)\s*/i;
const SIGNOFF_RE = /^(Sincerely|Very truly yours|Respectfully( submitted)?|Best regards|Kind regards|Regards|Yours truly|Truly yours|Yours sincerely|Cordially)\b/i;

function normForm(f) {
  f = f.toUpperCase().replace(/\/A$/, '').replace(/\s+/g, '');
  if (/14A$/.test(f)) return '14A';
  if (/^10-?K/.test(f)) return '10-K';
  if (/^10-?Q/.test(f)) return '10-Q';
  return f;
}

function readRe(flat) {
  const m = /(?:^|[^A-Za-z])R[Ee]\s*:\s*/.exec(flat.slice(0, 4000));
  if (!m) return '';
  const rest = flat.slice(m.index + m[0].length);
  const end = rest.search(/\b(Dear\s|Ladies and Gentlemen|Gentlemen:|To Whom It May Concern|On behalf of|We have (completed|reviewed|limited|read)\b)/);
  return rest.slice(0, end > 0 ? Math.min(end, 700) : 360).trim();
}

function keyFromRe(re) {
  const forms = new Set(), fileNos = new Set();
  for (const m of re.matchAll(/\bForms?\s+([0-9]{1,2}-[A-Z]{1,3}|[A-Z]{1,2}-[0-9]{1,2}|20-F|40-F|DEF ?14A|PRE ?14A|DEFM ?14A|PREM ?14A|1-A|N-[0-9A-Z]+)(\/A)?\b/gi)) forms.add(normForm(m[1]));
  if (/\bSchedule 14A\b|\bproxy statement\b/i.test(re)) forms.add('14A');
  for (const m of re.matchAll(/\bSchedule\s+(TO|13E-3|14D-9|14C)\b/gi)) forms.add('SC ' + m[1].toUpperCase());
  for (const m of re.matchAll(/\b(\d{3}-\d{5,6}(?:-\d{2})?)\b/g)) fileNos.add(m[1]);
  return { forms, dates: isoDates(re), fileNos };
}

const LOWER = new Set(['for','the','fiscal','year','years','ended','ending','quarter','quarterly','period','periods','filed','furnished','submitted','on','and','to','of','dated','registration','statement','statements','preliminary','definitive','proxy','annual','report','current','amended','amendment','response','information','no.']);
function reLabel(re) {
  let s = re;
  const i = s.search(/\b(Amendment|Amended|Forms?\b|Registration|Schedule|Preliminary|Definitive|Annual Report|Quarterly Report|Current Report|Proxy|Offering|Post-Effective|Draft|Information Statement|Tender)/i);
  if (i > 0) s = s.slice(i);
  s = s.replace(/\bFile\s+Nos?\b.*$/i, '').replace(/\b(Responses?|Letters?|Correspondence|Supplemental responses?)\s+(dated|submitted)\b.*$/i, '')
       .replace(/\bCIK\b.*$/i, '')
       .replace(/(?<!\b(?:to|on|of|and|in|under|or|with))[,;]?\s+(?=Forms?\s+(?:[0-9]{1,2}-[A-Z]{1,3}|[A-Z]{1,2}-[0-9]{1,2}|20-F|40-F)\b)/gi, ', ')
       .replace(/\s+/g, ' ').replace(/[\s,;:.–-]+$/, '').trim();
  if (!s || s.length < 6) return '';
  if (s.length > 170) s = s.slice(0, 170).replace(/\s+\S*$/, '') + '…';
  s = shortMonths(s).split(' ').map((w, k) => (k > 0 && LOWER.has(w.toLowerCase())) ? w.toLowerCase() : w).join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function signature(text) {
  const lines = text.split('\n').map(l => l.trim());
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (SIGNOFF_RE.test(lines[i])) { at = i; break; }
  if (at < 0) return [];
  const rest = lines[at].replace(SIGNOFF_RE, '').replace(/^[,.\s]+/, '');
  return [rest, ...lines.slice(at + 1, at + 14)].map(l => l.replace(/^\/s\/\s*/i, '').replace(/^By:\s*/i, '').trim())
    .filter(l => l && !/^(\/s\/|_+)$/.test(l));
}
const NOT_NAME = /\b(Inc|LLP|LLC|Corp|Corporation|Company|Division|Office|Securities|Commission|Page|Bank|Capital|Partners|Officer|President|Chief|Director|Counsel|Secretary|Treasurer|Partner|Vice|Executive|Financial|General|Senior|Group|Holdings|Esq)\b/i;
const looksLikeName = (s, company = '') => /^[A-Z][A-Za-z.'’-]*(\s+[A-Z][A-Za-z.'’-]*){1,4}$/.test(s) && s.length <= 40 && !NOT_NAME.test(s) && !/FirstName|LastName|Comapany/.test(s) && s !== s.toUpperCase()
  && !String(company).toLowerCase().includes(s.split(/\s+/)[0].toLowerCase());

// "Dear Ms. A, Ms. B and Mr. C:" ends at the colon; only fall back to a comma when no colon follows closely.
function salutation(text) {
  let sal = SALUTE_RE.exec(text);
  if (sal && /^Dear/i.test(sal[0]) && sal[0].trim().endsWith(',')) {
    const colon = /^Dear\s[^:;]{2,110}[:;]\s*/i.exec(text.slice(sal.index));
    if (colon) sal = { index: sal.index, 0: colon[0] };
  }
  return sal;
}

/* Letter previews skip the standard opening. An SEC letter starts at its first numbered comment;
   a company reply, which usually repeats each comment, starts at its first answer.
   Returns '' when the letter has no numbered comments, so the preview stays as it was. */
const PARA = '\u2029';
const NUM1 = /^(?:Comment\s+(?:No\.?\s*)?)?1\s*[.):](?!\d)\s*(?=\S)/i;
const NUM1_ALONE = /^(?:(?:Comment\s+(?:No\.?\s*)?)?1\s*[.):]|Comment\s+(?:No\.?\s*)?1)$/i;
const NUM2 = /^(?:(?:Comment\s+(?:No\.?\s*)?)?2\s*[.):](?!\d)(\s*\S|$)|Comment\s+(?:No\.?\s*)?2$)/i;
const NUM1_INLINE = /(?:^|[\s:;])1\.\s*(?=[A-Z“"])/g;
const LEADIN = /\b(item|items|note|notes|section|part|rule|no|nos|page|pages|exhibit|schedule|article|step|amendment|annex|appendix|chapter|level|tier|phase)\.?\s*$/i;
const RESP_LABEL = /^(?:[A-Z][\w.&’'-]*\s+)?(?:Company\s+)?Response(?:\s+to\s+(?:the\s+)?(?:Staff[’']?s?\s+)?Comment(?:\s+No\.?)?\s*1)?\s*(?:[:.–—-]\s*|$)/i;
// How SEC staff comments open, for spotting a comment a reply quotes without a number.
const QUOTED_COMMENT = /^(We (also |further )?(note|refer)\b|Please (?!note\b|do not\b|don’t\b|feel\b|contact\b|call\b|direct\b|let\b|advise the undersigned\b)|Tell us\b|Refer to\b|You (disclose|state|indicate|present|recognize|recorded|report)\b|It (appears|is unclear|remains unclear|continues to be unclear)\b|Provide\b|Explain\b|Revise\b|In future filings\b|Describe\b|Clarify\b|Quantify\b)/i;
function commentStart(paras) {
  for (let i = 0; i < paras.length; i++) {
    // The number can sit on its own line ("1." then the comment as the next paragraph).
    if (NUM1_ALONE.test(paras[i]) && i + 1 < paras.length) return [i + 1, 0];
    const m = NUM1.exec(paras[i]); if (m) return [i, m[0].length];
  }
  // Comments numbered inside a paragraph ("Results of Operations, page 41 1. Where you…"), common in older and PDF letters.
  for (let i = 0; i < paras.length; i++) {
    NUM1_INLINE.lastIndex = 0;
    for (let m; (m = NUM1_INLINE.exec(paras[i]));) {
      if (!LEADIN.test(paras[i].slice(0, m.index + 1))) return [i, m.index + m[0].length];
    }
  }
  return null;
}
function commentPreview(head, sal, form, companyName) {
  const ptext = head.replace(/\r/g, '').replace(/\n[ \t]*\n\s*/g, PARA).replace(/[^\S\u2029]+/g, ' ');
  const s = salutation(ptext);
  const paras = (s ? ptext.slice(s.index + s[0].length) : ptext).split(PARA).map(p => p.trim()).filter(Boolean);
  let at = commentStart(paras), stop;
  const unnumbered = !at;
  if (!at) {
    // A reply to a single unnumbered comment still quotes it ("We note…", "Please tell us…") before answering.
    // Acceleration and similar requests can say "Please provide…" without quoting a comment.
    if (form === 'UPLOAD' || /Rule 461|accelerat/i.test(paras.slice(0, 3).join(' '))) return '';
    const q = paras.findIndex(p => QUOTED_COMMENT.test(p));
    if (q < 0) return '';
    at = [q, 0]; stop = paras.length;
  }
  const [ci, off] = at;
  const from = (i, o = 0) => {
    // An answer can open with a request for confidential treatment; start after it.
    if (!o && i + 1 < paras.length && /^Pursuant to (?:17 C\.?F\.?R\.?|Rule 83)\b/i.test(paras[i])) i++;
    return [paras[i].slice(o), ...paras.slice(i + 1)].join(' ');
  };
  if (form === 'UPLOAD') return from(ci, off);
  // Company reply: find where it stops quoting comment 1 and starts answering.
  if (stop === undefined) stop = paras.findIndex((p, k) => k > ci && NUM2.test(p));
  if (stop < 0) stop = paras.length;
  const inline = /\b(?:Company\s+)?Response\s*:\s*/i.exec(paras[ci].slice(off));
  if (inline) return from(ci, off + inline.index + inline[0].length);
  for (let k = ci + 1; k < stop; k++) {
    const m = RESP_LABEL.exec(paras[k]);
    if (m && (m[0].length === paras[k].length || /[:.–—-]\s*$/.test(m[0]))) return m[0].length === paras[k].length ? from(k + 1) : from(k, m[0].length);
  }
  const name = (String(companyName).match(/^[A-Za-z][A-Za-z&.-]{2,}/) || [''])[0].replace(/\.$/, '');
  const nameAlt = name && name.toLowerCase() !== 'the' ? '|' + name.replace(/[.*+?^$|()[\]\\{}]/g, m => '\\' + m) + '\\b(?!\\s*[-‐–]\\s*\\d)' : '';
  // An answer can open with a short heading of its own ("Overview. As noted in our letter…").
  const opener = new RegExp('^(?:[A-Z][a-z]+(?: [a-z]+){0,2}\\.\\s+)?(The (Company|Registrant|Partnership|Bank|Trust|Fund|Issuer|Firm|Corporation)\\b|We (?!(also |further |again )?note\\b)(?!may\\b)|Our\\b|In response\\b|As (requested|discussed|noted|previously|indicated|described)\\b|In accordance\\b|Management\\b' + nameAlt + ')', 'i');
  for (let k = ci + 1; k < stop; k++) if (paras[k].length >= 20 && opener.test(paras[k])) return from(k);
  return unnumbered ? '' : from(ci, off);
}

// Many company letters use old Windows codes for curly quotes, dashes and bullets, which browsers draw as
// empty boxes. Swap them for the real characters; the few codes with no character are dropped.
// Word's symbol fonts do the same to list bullets (U+F0B7 and friends); any other symbol-font mark is left out.
const WIN = new TextDecoder('windows-1252');
const NAMED = {eacute:'é', Eacute:'É', egrave:'è', agrave:'à', aacute:'á', Aacute:'Á', iacute:'í', oacute:'ó', Oacute:'Ó', uacute:'ú', ntilde:'ñ', Ntilde:'Ñ',
  ouml:'ö', Ouml:'Ö', uuml:'ü', Uuml:'Ü', auml:'ä', Auml:'Ä', atilde:'ã', Atilde:'Ã', ccedil:'ç', Ccedil:'Ç', oslash:'ø', Oslash:'Ø', aring:'å', Aring:'Å', szlig:'ß',
  pound:'£', euro:'€', yen:'¥', cent:'¢', deg:'°', frac12:'½', frac14:'¼', dagger:'†', Dagger:'‡', para:'¶', minus:'−', times:'×', ensp:' ', emsp:' ', thinsp:' ', shy:''};
const fixChars = s => String(s || '').replace(/[\u0080-\u009f]/g, c => WIN.decode(Uint8Array.of(c.charCodeAt(0))).replace(/[\u0080-\u009f]/, ''))
  .replace(/[\uf0b7\uf0a7\uf0d8\uf076]/g, '•').replace(/[\ue000-\uf8ff]/g, ' ')
  .replace(/&([a-z]{2,8});/gi, (all, n) => NAMED[n] ?? all);

// Signature blocks often lose the end of an office's name ("Office of Trade &").
const OFFICES = ['Crypto Assets', 'Electronics and Machinery', 'Energy & Transportation', 'Financial Services', 'Global Security Risk', 'Industrial Applications and Services', 'Information Technologies and Services',
  'International Corporate Finance', 'Life Sciences', 'Mergers & Acquisitions', 'Natural Resources', 'Real Estate & Construction', 'Real Estate and Commodities', 'Structured Finance', 'Telecommunications', 'Trade & Services', 'Transportation and Leisure'];
function wholeOffice(name) {
  const bare = s => s.toLowerCase().replace(/^office of\s*/, '').replace(/&/g, 'and').replace(/[,\s]+(and)?\s*$/, '');
  const at = bare(name), hits = at.length < 4 ? [] : OFFICES.filter(o => bare(o).startsWith(at));
  return hits.length === 1 && /^Office of/i.test(name) ? `Office of ${hits[0]}` : name.replace(/\s*(&|,|\band)\s*$/, '');
}

function analyze(L, info, companyName) {
  info = {...info, head: fixChars(info.head), tail: fixChars(info.tail)};
  L.kind = info.kind;
  L.head = info.head; L.tail = info.tail;
  L.ref = info.ref || '';
  const head = info.head || '';
  const flat = head.replace(/\s+/g, ' ').trim();
  L.re = readRe(flat);
  const key = keyFromRe(L.re);
  L.forms = key.forms; L.dates = key.dates; L.fileNos = key.fileNos;
  const sal = salutation(flat);
  const reAt = L.re ? flat.indexOf(L.re) : -1, opens = flat.search(/\b(We have (completed|reviewed|limited|read|no further|no additional)|We are writing|On behalf of|This letter|Pursuant to)\b/);
  let body = sal ? flat.slice(sal.index + sal[0].length) : reAt >= 0 ? flat.slice(reAt + L.re.length) : flat.slice(Math.max(0, opens));
  body = body.replace(/^[\s:;,.-]+/, '');
  const pv = (commentPreview(head, sal, L.form, companyName) || body).replace(/^[\s:;,.-]+/, '');
  L.excerpt = pv.length > 420 ? pv.slice(0, 420).replace(/\s+\S*$/, '') + '…' : pv;
  if (!/[A-Za-z]{3}/.test(L.excerpt)) L.excerpt = '';
  L.closing = L.form === 'UPLOAD' && CLOSE_RE.test(body.slice(0, 900));
  const sig = signature(info.tail || head);
  if (L.form === 'UPLOAD') {
    const oi = sig.findIndex(l => /^(Office of|AD Office)\b/i.test(l));
    let office = oi < 0 ? '' : sig[oi];
    // Office names can wrap onto the next lines; skip page headers ("March 1, 2019 Page 2") in between.
    for (let k = oi + 1; office && k < oi + 6 && /(\b(of|and)|&|,)$/i.test(office) && sig[k]; k++) {
      if (/\bPage \d+\b|FirstName|LastName/i.test(sig[k]) || isoDates(sig[k]).size || sig[k].toLowerCase() === String(companyName).toLowerCase()) continue;
      office += ' ' + sig[k];
    }
    if (!office) office = (/\b(Office of [A-Z][A-Za-z,& -]{3,60}?)(?=\s{2,}|\s+cc:|\s*$)/.exec((info.tail || head).replace(/\n/g, '  ')) || [])[1];
    const person = sig.find(s => looksLikeName(s));
    L.who = 'SEC staff'; L.whoDetail = office ? wholeOffice(office.trim()) : (person || 'Division of Corporation Finance');
  } else {
    const person = sig.find(s => looksLikeName(s, companyName));
    L.who = companyName; L.whoDetail = person || '';
  }
}

/* ---------------- grouping letters into reviews ---------------- */
function indexLabel(acc, index) {
  const e = index[acc]; if (!e) return '';
  const [form, filed, period] = e;
  if (/^(10-K|10-KT|10-K405|20-F|40-F|11-K|N-CSR)(\/A)?$/.test(form) && period) return `Form ${form} for fiscal year ended ${fmtDate(period)}`;
  if (/^10-Q(\/A)?$/.test(form) && period) return `Form ${form} for quarter ended ${fmtDate(period)}`;
  return `Form ${form} filed ${fmtDate(filed)}`;
}

function buildThreads(letters, index) {
  for (const L of letters) {
    // The SEC header names the filing under review; fold its form and dates into the letter's key.
    const e = L.ref && index[L.ref];
    if (e) { L.forms.add(normForm(e[0])); if (e[1]) L.dates.add(e[1]); if (e[2]) L.dates.add(e[2]); }
    L.hasKey = !!(L.ref || L.forms.size);
  }
  const asc = letters.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const threads = [], others = [];
  const add = (t, L) => {
    t.letters.push(L); t.last = L.date;
    if (L.ref) t.refs.add(L.ref);
    L.forms.forEach(x => t.forms.add(x)); L.dates.forEach(x => t.dates.add(x)); L.fileNos.forEach(x => t.fileNos.add(x));
    if (L.closing) t.closed = true;
  };
  const start = L => { const t = {letters: [], refs: new Set(), forms: new Set(), dates: new Set(), fileNos: new Set(), closed: false, first: L.date, last: L.date}; threads.push(t); add(t, L); };
  const overlap = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };
  const score = (t, L) => {
    if (L.ref && t.refs.has(L.ref)) return 100;
    // A 333- number identifies one registration statement: different numbers mean different reviews.
    const lReg = [...L.fileNos].filter(f => f.startsWith('333-')), tReg = [...t.fileNos].filter(f => f.startsWith('333-'));
    if (lReg.length && tReg.length && !lReg.some(f => t.fileNos.has(f))) return 0;
    let s = 0;
    const formsMatch = overlap(L.forms, t.forms), datesMatch = overlap(L.dates, t.dates);
    if (formsMatch && datesMatch) s += 50;
    else if (formsMatch && (!L.dates.size || !t.dates.size)) s += 20;
    else if (datesMatch) s += 15;
    for (const f of L.fileNos) if (t.fileNos.has(f)) s += f.startsWith('333-') ? 40 : 5;
    return s;
  };
  const compatible = (t, L) => {
    if (L.forms.size && t.forms.size && !overlap(L.forms, t.forms)) return false;
    const reg = [...L.fileNos].filter(f => f.startsWith('333-'));
    if (reg.length && t.fileNos.size && !reg.some(f => t.fileNos.has(f))) return false;
    return true;
  };
  for (const L of asc) {
    const open = threads.filter(t => !t.closed && days(t.last, L.date) <= 400);
    let best = null, bestScore = 0;
    for (const t of open) { const s = score(t, L); if (s > bestScore || (s === bestScore && s > 0 && t.last > best.last)) { best = t; bestScore = s; } }
    const recent = open.filter(t => compatible(t, L)).sort((a, b) => b.last.localeCompare(a.last))[0];
    if (best && bestScore >= 20) add(best, L);
    else if (L.form === 'UPLOAD') {
      if (!L.hasKey && recent && days(recent.last, L.date) <= 150) add(recent, L);
      else start(L);
    } else if (recent && days(recent.last, L.date) <= 120) add(recent, L);
    else {
      // e.g. a request to speed up a registration statement the SEC has just cleared
      const reg = [...L.fileNos].filter(f => f.startsWith('333-'));
      const done = threads.filter(t => t.closed && days(t.last, L.date) <= 90 && reg.some(f => t.fileNos.has(f)))
        .sort((a, b) => b.last.localeCompare(a.last))[0];
      if (done) add(done, L); else others.push(L);
    }
  }
  for (const t of threads) {
    const firstSec = t.letters.find(L => L.form === 'UPLOAD');
    let label = '';
    for (const L of [firstSec, ...t.letters]) { if (L && L.ref && (label = indexLabel(L.ref, index))) break; }
    if (!label) for (const L of [firstSec, ...t.letters]) { if (L && L.re && (label = reLabel(L.re))) break; }
    t.label = label;
  }
  threads.sort((a, b) => b.first.localeCompare(a.first) || b.last.localeCompare(a.last));
  others.sort((a, b) => b.date.localeCompare(a.date));
  return { threads, others };
}

/* ---------------- what a review is about ---------------- */
const TOPICS = [
  ['Revenue recognition', /revenue recogni|recogni[sz]\w* (of )?(the )?revenue|ASC (Topic )?606|SAB (No\. )?10[14]\b/i],
  ['Non-GAAP numbers', /non-GAAP|Regulation G\b|Item 10\(e\)/i],
  ['Segments', /(operating|reportable|reporting) segments?|ASC (Topic )?280|SFAS (No\. )?131/i],
  ['Executive pay', /executive compensation|Compensation Discussion and Analysis|named executive officers?/i],
  ['Taxes', /effective (income )?tax rate|unrecognized tax|deferred tax|undistributed (foreign )?earnings/i],
  ['Goodwill and impairment', /\bgoodwill\b|\bimpairments?\b/i],
  ['Lawsuits and losses', /loss contingenc|reasonably possible|ASC (Topic )?450|SFAS (No\. )?5\b/i],
  ['Inventory', /\binventor(y|ies)\b/i],
  ['Stock pay', /(stock|share)-based compensation|(stock|share) option/i],
  ['Mergers and votes', /\bmerger\b|tender offer|proxy statement|business combination/i],
  ['Sanctioned countries', /\b(Cuba|Syria|Sudan)\b|state sponsors? of terrorism/i],
  ['Climate', /climate/i],
  ['Cybersecurity', /cyber/i],
  ['China', /China-based|\bPRC\b|Chinese (government|operating)/i],
  ['Crypto', /\bcrypto|\bbitcoin\b/i],
];
function threadTopics(t) {
  const asked = t.letters.filter(L => L.form === 'UPLOAD');
  const text = (asked.length ? asked : t.letters).map(L => L.full || `${L.head || ''}\n${L.tail || ''}`).join('\n').replace(/\s+/g, ' ');
  return TOPICS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

// Days from each SEC letter to the company's next letter in the same review; the middle one.
function usualReply(threads) {
  const waits = [];
  for (const t of threads) t.letters.forEach((L, i) => {
    const next = t.letters[i + 1];
    if (L.form === 'UPLOAD' && next && next.form === 'CORRESP') waits.push(days(L.date, next.date));
  });
  waits.sort((a, b) => a - b);
  return waits.length < 2 ? null : waits[Math.floor((waits.length - 1) / 2)];
}

/* ---------------- laying out a whole letter ---------------- */
// SEC's text copies repeat the page header in pieces ("FirstName LastNameElon Musk", "Comapany NameTesla, Inc."). Drop those lines.
const GARBLE = /FirstName|LastName|Comapany|\bName(?=[A-Z][a-z])|^\s*NameP?\b/;
const DATE_BIT = /^((January|February|March|April|May|June|July|August|September|October|November|December)\s*)?\d{0,2},?\s*(\d{4})?(\s*(Page|\d{1,2},?|\d{4}|(January|February|March|April|May|June|July|August|September|October|November|December)))*\s*\d*$/;
function dropPageBits(lines) {
  const bad = lines.map(l => GARBLE.test(l));
  if (!bad.includes(true)) return lines;
  const near = i => { for (let k = Math.max(0, i - 3); k <= i + 3 && k < bad.length; k++) if (bad[k]) return true; return false; };
  const names = new Set(lines.filter((l, i) => bad[i]).join(' ').match(/(?:LastName|Name)([A-Z][^\n]*?)(?=\s*(?:Comapany|FirstName|$))/g)?.map(x => x.replace(/^(LastName|Name)/, '').trim()) || []);
  return lines.filter((l, i) => !bad[i] && !(near(i) && l && (DATE_BIT.test(l) || /^Page \d+/.test(l) || names.has(l))));
}

// Letterheads and page footers that a page break left in the middle of the text: lines from the address block
// that come back later, and address or law-firm lines that repeat.
const FURNITURE = /\b\d{5}(-\d{4})?\b|\b(LLP|L\.L\.P|Street|Road|Avenue|Suite|FOIA|Confidential Treatment)\b|www\.|^[TFOP]:? ?[+(\d]/i;
const GREETING = /^(Dear\s|Ladies and Gentlemen|Gentlemen:|To Whom)/i;
function dropFurniture(lines) {
  const greet = lines.findIndex(l => GREETING.test(l)); if (greet < 0) return lines;
  const end = lines.findIndex((l, i) => i > greet && l.length < 60 && SIGNOFF_RE.test(l));
  const top = new Set(lines.slice(0, greet).filter(l => l.length > 3 && l.length < 90 && !/^(Re:|Form|Filed|File No)/i.test(l))), times = new Map();
  for (const l of lines) times.set(l, (times.get(l) || 0) + 1);
  return lines.filter((l, i) => !l || i <= greet || (end > 0 && i >= end) || l[0] === '\u241E' || !(top.has(l) || (l.length < 110 && times.get(l) > 1 && FURNITURE.test(l))));
}

const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const TITLEISH = s => { const w = s.split(/\s+/).filter(x => /^[A-Za-z]{4,}/.test(x)); return w.length > 0 && w.filter(x => /^[A-Z]/.test(x)).length / w.length > 0.7; };
const STARTS = /^(\(?\d{1,2}[.)]\s|Comment\s+(No\.?\s*)?\d|Response\b.{0,40}[:.]|(The )?Company Response|Re:|Dear\s|Sincerely|Very truly|cc:|You may contact|[•●▪-]\s)/i;

// A line of a number table: a label, then at least two figures. Returns [label, figure, figure…], or null.
const FIGURES = /(?:(?:^|\s+)\$?\s*(?:\(?-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*\)?|[—–-])\s*%?(?=\s|$)){2,}$/;
function tableRow(l) {
  const m = l.length < 220 && l.match(FIGURES); if (!m) return null;
  const label = l.slice(0, m.index).replace(/\s*\$$/, '').trim();
  if (label.length > 110 || /[.;:]$/.test(label) && label.length > 60) return null;
  return [label, ...m[0].replace(/\$\s+/g, '$').replace(/\s+(?=[%)])/g, '').trim().split(/\s+/)];
}

// Matches a phrase whatever the spacing and punctuation between its words. loose also accepts longer forms ("tweet" in "tweeted").
function phraseRe(phrase, loose) {
  const words = phrase.match(/[\p{L}\d]+/gu) || [];
  return words.length ? new RegExp(`(?<![\\p{L}\\d])${words.map(w => w + (loose ? '[\\p{L}\\d]*' : '')).join('[^\\p{L}\\d]+')}(?![\\p{L}\\d])`, 'giu') : null;
}
// The part of a letter around a phrase, as [before, phrase, after], or null when it isn't there.
function around(text, phrase) {
  const flat = dropPageBits(text.replace(/\u241E.*/g, '').split('\n').map(l => l.trim())).join(' ').replace(/\s+/g, ' ');
  // The address block often holds the company's name, so look past the greeting first, and at the questions before anything else.
  const dear = Math.max(0, flat.search(/\b(Dear |Ladies and Gentlemen)/)), ask = flat.slice(dear).search(/\s1[.)]\s/);
  let m = null;
  for (const loose of [false, true]) for (const from of [ask < 0 ? dear : dear + ask, dear, 0]) {
    const re = phraseRe(phrase, loose); if (m || !re) break;
    re.lastIndex = from; m = re.exec(flat);
  }
  if (!m) return null;
  let a = Math.max(0, m.index - 130), b = Math.min(flat.length, m.index + m[0].length + 170);
  const start = flat.slice(a, m.index).search(/[.?!]\s+(?=[A-Z“"])/);   // begin at a sentence when one starts nearby
  if (start >= 0) a += start + 2; else if (a) a = flat.indexOf(' ', a) + 1;
  if (b < flat.length) b = Math.max(flat.lastIndexOf(' ', b), m.index + m[0].length);
  return [(a && start < 0 ? '… ' : '') + flat.slice(a, m.index).trimStart(), m[0], flat.slice(m.index + m[0].length, b) + (b < flat.length ? ' …' : '')];
}

// Turns a letter's text into paragraphs. Lines SEC wrapped are joined back together; addresses and sign-offs keep their lines.
// asked: the SEC letter being answered, to tell its quoted questions from the company's answers.
function layoutLetter(text, isCompany, asked) {
  const lines = dropFurniture(dropPageBits(text.replace(/\r/g, '').split('\n').map(l => l.replace(/\s+/g, ' ').trim())));
  const blocks = []; let cur = [];
  const flush = () => { if (cur.length) blocks.push(cur); cur = []; };
  let phase = 'top';   // top (address) -> body -> end (sign-off)
  // Some letters have no "Dear": those start at the first line that reads like a sentence.
  const greeted = lines.some(l => GREETING.test(l));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // A table the server kept whole.
    if (l[0] === '\u241E') {
      flush();
      try { blocks.push(Object.assign([], {phase, grid: JSON.parse(l.slice(1))})); } catch (e) {}   // cut off mid-table in a very long letter
      continue;
    }
    // Two or more table lines in a row, blank lines aside, become a table.
    if (phase === 'body' && tableRow(l)) {
      const rows = []; let j = i;
      for (; j < lines.length; j++) { if (!lines[j]) continue; const r = tableRow(lines[j]); if (!r) break; rows.push(r); }
      if (rows.length > 1) { flush(); blocks.push(Object.assign([], {phase, rows})); i = j - 1; continue; }
    }
    if (/^United States securities and exchange commission logo$/i.test(l) || (phase === 'top' && /^\d{1,2}$/.test(l))) continue;
    if (!l) { flush(); continue; }
    if (GREETING.test(l) || (!greeted && phase === 'top' && (l.length > 110 || /^(We (have|are|hereby)|On behalf of|This letter|Set forth below|In response to|Reference is made|Pursuant to)\b/.test(l)))) { flush(); phase = 'body'; }
    else if (phase === 'body' && SIGNOFF_RE.test(l) && l.length < 60) { flush(); phase = 'end'; }
    else if (phase === 'body' && cur.length) {
      const prev = cur[cur.length - 1];
      if (STARTS.test(l) || (prev.length < 90 && !/[,;]$/.test(prev) && /^[A-Z]/.test(l) && cur.every(x => TITLEISH(x) && !STARTS.test(x)))) flush();
    }
    cur.push(l); cur.phase = phase;
  }
  flush();
  const askedNorm = asked ? norm(asked) : '';
  const out = [];
  for (const b of blocks) {
    if (b.grid) { out.push({kind: 'grid', rows: b.grid}); continue; }
    if (b.rows) { out.push({kind: 'table', rows: b.rows}); continue; }
    const prevOut = out[out.length - 1];
    if (b.phase !== 'body') {
      // One-line paragraphs in an address or sign-off belong together.
      if (prevOut && prevOut.kind === 'lines' && b.length === 1 && prevOut.lines.length < 9 && !/^(Re:|Attention|cc:|VIA|BY EDGAR)/i.test(b[0]) && !isoDates(prevOut.lines[0]).size && !isoDates(b[0]).size) prevOut.lines.push(b[0]);
      else out.push({kind: 'lines', lines: b.slice()});
      continue;
    }
    let p = b.join(' ');
    if (prevOut && prevOut.kind === 'p' && /^\(?\d{1,2}[.)]$/.test(prevOut.text)) { out.pop(); p = prevOut.text + ' ' + p; }
    // A page break can split a sentence; join it back when the next part clearly continues it.
    const last = out[out.length - 1];
    if (last && last.kind === 'p' && /[a-z,]$/.test(last.text) && /^[a-z]/.test(p)) { last.text += ' ' + p; continue; }
    const kind = /^(Dear\s|Ladies and|Gentlemen)/i.test(p) ? 'p' : /^(Response\b.{0,60}[:.]?|(The )?Company Response:?)$/i.test(p) ? 'label'
      : /(^|\s)Page \d+$/.test(p) && p.length < 120 ? 'folio'
      : p.length < 140 && !/[.?!;”"]$/.test(p) && TITLEISH(p) && !/^\(?\d{1,2}[.)]/.test(p) ? 'head' : 'p';
    out.push({kind, text: p});
  }
  if (isCompany && askedNorm) for (const b of out) {
    if (b.kind !== 'p') continue;
    const n = norm(b.text).replace(/^(comment(no)?)?\d{1,2}(?=[a-z])/, '');
    if ((n.length > 20 && askedNorm.includes(n)) || n.length > 50 && (askedNorm.includes(n.slice(0, 90)) || askedNorm.includes(n.slice(-90)))) b.kind = 'asked';
  }
  return out;
}

/* ---------------- putting answers next to questions ---------------- */
// blocks: the SEC letter laid out. replies: [{L, text}], the company's letters before the SEC wrote again, oldest first.
// Returns [{at, L, blocks}]: the answer to show after blocks[at]. Only questions the company quoted back can be matched.
function pairAnswers(blocks, replies) {
  const qs = [];
  // "3. Revenue, page 81" is a section title, not a question. A block with a whole sentence in it is a question,
  // even when the next section's title is stuck on its end.
  const title = t => {
    const rest = t.replace(/^\(?\d{1,3}[.)]\s*/, '');
    if (/[a-z)][.?!][”"]?\s/.test(rest)) return false;
    return (rest !== t && t.length < 110 && !/[.?!:;”"]$/.test(t)) || (t.length < 160 && /,? pages? [\dF-]+$/i.test(t));
  };
  blocks.forEach((b, i) => {
    if (b.kind === 'p' && /^\(?\d{1,3}[.)]\s/.test(b.text) && !title(b.text)) qs.push({at: i, text: b.text});
    else if (qs.length && b.kind === 'p' && qs[qs.length - 1].at === i - 1 && !title(b.text) && !/^You may contact|^(Please )?(contact|direct)|^We (urge|remind)|^In (responding|closing)/i.test(b.text)) { qs[qs.length - 1].at = i; qs[qs.length - 1].text += ' ' + b.text; }
  });
  if (!qs.length) return [];
  const bare = t => norm(t).replace(/^(comment(no)?)?\d{1,3}(?=[a-z])/, '');
  for (const q of qs) q.norm = bare(q.text);
  const all = blocks.map(b => b.text || '').join(' '), letterNorm = norm(all);
  for (const {L, text} of replies) {
    let cur = null; const got = new Map(), laid = layoutLetter(text, true, all), seen = new Map();
    for (const b of laid) if (b.text && b.text.length < 70) seen.set(b.text, (seen.get(b.text) || 0) + 1);
    for (const b of laid) {
      // Letterheads and page footers land in the middle of answers; they repeat, or look like an address.
      if (b.text && (seen.get(b.text) > 1 || !/[\p{L}\d]/u.test(b.text) || (b.text.length < 70 && /\b(Street|Avenue|Suite|P\.? ?O\.? Box|Floor|Telephone|Facsimile)\b/.test(b.text) && !/[.?!]$/.test(b.text)))) continue;
      if (/contact the undersigned|(do not|don’t) hesitate to (contact|call)|^\*[\s*]+$/i.test(b.text || '')) { cur = null; continue; }
      if (b.kind === 'lines') { cur = null; continue; }
      if (b.kind === 'folio' || b.kind === 'label') continue;
      const n = b.text ? bare(b.text) : '';
      if (b.kind === 'asked') { const q = qs.find(q => q.norm.includes(n.slice(0, 80)) || q.norm.includes(n.slice(-80))) || qs.find(q => q.norm.length > 30 && n.startsWith(q.norm.slice(0, 80))); if (q) cur = q; continue; }
      if ((b.kind === 'head' || (n.length > 8 && n.length < 90)) && letterNorm.includes(n)) { cur = null; continue; }   // the next section starts
      if (!cur) continue;
      const c = b.kind === 'p' ? {...b, text: b.text.replace(/^((The )?Company('|’)?s? )?(Response|Answer)( to Comment( No\.?)? ?\d+)?\s*[:.]\s*/i, '')} : b;
      if (c.kind !== 'p' || c.text) (got.get(cur) || got.set(cur, []).get(cur)).push(c);
    }
    for (const [q, list] of got) {
      while (list.length && (list[list.length - 1].kind === 'head' || (list[list.length - 1].text || 'xxxxxxxxxxxxxxxx').length < 12)) list.pop();
      if (!q.done && list.some(b => b.kind !== 'p' || b.text.length > 20)) q.done = {at: q.at, L, blocks: list};
    }
  }
  return qs.filter(q => q.done).map(q => q.done);
}
