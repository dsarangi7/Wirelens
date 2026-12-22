/* Check a project data folder (projects/) before it goes live:  node tools/check-data.js <projects folder>
 * Every rack in racks.local.json must have its file, the file must be a readable rack, its 3D model and device templates
 * must be there, and nothing outside the site's data (sources, drawings, keys) may be in the folder. */
'use strict';
const fs = require('fs');
const path = require('path');

function checkData(dir) {
  const bad = [], root = path.resolve(dir, '..');
  let list;
  try { list = JSON.parse(fs.readFileSync(path.join(dir, 'racks.local.json'), 'utf8')); }
  catch (e) { return { racks: 0, bad: ['racks.local.json: ' + e.message] }; }
  if (!Array.isArray(list) || !list.length) return { racks: 0, bad: ['racks.local.json: no racks'] };
  const seen = new Set();
  /* url relative to the site root; must stay inside the projects folder */
  const inside = u => { const p = path.resolve(root, String(u)); return p.startsWith(path.resolve(dir) + path.sep) ? p : null; };
  const model = (id, url, from) => {
    if (typeof url !== 'string') return;
    const p = path.resolve(path.dirname(from), url), q = /^(projects|assets)\//.test(url) ? path.resolve(root, url) : p;
    if (url.startsWith('assets/')) return;                                   /* in the code repo */
    if (!fs.existsSync(q) && !fs.existsSync(p)) return bad.push(id + ': model missing: ' + url);
    const f = fs.existsSync(q) ? q : p, b = Buffer.alloc(4), h = fs.openSync(f, 'r');
    fs.readSync(h, b, 0, 4, 0); fs.closeSync(h);
    if (b.toString('latin1') !== 'glTF') bad.push(id + ': not a GLB file: ' + url);
  };
  for (const r of list) {
    if (!r.id || !r.url) { bad.push('entry without id or url: ' + JSON.stringify(r).slice(0, 80)); continue; }
    if (seen.has(r.id)) bad.push(r.id + ': listed twice'); seen.add(r.id);
    const f = inside(r.url);
    if (!f) { bad.push(r.id + ': url is outside projects/'); continue; }
    if (!fs.existsSync(f)) { bad.push(r.id + ': file missing: ' + r.url); continue; }
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { bad.push(r.id + ': ' + e.message); continue; }
    if (!Array.isArray(j.parts) || !j.parts.length) bad.push(r.id + ': no parts');
    if (j.model) model(r.id, j.model.url, f);
    for (const m of j.models || []) model(r.id, m && m.url, f);
    for (const t of Object.values(j.templates || {})) model(r.id, typeof t === 'string' ? t : t && t.url, f);
  }
  const allowed = /\.(json|glb|js|zip)$/i;
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (!allowed.test(e.name)) bad.push('not site data: ' + path.relative(dir, p)); } })(dir);
  return { racks: list.length, bad };
}

if (require.main === module) {
  if (!process.argv[2]) { console.error('usage: node tools/check-data.js <projects folder>'); process.exit(2); }
  const r = checkData(process.argv[2]);
  r.bad.forEach(b => console.error('  ! ' + b));
  console.log(r.bad.length ? 'NOT OK: ' + r.bad.length + ' problem(s)' : 'OK: ' + r.racks + ' racks complete');
  process.exit(r.bad.length ? 1 : 0);
}
module.exports = { checkData };
