// Optional Google account for the handwriting maker. The page works the same without it;
// signed in, letters are copied to the account and fetched on other devices.
{
const $ = i => document.getElementById(i), App = window.HandApp;
const API = '/api/handwriting/', PARTS = ['p0', 'p1', 'p2', 'd'], DEBOUNCE = 3000, RETRY = 30000;

// What this browser remembers about syncing: which account it's linked to, the account's
// save times when the two were last in step (base), and whether there are changes not uploaded yet (pending).
const KEY = 'handmaker-sync';
let link = {}; try { link = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch {}
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(link)); } catch {} };

let account = null;   // set while signed in
let state = 'out';    // out | synced | saving | offline | choose
let sent = {};        // part -> JSON last known to match the account
let timer = 0, retryTimer = 0, checkedAt = 0, busy = false, choice = null;

async function api(path, opts = {}) {
  const r = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store', ...opts,
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.message || String(r.status)), { status: r.status });
  return body;
}
const packed = () => { const raw = App.raw(), o = {}; for (const p of PARTS) o[p] = JSON.stringify(App.pack(raw.filter(r => r.src === p))); return o; };
const count = parts => PARTS.reduce((n, p) => n + (parts[p] ? parts[p].length : 0), 0);
const sameBase = (a = {}, b = {}) => PARTS.every(p => (a[p] || 0) === (b[p] || 0));

/* ---------------- what's shown ---------------- */

const LABEL = { synced: 'Account', saving: 'Account', offline: 'Not synced yet', choose: 'Not synced yet' };
const SAY = {
  synced: 'Signed in. Your letters are saved to your account and show up on any device where you sign in.',
  saving: 'Signed in. Saving your latest letters…',
  offline: 'Not synced yet. Your letters are safe in this browser and will be saved to your account once the connection is back.',
  choose: 'Not synced yet. This device has letters that aren\'t in your account.',
};
function show(s, msg) {
  if (s) state = s;
  const warn = state === 'offline' || state === 'choose';
  $('acct').hidden = false;
  if (state === 'out') { const l = document.createElement('span'); l.className = 'long'; l.textContent = ' with Google'; $('acctLab').replaceChildren('Sign in', l); } else { $('acctLab').textContent = LABEL[state]; $('nudge').hidden = true; }
  $('acctBtn').toggleAttribute('data-out', state === 'out');
  if (state === 'out') $('acctBtn').removeAttribute('aria-expanded'); else $('acctBtn').setAttribute('aria-expanded', !$('acctBox').hidden);
  $('acctBtn').toggleAttribute('data-warn', warn);
  $('acctBtn').setAttribute('aria-label', state === 'out' ? 'Sign in with Google' : `Account, ${warn ? 'not synced yet' : 'synced'}`);
  $('acctOut').hidden = $('skillAcct').hidden = state !== 'out';
  $('acctIn').hidden = state === 'out';
  $('acctPick').hidden = state !== 'choose';
  $('acctState').textContent = SAY[state] || '';
  $('keepNote').textContent = state === 'out'
    ? 'Photos and letters stay in this browser. Only copy handwriting that\'s yours.'
    : 'Photos stay in this browser. Your letters are saved to your account. Only copy handwriting that\'s yours.';
  if (msg !== undefined) $('acctMsg').textContent = msg;
}
const panel = open => { $('acctBox').hidden = !open; if (state !== 'out') $('acctBtn').setAttribute('aria-expanded', open); if (!open) $('acctMsg').textContent = ''; };
// Signed out, the button goes straight to Google. Signed in, it opens the account box.
$('acctBtn').onclick = async () => {
  if (state !== 'out') return panel($('acctBox').hidden);
  await App.saveInk().catch(() => {});
  location.href = API + 'login';
};
addEventListener('pointerdown', e => { if (!$('acct').contains(e.target) && !$('pick').open) panel(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('acctBox').hidden) { panel(false); $('acctBtn').focus(); } });

/* ---------------- the "save your letters" box ---------------- */

// Shows only once there are letters to save: when someone comes back to letters that are just in this browser,
// and when a set of letters is finished. It steps aside while someone draws, and once it has been closed twice it stays away.
const ASKED = 'handmaker-asked';
const asked = () => { try { return +localStorage.getItem(ASKED) || 0; } catch { return 0; } };
let ready = false;    // true once the server says nobody is signed in
function nudge(done) {
  if (!ready || !App.raw().length || state !== 'out' || asked() > (done ? 1 : 0) || $('tour').open || !$('acctBox').hidden) return;
  $('nudgeT').textContent = done ? 'Nice work! Now save your letters' : 'Save your letters';
  $('nudge').hidden = false;
}
const closeNudge = () => { $('nudge').hidden = true; try { localStorage.setItem(ASKED, asked() + 1); } catch {} };
$('nudgeX').onclick = closeNudge;
$('tour').addEventListener('close', () => nudge());
$('pad').addEventListener('pointerdown', () => { $('nudge').hidden = true; });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('nudge').hidden && !document.querySelector('dialog[open]')) closeNudge(); });

/* ---------------- keeping the device and the account in step ---------------- */

// Runs one sync job at a time; a failure leaves the letters in this browser and says so.
async function run(job) {
  if (busy) return; busy = true; clearTimeout(timer); clearTimeout(retryTimer);
  let err; try { await job(); } catch (e) { err = e; }
  busy = false;
  if (err) failed(err);
}

const check = () => run(async () => {
  const server = await api('letters');
  checkedAt = Date.now();
  const theirs = {}; for (const p of PARTS) theirs[p] = JSON.stringify(server.parts[p] || []);
  const here = packed();
  if (PARTS.every(p => here[p] === theirs[p])) return settle(server.updated, theirs);
  if (link.account === account) {
    if (!link.pending) return take(server, theirs);                           // nothing new here: the account is newer
    if (sameBase(link.base, server.updated)) return upload(true);             // only this device changed
    return combine(server, theirs);                                           // both changed since they were last in step
  }
  // First time this device is linked to this account.
  if (!count(server.parts)) return upload(true);                              // empty account: fill it from here
  if (!extra(server).length) return take(server, theirs);                     // nothing here the account doesn't have
  return ask(server, theirs);                                                 // letters drawn here before signing in
});

function settle(updated, theirs) {
  link = { account, base: updated, pending: false }; keep(); sent = theirs; show('synced');
}
function take(server, theirs) {
  App.replace(App.unpack(PARTS.flatMap(p => server.parts[p] || [])));
  settle(server.updated, theirs);
}

// Sends the parts that changed since the account last matched, or every part (whole) to make the
// account an exact copy of this device. A partial save carries base, so the server refuses it (409)
// if another device saved in the meantime.
async function upload(whole, closing) {
  const here = packed(), parts = {};
  for (const p of PARTS) if (whole || here[p] !== sent[p]) parts[p] = JSON.parse(here[p]);
  if (!Object.keys(parts).length) { link.pending = false; keep(); show('synced'); return; }
  if (state !== 'offline') show('saving');
  const body = JSON.stringify(whole ? { parts, replace: true } : { parts, base: link.base || {} });
  const res = await api('letters', { method: 'PUT', body, keepalive: !!closing && body.length < 60000 });
  for (const p of PARTS) if (p in parts) sent[p] = here[p];
  const now = packed();
  link = { account, base: res.updated, pending: PARTS.some(p => now[p] !== here[p]) };
  keep();
  show(link.pending ? 'saving' : 'synced');
  if (link.pending) later();
}

function failed(e) {
  if (e && e.status === 401) return signedOut('You were signed out, so your letters are only in this browser for now.');
  if (e && e.status === 409) return check();          // another device saved since this one last looked
  if (e && e.status === 413) return show('offline', 'That\'s more drawings than an account can hold, so the newest ones are only in this browser. Delete a few you don\'t need.');
  console.warn('Letters not synced yet:', e && e.message);
  show('offline');
  retryTimer = setTimeout(() => link.pending ? flush() : check(), RETRY);
}

function flush(closing) {
  if (!account || state === 'choose') return;
  if (busy) return later();
  return run(() => upload(false, closing));
}
const later = () => { clearTimeout(timer); timer = setTimeout(flush, DEBOUNCE); };

// app.js calls this after every change to the letters.
window.HandSync = {
  changed() { if (!account) return; link.pending = true; keep(); if (state === 'synced') show('saving'); if (state !== 'choose') later(); },
  signedIn: () => !!account,
  finished: () => nudge(true),
};

/* ---------------- both sides have different letters: combine them, or ask first ---------------- */

const shape = r => JSON.stringify([r[0], r.slice(3)]);                       // the same drawing on both sides counts once
const notIn = (list, other) => { const has = new Set(other.map(shape)); return list.filter(r => !has.has(shape(r))); };
const extra = server => notIn(App.pack(App.raw()), PARTS.flatMap(p => server.parts[p] || []));

// The account's letters plus this device's, on both. If another device saves meanwhile, the server says so and this runs again.
function combine(server, theirs) {
  const here = App.pack(App.raw());
  App.replace(App.unpack([...notIn(PARTS.flatMap(p => server.parts[p] || []), here), ...here]));
  link = { account, base: server.updated, pending: true }; keep(); sent = theirs; state = 'saving';
  return upload(false);
}
function ask(server, theirs) {
  choice = { server, theirs };
  const n = extra(server).length;
  $('pickP').textContent = `This device has ${n} ${n === 1 ? 'letter that isn\'t' : 'letters that aren\'t'} in your account yet. If you don't add ${n === 1 ? 'it, it' : 'them, they'}'ll be deleted from this device.`;
  show('choose');
  panel(false);
  if (!$('pick').open) $('pick').showModal();
}
$('keepBoth').onclick = () => { $('pick').close(); if (!choice) return; const c = choice; choice = null; run(() => combine(c.server, c.theirs)); };
$('keepAcct').onclick = () => { $('pick').close(); if (!choice) return; const c = choice; choice = null; take(c.server, c.theirs); };
$('pickLater').onclick = () => $('pick').close();
$('pick').addEventListener('close', () => { if (state === 'choose') show('choose', ''); });
$('acctPick').onclick = () => { panel(false); check(); };

/* ---------------- sign out, delete ---------------- */

function signedOut(msg) {
  account = null; link = {}; keep(); sent = {}; choice = null;
  clearTimeout(timer); clearTimeout(retryTimer);
  show('out', msg);
}

let outAt = 0;
$('signOut').onclick = async () => {
  const unsynced = link.pending || state !== 'synced';
  if (unsynced && Date.now() - outAt > 5000) {
    outAt = Date.now();
    show(undefined, 'Some letters aren\'t in your account yet. Press Sign out again to sign out anyway. They\'ll stay in this browser.');
    return;
  }
  outAt = 0;
  try { await api('logout', { method: 'POST' }); } catch { show(undefined, 'Couldn\'t reach the server. Try again when you\'re online.'); return; }
  // Letters already in the account are removed from this browser, so a shared computer doesn't keep them.
  if (!unsynced) App.replace([]);
  signedOut(unsynced ? 'Signed out. The letters that weren\'t synced are still in this browser.' : 'Signed out. Your letters are in your account, so they were removed from this browser.');
};

let delAt = 0;
$('delAcct').onclick = async () => {
  const b = $('delAcct');
  if (Date.now() - delAt > 5000) {
    delAt = Date.now(); b.textContent = 'Press again to delete everything';
    setTimeout(() => { b.textContent = 'Delete my account and letters'; }, 5000);
    return;
  }
  delAt = 0; b.textContent = 'Delete my account and letters';
  try { await api('account', { method: 'DELETE' }); }
  catch (e) {
    if (e.status === 401) signedOut('You were already signed out, so nothing was deleted. Sign in again to delete your account.');
    else show(undefined, 'Couldn\'t delete right now. Try again when you\'re online.');
    return;
  }
  App.replace([]);
  signedOut('Your account and all its letters are deleted, from this browser and from the server.');
};

/* ---------------- start ---------------- */

addEventListener('online', () => { if (account && state === 'offline') link.pending ? flush() : check(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (account && link.pending && state !== 'choose' && !busy) flush(true); }
  else if (account && !link.pending && state === 'synced' && Date.now() - checkedAt > 60000) check();
});

(async () => {
  const why = new URLSearchParams(location.search).get('signin');
  if (why) history.replaceState(null, '', location.pathname + location.hash);
  const said = { cancelled: 'Sign-in was cancelled.', failed: 'Sign-in didn\'t work. Try again.', busy: 'Too many sign-in attempts. Wait a minute, then try again.', unavailable: 'Sign-in isn\'t available right now.' }[why];
  let info;
  try { info = await api('me'); }
  catch (e) {
    if (e.status) return;   // accounts aren't set up on this server: leave the page as it is
    if (link.account) { account = link.account; show('offline'); retryTimer = setTimeout(check, RETRY); } else show('out');
    return;
  }
  if (!info.signedIn) {
    if (link.account) { link = {}; keep(); }
    show('out', said);
    ready = true;
    if (said) return panel(true);
    await App.ready;
    nudge();
    return;
  }
  account = info.account;
  if (link.account !== account) link = {};
  show(link.pending ? 'saving' : 'synced');
  await App.ready;
  await check();
})();
}
