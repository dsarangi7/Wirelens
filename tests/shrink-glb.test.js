/* Model compression and the local 3D library:  node tests/shrink-glb.test.js
 * Compression needs `npm install` in tools/offline; without it those checks are skipped. */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { shrink, decode, readGlb, writeGlb } = require('../tools/shrink-glb.js');
const ROOT = path.join(__dirname, '..');
let n = 0; const ok = async (name, fn) => { await fn(); n++; console.log('PASS  ' + name); };

/* a wavy sheet with colours and normals, placed twice */
function sample(N) {
  const pos = [], nor = [], col = [], idx = [];
  for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) { pos.push(x * 6 / N, y * 2 / N, Math.sin(x / 3) * 0.1); nor.push(0, 0, 1); col.push(x % 256, y % 256, 90, 255); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const a = y * (N + 1) + x; idx.push(a, a + 1, a + N + 1, a + 1, a + N + 2, a + N + 1); }
  const parts = [Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(col), Buffer.from(new Uint32Array(idx).buffer)];
  let off = 0; const views = parts.map(b => { const v = { buffer: 0, byteOffset: off, byteLength: b.length }; off += b.length; return v; }), c = pos.length / 3;
  return writeGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: [{ name: 'duct_0_0', mesh: 0 }, { name: 'duct_0_1', mesh: 0, translation: [1, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3 }] }], buffers: [{ byteLength: off }], bufferViews: views,
    accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: c, min: [0, 0, -0.1], max: [6, 2, 0.1] }, { bufferView: 1, componentType: 5126, type: 'VEC3', count: c },
      { bufferView: 2, componentType: 5121, type: 'VEC4', count: c, normalized: true }, { bufferView: 3, componentType: 5125, type: 'SCALAR', count: idx.length }] }, Buffer.concat(parts));
}
/* every triangle as sorted "x,y,z,colour" corners, to 0.1 mm */
const tris = ({ json, data }) => { const p = json.meshes[0].primitives[0], P = data[p.attributes.POSITION], C = data[p.attributes.COLOR_0], I = data[p.indices], out = [];
  for (let t = 0; t < I.length; t += 3) out.push([0, 1, 2].map(k => { const i = I[t + k]; return [0, 1, 2].map(c => (P[i * 3 + c] + 1e-7).toFixed(3).replace('-0.000', '0.000')).join() + ':' + C.slice(i * 4, i * 4 + 4).join(); }).sort().join('|'));
  return out.sort(); };

(async () => {
  await ok('the page loads three.js from this site, and every file of it is there', () => {
    const h = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(h)[1]).imports;
    assert.ok(Object.values(map).every(u => u.startsWith('./js/lib/')), JSON.stringify(map));
    const src = fs.readFileSync(path.join(ROOT, 'js', 'guide3d.js'), 'utf8'), need = [map.three, ...[...src.matchAll(/from 'three\/addons\/([^']+)'/g)].map(m => map['three/addons/'] + m[1])];
    assert.ok(need.length >= 5); need.forEach(f => assert.ok(fs.existsSync(path.join(ROOT, f)), f));
    [...h.matchAll(/rel="modulepreload" href="([^"?]+)/g)].forEach(m => assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1]));
  });
  if (!fs.existsSync(path.join(ROOT, 'tools', 'offline', 'node_modules', 'meshoptimizer'))) console.log('SKIP  compression (run npm install in tools/offline)');
  else {
    const a = sample(60), b = await shrink(a);
    await ok('compressed model: much smaller, same triangles, colours, names and places', async () => {
      assert.ok(b.length < a.length / 3, a.length + ' -> ' + b.length);
      const x = await decode(a), y = await decode(b);
      assert.deepStrictEqual(tris(y), tris(x)); assert.deepStrictEqual(y.json.nodes, x.json.nodes);
      assert.ok(y.json.extensionsRequired.includes('EXT_meshopt_compression'));
    });
    await ok('a compressed model is left alone the second time', async () => assert.strictEqual(await shrink(b), null));
    await ok('the demo model is compressed', () => assert.ok(readGlb(fs.readFileSync(path.join(ROOT, 'assets/guide/s10195-r1.glb'))).json.extensionsUsed.includes('EXT_meshopt_compression')));
  }
  console.log('\nModel compression tests passed: ' + n);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
