/* Project data check used by the data repo's CI/CD:  node tests/check-data.test.js */
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { checkData } = require('../tools/check-data.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('PASS  ' + name); };
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-data-')), dir = path.join(top, 'projects');
const put = (f, v) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const good = () => { fs.rmSync(dir, { recursive: true, force: true });
  put('racks.local.json', [{ id: 'px-1', label: 'PX', url: 'projects/px/cad/px-1.json' }]);
  put('px/cad/px-1.json', { parts: [{ id: 'SSC1' }], model: { url: 'projects/px/cad/px-1.glb' } }); put('px/cad/px-1.glb', 'glTF....'); };
const says = re => { const r = checkData(dir); assert.ok(r.bad.some(b => re.test(b)), JSON.stringify(r.bad)); };
try {
  ok('complete data passes', () => { good(); assert.deepStrictEqual(checkData(dir), { racks: 1, bad: [] }); });
  ok('missing rack file, model or list is found', () => { good(); fs.rmSync(path.join(dir, 'px/cad/px-1.glb')); says(/model missing/);
    fs.rmSync(path.join(dir, 'px/cad/px-1.json')); says(/file missing/); fs.rmSync(path.join(dir, 'racks.local.json')); says(/racks\.local\.json/); });
  ok('broken JSON, empty rack and a fake GLB are found', () => { good(); put('px/cad/px-1.glb', 'version https://git-lfs'); says(/not a GLB/);
    put('px/cad/px-1.json', '{'); says(/px-1: /); put('px/cad/px-1.json', { parts: [] }); says(/no parts/); });
  ok('urls outside projects/ and source files are refused', () => { good(); put('px/drawing.pdf', 'x'); says(/not site data/);
    put('racks.local.json', [{ id: 'a', url: 'projects/../../x.json' }]); says(/outside/); });
  console.log('\nData check tests passed: ' + n);
} finally { fs.rmSync(top, { recursive: true, force: true }); }
