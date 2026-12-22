#!/usr/bin/env node
/* Shrink rack models without touching their detail:  node tools/shrink-glb.js [--check] <file.glb> [...]
 *
 * Writes each GLB back in place with meshopt compression (EXT_meshopt_compression, read by js/guide3d.js). Same triangles,
 * same nodes, names, colours and materials; positions keep better than 0.05 mm on a 10 m rack, normals about 1 degree.
 * Files that are already compressed are left alone. Run it after every step-to-guide.py build (about 5x smaller).
 * --check only reports. Build-time package: `npm install` in tools/offline (meshoptimizer).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const EXT = 'EXT_meshopt_compression';
const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readGlb(buf) {
  if (buf.toString('latin1', 0, 4) !== 'glTF') throw new Error('not a GLB file');
  const n = buf.readUInt32LE(12), json = JSON.parse(buf.toString('utf8', 20, 20 + n));
  const at = 20 + n;
  return { json, bin: at < buf.length ? buf.subarray(at + 8, at + 8 + buf.readUInt32LE(at)) : Buffer.alloc(0) };
}
function writeGlb(json, bin) {
  const pad = (b, c) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, c)]);
  const j = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20), b = pad(bin, 0), h = Buffer.alloc(20), h2 = Buffer.alloc(8);
  h.write('glTF', 0, 'latin1'); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + b.length, 8); h.writeUInt32LE(j.length, 12); h.write('JSON', 16, 'latin1');
  h2.writeUInt32LE(b.length, 0); h2.write('BIN\0', 4, 'latin1');
  return Buffer.concat([h, j, h2, b]);
}
/* tightly packed copy of an accessor */
function readAccessor(json, bin, i) {
  const a = json.accessors[i], v = json.bufferViews[a.bufferView], T = COMP[a.componentType], k = NUM[a.type], size = k * T.BYTES_PER_ELEMENT;
  if (a.sparse || !v) throw new Error('unsupported accessor');
  const out = new Uint8Array(a.count * size), at = (v.byteOffset || 0) + (a.byteOffset || 0), step = v.byteStride || size;
  for (let n = 0; n < a.count; n++) out.set(bin.subarray(at + n * step, at + n * step + size), n * size);
  return new T(out.buffer);
}

async function shrink(buf) {
  const { MeshoptEncoder: E } = await import('file:///' + path.join(__dirname, 'offline', 'node_modules', 'meshoptimizer', 'meshopt_encoder.js').replace(/\\/g, '/'));
  await E.ready;
  const { json, bin } = readGlb(buf);
  if ((json.extensionsUsed || []).includes(EXT)) return null;
  if ((json.images || []).some(i => i.bufferView != null) || (json.animations || []).length || (json.skins || []).length) throw new Error('images, animations and skins are not supported');
  const prims = json.meshes.flatMap(m => m.primitives), uses = new Map(), data = json.accessors.map((_, i) => readAccessor(json, bin, i));
  for (const p of prims) for (const i of [p.indices, ...Object.values(p.attributes)]) if (i != null) uses.set(i, (uses.get(i) || 0) + 1);
  const kind = new Map();
  for (const p of prims) {
    if ((p.mode != null && p.mode !== 4) || p.targets) throw new Error('only plain triangle meshes are supported');
    for (const [k, i] of Object.entries(p.attributes)) kind.set(i, k);
    if (p.indices == null) continue;
    kind.set(p.indices, 'index');
    const ids = [p.indices, ...Object.values(p.attributes)];
    if (ids.some(i => uses.get(i) > 1)) continue;                 /* shared data: keep its order */
    /* same triangles in an order that packs and draws better */
    const idx = Uint32Array.from(data[p.indices]), [map, unique] = E.reorderMesh(idx, true, true);
    data[p.indices] = idx; json.accessors[p.indices].componentType = 5125;
    for (const i of Object.values(p.attributes)) {
      const k = NUM[json.accessors[i].type], src = data[i], dst = new src.constructor(unique * k);
      for (let v = 0; v < map.length; v++) if (map[v] !== 0xffffffff) for (let c = 0; c < k; c++) dst[map[v] * k + c] = src[v * k + c];
      data[i] = dst; json.accessors[i].count = unique;
    }
  }
  const views = [], chunks = []; let off = 0, raw = 0;
  json.accessors.forEach((a, i) => {
    let d = data[i], k = NUM[a.type], size = k * d.BYTES_PER_ELEMENT, stride = size, mode = 'ATTRIBUTES', filter = 'NONE';
    const what = kind.get(i), count = a.count;
    let bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    if (what === 'index') mode = 'TRIANGLES';
    else if (what === 'POSITION' && a.componentType === 5126) {
      bytes = E.encodeFilterExp(d, count, stride, 18, 'SharedVector'); filter = 'EXPONENTIAL';
    } else if (what === 'NORMAL' && a.componentType === 5126) {
      const four = new Float32Array(count * 4);
      for (let v = 0; v < count; v++) { const l = Math.hypot(d[v * 3], d[v * 3 + 1], d[v * 3 + 2]) || 1; for (let c = 0; c < 3; c++) four[v * 4 + c] = d[v * 3 + c] / l; }
      stride = 4; bytes = E.encodeFilterOct(four, count, stride, 8); filter = 'OCTAHEDRAL'; a.componentType = 5120; a.normalized = true;
    } else if (stride % 4) throw new Error('attribute ' + what + ' is not 4-byte aligned');
    const enc = E.encodeGltfBuffer(bytes, count, mode === 'TRIANGLES' ? size : stride, mode, 0);
    views.push(Object.assign({ buffer: 1, byteOffset: raw, byteLength: count * stride }, mode === 'ATTRIBUTES' ? { byteStride: stride, target: 34962 } : { target: 34963 }, {
      extensions: { [EXT]: Object.assign({ buffer: 0, byteOffset: off, byteLength: enc.length, byteStride: stride, count, mode }, filter !== 'NONE' ? { filter } : {}) } }));
    a.bufferView = i; delete a.byteOffset;
    chunks.push(Buffer.from(enc), Buffer.alloc((4 - enc.length % 4) % 4)); off += enc.length + (4 - enc.length % 4) % 4;
    raw += count * stride; raw += (4 - raw % 4) % 4;
  });
  json.bufferViews = views;
  json.buffers = [{ byteLength: off }, { byteLength: raw, extensions: { [EXT]: { fallback: true } } }];
  for (const key of ['extensionsUsed', 'extensionsRequired']) json[key] = [...new Set([...(json[key] || []), EXT, 'KHR_mesh_quantization'])];
  /* the filter moves points by a hair: keep the bounds true */
  const out = writeGlb(json, Buffer.concat(chunks)), back = await decode(out);
  for (const p of prims) {
    const a = json.accessors[p.attributes.POSITION], d = back.data[p.attributes.POSITION];
    a.min = [Infinity, Infinity, Infinity]; a.max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < a.count; v++) for (let c = 0; c < 3; c++) { a.min[c] = Math.min(a.min[c], d[v * 3 + c]); a.max[c] = Math.max(a.max[c], d[v * 3 + c]); }
  }
  return writeGlb(json, Buffer.concat(chunks));
}

/* {json, data[accessor]} of a compressed or plain GLB: used by the check and the tests */
async function decode(buf) {
  const { json, bin } = readGlb(buf);
  if (!(json.extensionsUsed || []).includes(EXT)) return { json, data: json.accessors.map((_, i) => readAccessor(json, bin, i)) };
  const { MeshoptDecoder: D } = await import('file:///' + path.join(__dirname, 'offline', 'node_modules', 'meshoptimizer', 'meshopt_decoder.mjs').replace(/\\/g, '/'));
  await D.ready;
  const data = json.accessors.map(a => {
    const x = json.bufferViews[a.bufferView].extensions[EXT], out = new Uint8Array(x.count * x.byteStride);
    D.decodeGltfBuffer(out, x.count, x.byteStride, bin.subarray(x.byteOffset, x.byteOffset + x.byteLength), x.mode, x.filter || 'NONE');
    return new COMP[a.componentType](out.buffer);
  });
  return { json, data };
}

async function main(args) {
  const only = args.includes('--check'), files = args.filter(a => a !== '--check');
  if (!files.length) { console.error('usage: node tools/shrink-glb.js [--check] <file.glb> [...]'); process.exit(2); }
  for (const f of files) {
    const src = fs.readFileSync(f), out = await shrink(src), mb = b => (b.length / 1e6).toFixed(2) + ' MB';
    if (!out) { console.log(path.basename(f), 'already compressed', mb(src)); continue; }
    if (!only) { fs.writeFileSync(f + '.tmp', out); fs.renameSync(f + '.tmp', f); }
    console.log(path.basename(f), mb(src), '->', mb(out));
  }
}
module.exports = { shrink, decode, readGlb, writeGlb };
if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
