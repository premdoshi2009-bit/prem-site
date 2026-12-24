// The handwriting maker has its own address, yourownhandwriting.com. Its files stay in ./public/handwriting.
//
//   yourownhandwriting.com/            the maker
//   yourownhandwriting.com/privacy/    its privacy page
//   yourownhandwriting.com/welcome/    takes in letters drawn at the old address (public/handwriting/welcome)
//   premdoshi.com/handwriting/         the old address: sends people on, with their letters (public/handwriting/moved)
//
// Any other host (localhost) shows everything where it is in ./public. To try the move on this computer,
// use http://yourownhandwriting.localhost:8787/ and http://premdoshi.localhost:8787/handwriting/

const isNew = host => /^(www\.)?yourownhandwriting\./.test(host);
const isOld = host => /^(www\.)?premdoshi\./.test(host);

// Where the maker lives at the address being visited.
export const makerPage = url => isNew(url.hostname) ? '/' : '/handwriting/';

const SHOWN = { '/': '/handwriting/', '/privacy/': '/handwriting/privacy/', '/welcome/': '/handwriting/welcome/' };

// Answers requests where the address matters, or returns null to carry on as usual.
export function address(request, env, url) {
  const path = url.pathname.replace(/\/index\.html$/, '/');
  const file = p => env.ASSETS.fetch(new Request(new URL(p, url), request));
  const send = (p, status = 301, base = url) => new Response(null, { status, headers: { Location: new URL(p, base).href } });

  if (isNew(url.hostname)) {
    const home = new URL(url);
    home.hostname = url.hostname.replace(/^www\./, '');
    if (home.hostname.endsWith('.com')) home.protocol = 'https:';
    if (home.href !== url.href) return send(home.href);
    if (path.startsWith('/api/handwriting/')) return null;
    if (SHOWN[path]) return file(SHOWN[path]);
    if (SHOWN[path + '/']) return send(path + '/');
    if (/^\/handwriting\/privacy\/?$/.test(path)) return send('/privacy/');
    if (/^\/handwriting\/?$/.test(path)) return send('/');
    if (/\.\w+$/.test(path) || path.startsWith('/api/')) return new Response('Not found', { status: 404 });
    return send('/', 302);
  }

  if (isOld(url.hostname)) {
    if (/^\/handwriting\/?$/.test(path)) return file('/handwriting/moved/');
    // Signing in happens at the new address, so letters drawn here are brought over first.
    if (path === '/api/handwriting/login') return send('/handwriting/', 302);
    if (/^\/handwriting\/privacy\/?$/.test(path)) {
      return send('/privacy/', 301, url.href.replace(/\/\/(www\.)?premdoshi\./, '//yourownhandwriting.'));
    }
  }
  return null;
}
