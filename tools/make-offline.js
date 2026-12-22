#!/usr/bin/env node
/* Wirelens offline copy: a zip the user unpacks and opens by double-clicking index.html, with no internet and no server.
 *
 *   node tools/make-offline.js --out <file.zip> [--project "<project name>"] [--lists a.json,b.json]
 *   node tools/make-offline.js --dir <folder>      one zip per project + one with everything + offline.json (download list)
 *
 * Rack lists default to projects/racks.local.json (if present) + assets/guide/racks.json. A project name is the
 * "project" of an entry (as on the home page). Build-time packages: `npm install` in tools/offline (three.js, esbuild).
 * How the copy works without a server: see tools/offline/runtime.js.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const R = require('../js/racks.js');

const ROOT = path.join(__dirname, '..');
const DEFAULT_LISTS = ['projects/racks.local.json', 'assets/guide/racks.json'];

/* ---------- rack selection ---------- */
function readLists(lists) {
  const out = {};
  for (const l of lists) { const f = path.join(ROOT, l); out[l] = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; }
  return out;
}
const rackUrl = e => e.url || 'assets/guide/' + e.id + '.json';
const projectsOf = lists => [...new Set(Object.values(lists).flat().map(e => R.rackInfo(e).project))];

/* the files one pack needs: each rack JSON plus every .glb / .json path written in it that exists */
function dataFiles(lists) {
  const files = new Set();
  for (const e of Object.values(lists).flat()) {
    const u = rackUrl(e), f = path.join(ROOT, u);
    if (!fs.existsSync(f)) throw new Error('Rack file missing: ' + u + ' (' + e.id + ')');
    files.add(u);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/"([^"\\]+\.(?:glb|json))"/g))
      if (fs.existsSync(path.join(ROOT, m[1]))) files.add(m[1]);
  }
  return [...files];
}
function filterLists(lists, project) {
  const out = {};
  for (const [k, v] of Object.entries(lists)) out[k] = project ? v.filter(e => R.rackInfo(e).project === project) : v;
  return out;
}

/* ---------- viewer bundle (three.js inside, classic script) ---------- */
let BUNDLE = null;
async function bundle() {
  if (BUNDLE) return BUNDLE;
  const mods = path.join(__dirname, 'offline', 'node_modules');
  if (!fs.existsSync(path.join(mods, 'esbuild')) || !fs.existsSync(path.join(mods, 'three')))
    throw new Error('Run `npm install` in tools/offline first (three.js + esbuild).');
  const want = /lib\/three-([\d.]+)\//.exec(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
  const have = require(path.join(mods, 'three', 'package.json')).version;
  if (!want) throw new Error('No three.js version in the importmap of index.html');
  if (want[1] !== have) throw new Error('index.html uses three ' + want[1] + ', tools/offline has ' + have + ': update tools/offline/package.json');
  const r = await require(path.join(mods, 'esbuild')).build({
    entryPoints: [path.join(ROOT, 'js', 'guide3d.js')], bundle: true, format: 'iife', minify: true, write: false,
    nodePaths: [mods], logLevel: 'warning', legalComments: 'eof',
  });
  return (BUNDLE = r.outputFiles[0].text);
}

/* ---------- index.html for the pack ---------- */
function offlineHtml() {
  let h = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const n0 = h.length;
  h = h.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '');
  h = h.replace(/<link rel="modulepreload"[^>]*>\s*/g, '');
  h = h.replace(/<script[^>]*src="js\/admin\.js[^"]*"><\/script>\s*/, '');
  h = h.replace(/<script type="module" src="js\/guide3d\.js[^"]*"><\/script>/, '<script src="lib/wirelens.js"></script>');
  h = h.replace(/<script src="js\/racks\.js[^"]*"><\/script>/, '<script src="lib/offline.js"></script>\n<script src="data/manifest.js"></script>\n<script src="js/racks.js"></script>');
  h = h.replace(/(<script src="js\/guide-data\.js)[^"]*"/, '$1"');
  if (h.length === n0 || !h.includes('lib/wirelens.js') || !h.includes('lib/offline.js') || /importmap/.test(h))
    throw new Error('index.html script tags changed: update offlineHtml() in tools/make-offline.js');
  return h;
}

/* ---------- zip (deflate, no packages) ---------- */
let CRC_T = null;
function crc32(buf) {                  /* zlib.crc32 needs Node 22.2+; CI runs Node 20 */
  if (zlib.crc32) return zlib.crc32(buf);
  if (!CRC_T) { CRC_T = new Int32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[i] = c; } }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function zip(entries) {
  const parts = [], central = [];
  let off = 0;
  const t = new Date(), dosTime = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
  const dosDate = ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
  for (const [name, data] of entries) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const comp = zlib.deflateRawSync(buf, { level: 9 }), crc = crc32(buf), nm = Buffer.from(name, 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(buf.length, 22); h.writeUInt16LE(nm.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20);
    c.writeUInt32LE(buf.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nm, comp); central.push(c, nm);
    off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

const README = (title, made, racks) => `Wirelens offline copy: ${title}
Made ${made}. ${racks} rack(s).

1. Unpack this zip (right-click > Extract All). Do not open index.html from inside the zip.
2. Double-click index.html. It opens in your web browser (Edge, Chrome or Firefox) and needs no internet.
3. Racks changed after ${made} are not in this copy. Download a new copy when you are back online.

CONFIDENTIAL: customer project data. Keep this copy on company devices and do not pass it on.
`.replace(/\n/g, '\r\n');

/* one pack: returns {buf, racks} */
async function makePack(lists, title, made) {
  const files = dataFiles(lists), racks = Object.values(lists).flat().length;
  if (!racks) throw new Error('No racks for ' + title);
  const top = 'Wirelens offline - ' + title.replace(/[^\w .()-]+/g, '_').trim() + '/';
  const E = [];
  const manifest = { made: made, title: title, files: {}, lists: lists };
  files.forEach((f, i) => {
    const s = 'data/' + i + '.js', bin = fs.readFileSync(path.join(ROOT, f)), isJson = f.endsWith('.json');
    manifest.files[f] = s;
    const payload = isJson ? JSON.stringify(bin.toString('utf8')) : '"' + bin.toString('base64') + '"';
    E.push([top + s, 'WirelensOffline.add(' + JSON.stringify(f) + ',' + JSON.stringify(isJson ? 'application/json' : 'model/gltf-binary') + ',' + payload + (isJson ? '' : ',1') + ');\n']);
  });
  E.unshift(
    [top + 'index.html', offlineHtml()],
    [top + 'README.txt', README(title, made, racks)],
    [top + 'lib/wirelens.js', await bundle()],
    [top + 'lib/offline.js', fs.readFileSync(path.join(__dirname, 'offline', 'runtime.js'))],
    [top + 'data/manifest.js', 'WirelensOffline.init(' + JSON.stringify(manifest) + ');\n'],
    [top + 'js/racks.js', fs.readFileSync(path.join(ROOT, 'js', 'racks.js'))],
    [top + 'js/guide-data.js', fs.readFileSync(path.join(ROOT, 'js', 'guide-data.js'))]);
  for (const a of fs.readdirSync(path.join(ROOT, 'assets'))) {
    if (/\.(png|ico|svg|jpg)$/i.test(a)) E.push([top + 'assets/' + a, fs.readFileSync(path.join(ROOT, 'assets', a))]);
  }
  return { buf: zip(E), racks: racks, files: files.length };
}

const slug = s => s.replace(/\(.*?\)/g, '').trim().replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'project';

async function main(argv) {
  const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const lists = readLists((arg('--lists') || DEFAULT_LISTS.join(',')).split(','));
  const made = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  if (arg('--dir')) {
    const dir = path.resolve(arg('--dir'));
    fs.mkdirSync(dir, { recursive: true });
    const index = [];
    const write = async (project, title, file) => {
      const p = await makePack(filterLists(lists, project), title, made);
      fs.writeFileSync(path.join(dir, file), p.buf);
      index.push({ project: project || '*', file: file, bytes: p.buf.length, racks: p.racks, made: made });
      console.log(file, (p.buf.length / 1048576).toFixed(1) + ' MB', p.racks + ' racks', p.files + ' data files');
    };
    await write(null, 'All projects', 'Wirelens-offline-all.zip');
    for (const pr of projectsOf(lists)) await write(pr, pr, 'Wirelens-offline-' + slug(pr) + '.zip');
    fs.writeFileSync(path.join(dir, 'offline.json'), JSON.stringify(index, null, 1));
    return index;
  }
  const out = arg('--out');
  if (!out) { console.error('usage: node tools/make-offline.js --out <file.zip> [--project "<name>"] | --dir <folder>'); process.exit(2); }
  const pr = arg('--project');
  const p = await makePack(filterLists(lists, pr), pr || 'All projects', made);
  fs.writeFileSync(out, p.buf);
  console.log(out, (p.buf.length / 1048576).toFixed(1) + ' MB', p.racks + ' racks', p.files + ' data files');
  return p;
}

module.exports = { zip, crc32, offlineHtml, dataFiles, filterLists, readLists, projectsOf, makePack, slug };
if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
