// Accounts for the handwriting maker: Google sign-in, sessions, and letters saved per account.
// Only Google's account id (sub) is stored about a person. No name, no email.
//
//   GET    /api/handwriting/login      starts Google sign-in
//   GET    /api/handwriting/callback   Google sends people back here
//   GET    /api/handwriting/me         { signedIn, account }
//   GET    /api/handwriting/letters    { parts: { p0: [...], ... }, updated: { p0: ms, ... } }
//   PUT    /api/handwriting/letters    { parts: { p0: [...] or null, ... }, replace?: true, base?: { p0: ms, ... } } -> { updated }
//   POST   /api/handwriting/logout
//   DELETE /api/handwriting/account    deletes the account, its sessions and its letters

import { makerPage } from './address.js';

const BASE = '/api/handwriting/';
const PARTS = ['p0', 'p1', 'p2', 'd'];
const SESSION_COOKIE = '__Host-hw_session';
const FLOW_COOKIE = '__Host-hw_flow';
const SESSION_DAYS = 30;
const FLOW_MINUTES = 10;
const MAX_PART = 1.5 * 1024 * 1024;              // a D1 row holds 2 MB
const MAX_BODY = PARTS.length * MAX_PART + 65536;

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export async function handwriting(request, env) {
  const url = new URL(request.url);
  const route = url.pathname.slice(BASE.length);
  const method = request.method;
  try {
    // Anything that changes data must come from this site's own pages.
    if (method !== 'GET' && request.headers.get('Origin') !== url.origin) {
      return json({ error: 'origin', message: 'Requests from other sites are refused.' }, 403);
    }
    if (!env.DB) return json({ error: 'setup', message: 'Accounts are not set up on this server.' }, 503);
    const routes = {
      'GET login': login, 'GET callback': callback, 'GET me': me,
      'GET letters': getLetters, 'PUT letters': putLetters,
      'POST logout': logout, 'DELETE account': deleteAccount,
    };
    const fn = routes[`${method} ${route}`];
    if (fn) return await fn(request, url, env);
    const known = Object.keys(routes).some(k => k.split(' ')[1] === route);
    return json({ error: known ? 'method' : 'not_found' }, known ? 405 : 404);
  } catch (e) {
    console.error(e && e.stack || e);
    return json({ error: 'server', message: 'Something went wrong on this end.' }, 500);
  }
}

/* ---------------- sign-in with Google ---------------- */

const back = (url, why, cookies = []) => redirect(`${makerPage(url)}?signin=${why}`, cookies);
const redirectUri = url => `${url.origin}${BASE}callback`;

async function login(request, url, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return back(url, 'unavailable');
  if (!await allowed(env.HW_LOGIN_LIMIT, `ip:${clientIp(request)}`)) return back(url, 'busy');
  const state = randomToken(), nonce = randomToken(), verifier = randomToken();
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(url),
    response_type: 'code',
    scope: 'openid',
    state,
    nonce,
    code_challenge: base64url(await sha256(verifier)),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return redirect(`${GOOGLE_AUTH}?${q}`, [setCookie(FLOW_COOKIE, `${state}.${nonce}.${verifier}`, FLOW_MINUTES * 60)]);
}

async function callback(request, url, env) {
  const clearFlow = setCookie(FLOW_COOKIE, '', 0);
  const fail = why => back(url, why, [clearFlow]);
  if (url.searchParams.get('error')) return fail('cancelled');
  const [state, nonce, verifier] = (readCookie(request, FLOW_COOKIE) || '').split('.');
  const code = url.searchParams.get('code');
  if (!state || !nonce || !verifier || !code || !sameText(url.searchParams.get('state') || '', state)) return fail('failed');
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return fail('unavailable');
  if (!await allowed(env.HW_LOGIN_LIMIT, `ip:${clientIp(request)}`)) return fail('busy');

  let tokens;
  try {
    const r = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri(url),
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) {
      console.warn(`Google token endpoint answered ${r.status}`);
      return fail('failed');
    }
    tokens = await r.json();
  } catch (e) {
    console.warn('Google token endpoint could not be reached', e && e.message);
    return fail('failed');
  }

  const claims = await verifyIdToken(tokens && tokens.id_token, env.GOOGLE_CLIENT_ID, nonce);
  if (!claims) return fail('failed');

  const now = Date.now();
  const user = await env.DB.prepare(
    'INSERT INTO users (google_sub, created_at) VALUES (?, ?) ' +
    'ON CONFLICT(google_sub) DO UPDATE SET google_sub = excluded.google_sub RETURNING id'
  ).bind(claims.sub, now).first();

  const token = randomToken();
  const old = readCookie(request, SESSION_COOKIE);
  const statements = [
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256hex(token), user.id, now + SESSION_DAYS * 86400000),
  ];
  if (old) statements.push(env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256hex(old)));
  await env.DB.batch(statements);
  return redirect(`${makerPage(url)}?signin=ok`, [clearFlow, setCookie(SESSION_COOKIE, token, SESSION_DAYS * 86400)]);
}

// Checks the ID token's signature against Google's published keys, then iss, aud, exp and nonce.
async function verifyIdToken(jwt, clientId, nonce) {
  if (typeof jwt !== 'string') return null;
  const [h, p, s] = jwt.split('.');
  if (!h || !p || !s) return null;
  let header, claims;
  try {
    header = JSON.parse(fromBase64url(h, true));
    claims = JSON.parse(fromBase64url(p, true));
  } catch { return null; }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  const key = await googleKey(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const now = Date.now() / 1000;
  if (!GOOGLE_ISSUERS.includes(claims.iss)) return null;
  if (claims.aud !== clientId) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
  if (typeof claims.nonce !== 'string' || !sameText(claims.nonce, nonce)) return null;
  if (typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return null;
  return claims;
}

let googleKeys = { at: 0, maxAge: 0, keys: new Map() };
async function googleKey(kid) {
  const fresh = Date.now() - googleKeys.at < googleKeys.maxAge;
  // Refetch when the cache is stale, or when Google has rotated to a key not seen yet (at most once a minute).
  if (!fresh || (!googleKeys.keys.has(kid) && Date.now() - googleKeys.at > 60000)) {
    const r = await fetch(GOOGLE_CERTS, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Google keys answered ${r.status}`);
    const { keys } = await r.json();
    const map = new Map();
    for (const jwk of keys) {
      if (jwk.kty !== 'RSA' || !jwk.kid) continue;
      map.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    const maxAge = Number(((r.headers.get('Cache-Control') || '').match(/max-age=(\d+)/) || [])[1]) || 3600;
    googleKeys = { at: Date.now(), maxAge: Math.min(maxAge, 86400) * 1000, keys: map };
  }
  return googleKeys.keys.get(kid) || null;
}

/* ---------------- account ---------------- */

// The user id always comes from the session cookie, never from the request body or URL.
async function sessionUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await env.DB.prepare('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?')
    .bind(await sha256hex(token), Date.now()).first();
  return row ? row.user_id : null;
}

const signedOut = () => json({ error: 'signed_out', message: 'Sign in first.' }, 401);

async function me(request, url, env) {
  const uid = await sessionUser(request, env);
  return json(uid ? { signedIn: true, account: uid } : { signedIn: false });
}

async function logout(request, url, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256hex(token)).run();
  return json({ signedIn: false }, 200, [setCookie(SESSION_COOKIE, '', 0)]);
}

async function deleteAccount(request, url, env) {
  const uid = await sessionUser(request, env);
  if (!uid) return signedOut();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM hands WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(uid),
  ]);
  return json({ deleted: true }, 200, [setCookie(SESSION_COOKIE, '', 0)]);
}

/* ---------------- letters ---------------- */

async function getLetters(request, url, env) {
  const uid = await sessionUser(request, env);
  if (!uid) return signedOut();
  const { results } = await env.DB.prepare('SELECT part, data, updated_at FROM hands WHERE user_id = ?').bind(uid).all();
  // data was validated JSON when it was saved, so it goes into the answer as it is.
  const parts = results.map(r => `${JSON.stringify(r.part)}:${r.data}`).join(',');
  const updated = Object.fromEntries(results.map(r => [r.part, r.updated_at]));
  return new Response(`{"parts":{${parts}},"updated":${JSON.stringify(updated)}}`, { headers: jsonHeaders() });
}

async function putLetters(request, url, env) {
  const uid = await sessionUser(request, env);
  if (!uid) return signedOut();
  if (!await allowed(env.HW_SAVE_LIMIT, `user:${uid}`)) {
    return json({ error: 'busy', message: 'Saving too often. Trying again shortly.' }, 429);
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) return tooBig();
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY) return tooBig();
  let body;
  try { body = JSON.parse(new TextDecoder().decode(buf)); } catch { return bad('That was not valid JSON.'); }
  if (!body || typeof body !== 'object' || !body.parts || typeof body.parts !== 'object' || Array.isArray(body.parts)) {
    return bad('Expected { parts: { ... } }.');
  }

  // base: the save times this device last saw. If another device has saved since, refuse, so the
  // page can ask which letters to keep instead of overwriting them.
  if (body.base !== undefined) {
    if (!body.base || typeof body.base !== 'object') return bad('base must be an object.');
    const { results } = await env.DB.prepare('SELECT part, updated_at FROM hands WHERE user_id = ?').bind(uid).all();
    const current = Object.fromEntries(results.map(r => [r.part, r.updated_at]));
    if (PARTS.some(p => (current[p] || 0) !== (Number(body.base[p]) || 0))) {
      return json({ error: 'conflict', message: 'Letters were saved from another device.', updated: current }, 409);
    }
  }

  const now = Date.now();
  const statements = [];
  const given = Object.keys(body.parts);
  for (const part of given) {
    if (!PARTS.includes(part)) return bad(`Unknown part ${part}.`);
    const items = body.parts[part];
    if (items === null || (Array.isArray(items) && !items.length)) {
      statements.push(env.DB.prepare('DELETE FROM hands WHERE user_id = ? AND part = ?').bind(uid, part));
      continue;
    }
    if (!validPart(items, part)) return bad(`Part ${part} is not in the expected shape.`);
    const data = JSON.stringify(items);
    if (new TextEncoder().encode(data).length > MAX_PART) return tooBig();
    statements.push(env.DB.prepare(
      'INSERT INTO hands (user_id, part, data, updated_at) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(user_id, part) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
    ).bind(uid, part, data, now));
  }
  // replace: the parts sent are the whole set, so any other part is removed.
  if (body.replace === true) {
    for (const part of PARTS) {
      if (!given.includes(part)) statements.push(env.DB.prepare('DELETE FROM hands WHERE user_id = ? AND part = ?').bind(uid, part));
    }
  }
  statements.push(env.DB.prepare('SELECT part, updated_at FROM hands WHERE user_id = ?').bind(uid));
  const out = await env.DB.batch(statements);
  const rows = out[out.length - 1].results;
  return json({ updated: Object.fromEntries(rows.map(r => [r.part, r.updated_at])) });
}

// Each item is [key, src, off, ...contours]; a contour is a flat list of x, y integers.
function validPart(items, part) {
  if (!Array.isArray(items) || items.length > 5000) return false;
  for (const it of items) {
    if (!Array.isArray(it) || it.length < 3 || it.length > 3 + 500) return false;
    const [key, src, off] = it;
    if (typeof key !== 'string' || !/^[^\x00-\x1f\x7f]{1,16}$/u.test(key) || key in {}) return false;   // not a word JavaScript itself uses, such as constructor
    if (src !== part || (off !== 0 && off !== 1)) return false;
    for (let i = 3; i < it.length; i++) {
      const c = it[i];
      if (!Array.isArray(c) || c.length % 2 || c.length > 40000) return false;
      for (const n of c) if (!Number.isInteger(n) || n > 1e6 || n < -1e6) return false;
    }
  }
  return true;
}

const bad = message => json({ error: 'bad_request', message }, 400);
const tooBig = () => json({ error: 'too_big', message: 'That is more than can be saved in one go.' }, 413);

/* ---------------- helpers ---------------- */

async function allowed(limiter, key) {
  if (!limiter) return true;
  try { return (await limiter.limit({ key })).success; } catch { return true; }
}

const clientIp = request => request.headers.get('CF-Connecting-IP') || 'local';

function setCookie(name, value, maxAge) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const jsonHeaders = () => new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });

function json(obj, status = 200, cookies = []) {
  const headers = jsonHeaders();
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(JSON.stringify(obj), { status, headers });
}

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

// 256 random bits, base64url (43 characters).
const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
async function sha256hex(text) {
  return [...await sha256(text)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function base64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64url(s, asText = false) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return asText ? new TextDecoder().decode(bytes) : bytes;
}

// Compares two strings without stopping at the first difference.
function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
