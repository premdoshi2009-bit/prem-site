// Takes in letters that were drawn at the old address, premdoshi.com/handwriting. See moved.js there.
(async () => {
  const got = location.hash.slice(1); history.replaceState(null, '', location.pathname);
  const leave = url => location.replace(url), HOLD = 'handmaker-move-';
  const old = `${location.protocol}//${location.host.replace(/^yourownhandwriting\./, 'premdoshi.')}`;
  try {
    const [, i, n, id, piece] = got.match(/^(\d{1,2})\.(\d{1,2})\.(\w{3,40})\.([\w-]+)$/) || [];
    if (!piece || +i >= +n) return leave('/');
    // Only the old address may hand letters over. A few browsers hide where a visit came from, so ask there.
    let from = null; try { from = new URL(document.referrer).origin; } catch {}
    if (from ? from !== old && from !== old.replace('//', '//www.') : !confirm('Bring over the letters you drew at premdoshi.com/handwriting?')) return leave('/');
    const back = (from || old) + '/handwriting/';
    let text = piece;
    if (+n > 1) {
      sessionStorage.setItem(HOLD + i, id + '.' + piece);
      if (+i < +n - 1) return leave(`${back}#next=${+i + 1}`);
      const all = Array.from({ length: +n }, (_, k) => (sessionStorage.getItem(HOLD + k) || '').split('.'));
      for (let k = 0; k < +n; k++) sessionStorage.removeItem(HOLD + k);
      if (all.some(p => p[0] !== id)) return leave('/');
      text = all.map(p => p[1]).join('');
    }
    const { letters, settings } = JSON.parse(await open(text));
    if (letters.length) {
      if (!letters.every(good)) return leave('/');
      const here = await store('readonly', s => s.get('raw')), mine = Array.isArray(here) ? here : [];
      const shape = r => JSON.stringify([r[0], r.slice(3)]), has = new Set(mine.map(shape));   // the same drawing counts once
      const both = [...mine, ...letters.filter(r => !has.has(shape(r)))];
      await store('readwrite', s => s.put(both, 'raw'));
      const now = await store('readonly', s => s.get('raw'));
      if (JSON.stringify(now) !== JSON.stringify(both)) return leave('/');
      localStorage.setItem('handmaker-saved', Date.now() + ' ' + Math.random());   // another open tab picks them up
      // Already signed in here: mark the new letters as not in the account yet.
      const link = JSON.parse(localStorage.getItem('handmaker-sync') || '{}');
      if (link.account) localStorage.setItem('handmaker-sync', JSON.stringify({ ...link, pending: true }));
    }
    if (typeof settings === 'string' && !localStorage.getItem('handmaker') && typeof JSON.parse(settings) === 'object') localStorage.setItem('handmaker', settings);
    leave(from ? `${back}#done=${id}` : '/');
  } catch (e) { console.warn('Letters not brought over:', e); leave('/'); }

  function store(mode, f) {
    return new Promise((ok, no) => {
      const r = indexedDB.open('handmaker', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onerror = () => no(r.error);
      r.onsuccess = () => {
        const t = r.result.transaction('kv', mode), q = f(t.objectStore('kv'));
        t.oncomplete = () => { r.result.close(); ok(q.result); };
        t.onabort = () => { r.result.close(); no(t.error); };
      };
    });
  }
  // One letter: [key, where it came from, left out or not, ...outlines], each outline a flat list of x, y.
  function good(r) {
    return Array.isArray(r) && typeof r[0] === 'string' && r[0].length > 0 && r[0].length < 17 && !(r[0] in {}) && ['p0', 'p1', 'p2', 'd'].includes(r[1]) && (r[2] === 0 || r[2] === 1)
      && r.slice(3).every(c => Array.isArray(c) && c.length % 2 === 0 && c.every(Number.isInteger));
  }
  async function open(s) {
    const bytes = Uint8Array.from(atob(s.slice(1).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    if (s[0] === 'j') return new TextDecoder().decode(bytes);
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
})();
