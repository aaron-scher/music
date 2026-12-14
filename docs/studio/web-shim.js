// web-shim.js: lets the studio run as plain files on a web host (the web copy made by export_web.py).
// Loaded before app.js. app.js is unchanged: it still asks for /api/..., /samples/... and /book/...; this answers them
// from the exported files, and every save (rhythms, songs, order, defaults) goes to this browser's localStorage.
(() => {
  const BASE = new URL('./', location.href).href;          // .../studio/
  const KEY = 'brettbox.web.v1';
  const realFetch = window.fetch.bind(window);
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const store = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* full or blocked: the change lasts until reload */ } };
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  let ALL = null, DEFAULTS = null;
  const all = async () => ALL || (ALL = await (await realFetch(BASE + 'data/all.json')).json());
  const defaults = async () => DEFAULTS || (DEFAULTS = await (await realFetch(BASE + 'data/defaults.json')).json());
  const clone = (o) => JSON.parse(JSON.stringify(o));

  async function api(method, parts, body) {
    const A = await all(), ok = { ok: true, mtime: A.mtime };
    const s = load();
    const [what, kind, slug] = parts;
    if (method === 'GET' && what === 'all') {
      const out = clone(A);
      for (const k of ['patterns', 'songs', 'kits']) for (const [sl, v] of Object.entries(s[k] || {})) { if (v === null) delete out[k][sl]; else out[k][sl] = v; }
      if (s.bank) out.bank = s.bank;
      return json(out);
    }
    if (what === 'changed') return json({ mtime: A.mtime });
    if (what === 'likes') return json({ songs: [] });
    if (what === 'banksize') return json(A.banksize || { pct: 0 });
    if (what === 'boxkit') return realFetch(BASE + 'box/' + encodeURIComponent(kind) + '.json');
    if (what === 'boxpcm') return realFetch(BASE + 'box/' + encodeURIComponent(kind) + '/' + encodeURIComponent(slug) + '.pcm');
    if (what === 'build' || what === 'send') return new Response('Send to box works only on the Mac the box is plugged into.\n');
    if (what === 'play-sample') return json({ ok: true });
    if (what === 'bank' && method === 'PUT') { s.bank = body; store(s); return json(ok); }
    if (what === 'defaults') {
      if (method === 'GET') {
        const mine = s.defaults && s.defaults[kind] && s.defaults[kind][slug];
        const d = mine || ((await defaults())[kind] || {})[slug];
        return d ? json(d) : json({ ok: false, errors: ['no default saved'] }, 404);
      }
      if (method === 'PUT') { ((s.defaults = s.defaults || {})[kind] = s.defaults[kind] || {})[slug] = body; store(s); return json(ok); }
    }
    if (['patterns', 'songs', 'kits'].includes(what) && kind) {
      (s[what] = s[what] || {})[kind] = method === 'DELETE' ? null : body;
      store(s); return json(ok);
    }
    return json({ ok: false, errors: ['not in the web copy'] }, 404);
  }

  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin !== location.origin) return realFetch(input, init);
    if (url.pathname.startsWith('/samples/')) return realFetch(BASE + 'samples/' + url.pathname.slice(9), init);
    if (url.pathname.startsWith('/book/')) return realFetch(BASE + 'book/' + url.pathname.slice(6), init);
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const parts = url.pathname.slice(5).split('/').map(decodeURIComponent);
    let body;
    try { body = init.body ? JSON.parse(init.body) : undefined; } catch (e) { body = undefined; }
    return api(method, parts, body);
  };

  // a rhythm's source link to its book page ("/book/<file>#page=N") opens the copy next to this page
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="/book/"]');
    if (!a) return;
    e.preventDefault();
    const [path, hash] = a.getAttribute('href').slice(6).split('#');
    window.open(BASE + 'book/' + decodeURIComponent(path).split('/').map(encodeURIComponent).join('/') + (hash ? '#' + hash : ''), a.target || '_blank');
  }, true);

  // a book that isn't online (books.json "online": false, the copyrighted scan): its page label stays as text, no link
  document.addEventListener('DOMContentLoaded', () => {
    const a = document.getElementById('bookLink');
    if (!a) return;
    const fix = () => {
      const href = a.getAttribute('href') || '', books = typeof BOOKS !== 'undefined' ? Object.values(BOOKS) : [];
      if (books.some((b) => b && b.online === false && href.startsWith('/book/' + encodeURIComponent(b.file)))) { a.removeAttribute('href'); a.title = 'page in the printed book'; }
    };
    new MutationObserver(fix).observe(a, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  });

  // "Reset my changes": forget everything this browser saved
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.getElementById('webReset');
    if (b) b.onclick = () => { if (confirm('Forget every change you made here and go back to the original songs and rhythms?')) { localStorage.removeItem(KEY); location.reload(); } };
  });
})();
