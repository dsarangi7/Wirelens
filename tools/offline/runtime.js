/* Wirelens offline copy: runtime (copied into the pack as lib/offline.js, loaded before the app).
 * The pack opens from the user's disk (file://), where browsers block fetch() and module scripts. So:
 *  - the viewer is one classic script (lib/wirelens.js, three.js bundled in);
 *  - every data file (rack JSON, GLB model) is a classic script in data/ that calls WirelensOffline.add(...);
 *  - fetch() is replaced: a known path loads its data script on first use and answers from memory.
 * data/manifest.js calls WirelensOffline.init({made, title, files:{path: script}, lists:{path: [...]}}).
 */
(function () {
  'use strict';
  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  let M = { files: {}, lists: {} };
  const got = {}, waiting = {};

  const base = () => location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  function norm(u) {
    u = typeof u === 'string' ? u : (u && u.url) || String(u);
    try { u = new URL(u, location.href).href; } catch (e) { /* keep */ }
    const b = base();
    if (u.indexOf(b) === 0) u = u.slice(b.length);
    u = u.replace(/[?#].*$/, '');
    try { u = decodeURIComponent(u); } catch (e) { /* keep */ }
    return u.replace(/^\.\//, '');
  }
  function load(path) {
    if (got[path]) return Promise.resolve(got[path]);
    if (!waiting[path]) {
      waiting[path] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = M.files[path];
        s.onload = () => (got[path] ? resolve(got[path]) : reject(new Error('Offline data missing: ' + path)));
        s.onerror = () => reject(new Error('Offline data file not found: ' + M.files[path]));
        document.head.appendChild(s);
      });
      waiting[path].then(null, () => { delete waiting[path]; });
    }
    return waiting[path];
  }
  async function body(f) {
    if (!f.b64) return f.data;
    if (realFetch) { try { return await (await realFetch('data:' + f.type + ';base64,' + f.data)).arrayBuffer(); } catch (e) { /* fall back */ } }
    const bin = atob(f.data), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  const json = v => new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } });

  window.fetch = async function (input, init) {
    const path = norm(input);
    if (Object.prototype.hasOwnProperty.call(M.lists, path)) return json(M.lists[path]);
    if (M.files[path]) {
      const f = await load(path);
      return new Response(await body(f), { status: 200, headers: { 'Content-Type': f.type } });
    }
    if (/^(data|blob):/.test(typeof input === 'string' ? input : (input && input.url) || '') && realFetch) return realFetch(input, init);
    return new Response('Not in this offline copy: ' + path, { status: 404, headers: { 'Content-Type': 'text/plain' } });
  };

  /* "./" means the folder on a web server; on disk it would open a file listing */
  document.addEventListener('click', e => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const h = a.getAttribute('href');
    if (h === './' || h.indexOf('./#') === 0 || h.indexOf('./?') === 0) { e.preventDefault(); location.href = 'index.html' + h.slice(2); }
  }, true);

  window.WirelensOffline = {
    init(m) { M = m; M.files = M.files || {}; M.lists = M.lists || {}; },
    add(path, type, data, b64) { got[path] = { type: type, data: data, b64: !!b64 }; },
    info() { return { made: M.made, title: M.title, racks: Object.values(M.lists).reduce((n, l) => n + l.length, 0) }; },
  };
  document.documentElement.classList.add('offline');
  addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('div');
    b.className = 'offline-badge';
    b.title = 'This copy runs from your computer without internet. Racks changed after ' + (M.made || 'it was made') + ' are not in it: download a new copy when you are back online.';
    b.textContent = 'Offline copy · ' + (M.made || '');
    document.body.appendChild(b);
  });
})();
