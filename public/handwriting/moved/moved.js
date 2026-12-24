// The handwriting maker moved to yourownhandwriting.com. Browsers keep letters per address, so this page hands over
// whatever was saved here, then sends the person on. The letters travel after the # in the address, which browsers
// never send to a server. Big sets go in a few trips. welcome.js on the other side takes them in.
(async () => {
  const to = `${location.protocol}//${location.host.replace(/^(www\.)?premdoshi\./, 'yourownhandwriting.')}/`;
  const PIECE = 300000, leave = url => location.replace(url);
  const late = setTimeout(() => leave(to), 6000);   // whatever happens, nobody gets stuck here
  try {
    const data = await saved();
    if (!data) return leave(to);
    const text = await squeeze(JSON.stringify(data)), id = mark(text);
    const [, word, value] = location.hash.match(/^#(next|done)=(\w+)$/) || [];
    let from = ''; try { from = new URL(document.referrer).origin + '/'; } catch {}
    // The new address has read everything back safely: clear the copy here, unless it changed in the meantime.
    if (word === 'done' && from === to) {
      if (value === id) await clear();
      return leave(to);
    }
    const n = Math.ceil(text.length / PIECE), i = word === 'next' ? Math.min(+value || 0, n - 1) : 0;
    leave(`${to}welcome/#${i}.${n}.${id}.${text.slice(i * PIECE, (i + 1) * PIECE)}`);
  } catch { leave(to); }
  finally { clearTimeout(late); }

  function store(mode, f) {
    return new Promise((ok, no) => {
      const r = indexedDB.open('handmaker', 1);
      r.onupgradeneeded = () => r.transaction.abort();   // nothing was ever saved here, so don't start now
      r.onerror = () => ok(null);
      r.onsuccess = () => {
        const t = r.result.transaction('kv', mode), q = f(t.objectStore('kv'));
        t.oncomplete = () => { r.result.close(); ok(q.result); };
        t.onabort = () => { r.result.close(); no(t.error); };
      };
    });
  }
  async function saved() {
    const raw = await store('readonly', s => s.get('raw')).catch(() => null);
    let settings = null; try { settings = localStorage.getItem('handmaker'); } catch {}
    const letters = Array.isArray(raw) ? raw : [];
    return letters.length || settings ? { letters, settings } : null;
  }
  async function clear() {
    await store('readwrite', s => s.delete('raw'));
    for (const k of ['handmaker', 'handmaker-sync', 'handmaker-asked', 'handmaker-saved']) localStorage.removeItem(k);
  }
  async function squeeze(s) {
    let bytes = new TextEncoder().encode(s), kind = 'j';
    if (window.CompressionStream) { bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); kind = 'z'; }
    let b = ''; for (let i = 0; i < bytes.length; i += 8192) b += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return kind + btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function mark(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + 'x' + s.length.toString(36); }
})();
