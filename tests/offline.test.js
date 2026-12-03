/* Offline copy (tools/make-offline.js):  node tests/offline.test.js
 * The pack build needs `npm install` in tools/offline; without it those checks are skipped. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const vm = require('vm');
const O = require('../tools/make-offline.js');
const R = require('../js/racks.js');

let n = 0, skipped = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS  ' + name); };
const later = [];

/* minimal zip reader: central directory -> {name: Buffer} */
function unzip(buf) {
  const e = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const d0 = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(d0, d0 + csize), data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.strictEqual(O.crc32(data), crc, 'crc ' + name);
    out[name] = data;
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

ok('zip writer: entries read back with the right bytes and CRC (UTF-8 names)', () => {
  const big = Buffer.alloc(300000, 7);
  const z = unzip(O.zip([['a/index.html', '<p>hi</p>'], ['a/data/0.js', big], ['a/ü (x).txt', 'ok']]));
  assert.deepStrictEqual(Object.keys(z), ['a/index.html', 'a/data/0.js', 'a/ü (x).txt']);
  assert.strictEqual(z['a/index.html'].toString(), '<p>hi</p>');
  assert.ok(z['a/data/0.js'].equals(big));
});
ok('pack index.html: no CDN importmap, no admin script; offline runtime and manifest load before the app', () => {
  const h = O.offlineHtml(), src = [...h.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(src, ['lib/offline.js', 'data/manifest.js', 'js/racks.js', 'js/guide-data.js', 'lib/wirelens.js']);
  assert.ok(!/importmap|cdn\.jsdelivr|type="module"/.test(h));
});
ok('home page download link: per project and for everything, hidden without a pack', () => {
  const packs = [{ project: '*', file: 'Wirelens-offline-all.zip', bytes: 3 * 1048576, racks: 2, made: '2026-12-03 08:00 UTC' }];
  assert.ok(/href="projects\/Wirelens-offline-all\.zip" download/.test(R.offlineLink(packs, '*')));
  assert.ok(/3\.0 MB · 2 racks/.test(R.offlineLink(packs, '*')));
  assert.strictEqual(R.offlineLink(packs, 'Other'), '');
  assert.strictEqual(R.offlineLink([], '*'), '');
});

/* runtime: fetch answers from the data scripts, by path relative to index.html */
later.push(async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'offline', 'runtime.js'), 'utf8');
  const scripts = {}, head = { appendChild(s) { setTimeout(() => { try { vm.runInContext(scripts[s.src], ctx); s.onload(); } catch (e) { s.onerror(e); } }, 0); } };
  const ctx = vm.createContext({
    location: { href: 'file:///C:/x/Wirelens%20offline/index.html?rack=r1#a' }, URL, Response, JSON, atob, setTimeout, Uint8Array, Object, Promise,
    document: { createElement: () => ({}), head: head, addEventListener() {}, documentElement: { classList: { add() {} } } },
    addEventListener() {},
  });
  ctx.window = ctx;
  vm.runInContext(src, ctx);
  scripts['data/0.js'] = 'WirelensOffline.add("assets/guide/r1.json","application/json",' + JSON.stringify(JSON.stringify({ id: 'r1' })) + ');';
  scripts['data/1.js'] = 'WirelensOffline.add("assets/guide/r1.glb","model/gltf-binary","' + Buffer.from([1, 2, 3, 250]).toString('base64') + '",1);';
  vm.runInContext('WirelensOffline.init(' + JSON.stringify({ made: 'm', files: { 'assets/guide/r1.json': 'data/0.js', 'assets/guide/r1.glb': 'data/1.js' }, lists: { 'assets/guide/racks.json': [{ id: 'r1' }] } }) + ')', ctx);
  const f = ctx.window.fetch;
  assert.deepStrictEqual(await (await f('assets/guide/racks.json', { cache: 'no-cache' })).json(), [{ id: 'r1' }]);
  assert.deepStrictEqual(await (await f('assets/guide/r1.json')).json(), { id: 'r1' });
  assert.deepStrictEqual([...new Uint8Array(await (await f({ url: 'file:///C:/x/Wirelens%20offline/assets/guide/r1.glb' })).arrayBuffer())], [1, 2, 3, 250]);
  assert.strictEqual((await f('admin-api/me')).status, 404);
  n++; console.log('PASS  runtime: fetch serves lists, JSON and binary models from the data scripts; anything else is 404');
});

/* a real pack of the public demo racks */
later.push(async () => {
  if (!fs.existsSync(path.join(__dirname, '..', 'tools', 'offline', 'node_modules', 'esbuild'))) { skipped++; console.log('SKIP  demo pack (run npm install in tools/offline)'); return; }
  const lists = O.readLists(['assets/guide/racks.json']);
  const p = await O.makePack(lists, 'Demo', '2026-12-03 08:00 UTC');
  const z = unzip(p.buf), top = 'Wirelens offline - Demo/';
  for (const f of ['index.html', 'README.txt', 'lib/wirelens.js', 'lib/offline.js', 'data/manifest.js', 'js/racks.js', 'js/guide-data.js', 'assets/ayk-energy-logo.png'])
    assert.ok(z[top + f], f);
  const m = JSON.parse(/WirelensOffline\.init\((.*)\);\s*$/s.exec(z[top + 'data/manifest.js'].toString())[1]);
  for (const e of lists['assets/guide/racks.json']) assert.ok(m.files['assets/guide/' + e.id + '.json'], e.id);
  assert.ok(Object.keys(m.files).some(f => f.endsWith('.glb')), 'models included');
  for (const [f, s] of Object.entries(m.files)) assert.ok(z[top + s].toString().startsWith('WirelensOffline.add(' + JSON.stringify(f)), f);
  assert.ok(!/from\s*["']three/.test(z[top + 'lib/wirelens.js'].toString()), 'three.js bundled in');
  n++; console.log('PASS  demo pack: app, bundle, runtime, manifest and one data script per rack file');
});

(async () => {
  for (const t of later) await t();
  console.log('\nOffline tests passed: ' + n + (skipped ? ' (skipped ' + skipped + ')' : ''));
})().catch(e => { console.error('FAILED', e); process.exit(1); });
