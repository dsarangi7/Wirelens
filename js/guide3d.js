/* 3D wiring guide: renders the rack from assets/guide/<rack>.json, the rear
 * channels from the technote rules and every cable from guide-data.js, and
 * plays a chosen cable's route step by step.
 * Depends on js/guide-data.js (classic script, loaded first) and three.js. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { finish, placement } from './finish.js';

let ready = false, framePending = false, redraw = true;
/* invalidate(): the rack, the camera or a label changed, draw it all. tick(): only the lights on the cables move. */
function invalidate() { redraw = true; tick(); }
function tick() {
  if (!ready || framePending) return;
  framePending = true;
  requestAnimationFrame(loop);
}

const MM = 0.001;
const RACK = new URLSearchParams(location.search).get('rack');   /* none: home dashboard (js/racks.js) */
let G = GUIDE_GEOM, SIDE = -1;     /* rack geometry and panel end (-1 left, +1 right, seen from the front) */
const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = { rack: null, cables: [], routes: new Map(), sel: null, step: 0, playing: false, cats: new Set(Object.keys(GUIDE_CATS)), query: '',
  group: null, back: null, kitScope: 'front', kitBy: 'type', showTags: true };
try { const v = localStorage.getItem('wirelens.kitScope'); if (['front', 'rear', 'all'].includes(v)) state.kitScope = v;
  if (localStorage.getItem('wirelens.kitBy') === 'number') state.kitBy = 'number'; if (localStorage.getItem('wirelens.tags') === '0') state.showTags = false; } catch (e) { /* no storage */ }
const cableMeshes = new Map();   /* id -> [{mesh, leg}] */
const portMeshes = [];
const pickables = [];

/* ---------------- scene ---------------- */
const host = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.94;
/* no graphics card in use (acceleration switched off in the browser, some remote desktops): one frame takes seconds */
const noGpu = (() => {
  const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|basic render|llvmpipe|software/i.test(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
})();
renderer.setPixelRatio(noGpu ? 0.75 : Math.min(devicePixelRatio, 2));
if ($('noGpu')) { $('noGpu').hidden = !noGpu; $('noGpu').querySelector('button').onclick = () => { $('noGpu').hidden = true; }; }
renderer.setClearColor(0x000000, 0);
host.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.domElement.style.position = 'absolute';
labels.domElement.style.inset = '0';
labels.domElement.style.pointerEvents = 'none';
/* The moving lights have their own layer: the rack is not drawn again for them, so they run smoothly on any PC. */
const lightLayer = document.createElement('canvas'), pen = lightLayer.getContext('2d'), lightScale = Math.min(devicePixelRatio, 2);
lightLayer.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
host.appendChild(lightLayer);
host.appendChild(labels.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
room.dispose();
pmrem.dispose();
/* same light and backdrop as Rack Studio, so a rack looks the same in both tools (backdrop: #view in index.html) */
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a96a3, 0.9));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.6); keyLight.position.set(4, 6, 8); scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xe7efff, 1.35); fillLight.position.set(-4, 5, -8); scene.add(fillLight);
const floor = new THREE.GridHelper(40, 80, 0xb9c3ce, 0xd9dee5);
floor.material.transparent = true; floor.material.opacity = 0.18; floor.material.depthWrite = false; floor.position.y = -0.002; scene.add(floor);

const camera = new THREE.PerspectiveCamera(40, 1, 0.02, 100);
const controls = new OrbitControls(camera, renderer.domElement);
controls.addEventListener('change', invalidate);
controls.enableDamping = true;
controls.dampingFactor = 0.08;

function resize() {
  invalidate();
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h); labels.setSize(w, h);
  lightLayer.width = Math.round(w * lightScale); lightLayer.height = Math.round(h * lightScale);
  camera.aspect = w / Math.max(h, 1);
  /* keep the subject clear of the info card (desktop: card on the right) */
  const card = document.getElementById('card');
  const open = card && !card.hidden, phone = innerWidth <= 900;
  const shift = open && !phone ? Math.min(card.offsetWidth + 28, w * 0.45) / 2 : 0;
  const lift = open && phone ? Math.min(card.offsetHeight, h * 0.5) / 2 : 0;   /* phone: card is a bottom sheet */
  if (shift || lift) camera.setViewOffset(w, h, shift, lift, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);

const v3 = (p) => new THREE.Vector3(p[0] * MM, p[1] * MM, p[2] * MM);

/* ---------------- rack geometry ---------------- */
const MAT = {
  module: new THREE.MeshStandardMaterial({ color: 0x44454a, metalness: 0.16, roughness: 0.64 }),
  ssc: new THREE.MeshStandardMaterial({ color: 0xefeff1, metalness: 0.16, roughness: 0.64 }),
  msm: new THREE.MeshStandardMaterial({ color: 0xefeff1, metalness: 0.16, roughness: 0.64 }),
  acdp: new THREE.MeshStandardMaterial({ color: 0xefeff1, metalness: 0.16, roughness: 0.64 }),
  jb: new THREE.MeshStandardMaterial({ color: 0xefeff1, metalness: 0.16, roughness: 0.64 }),
  frame: new THREE.MeshStandardMaterial({ color: 0x9c9ea5, metalness: 0.16, roughness: 0.64 }),
  bracket: new THREE.MeshStandardMaterial({ color: 0xc6c4c1, metalness: 0.16, roughness: 0.64 }),
  panel: new THREE.MeshStandardMaterial({ color: 0xc6c1bc, metalness: 0.16, roughness: 0.64, side: THREE.DoubleSide }),
  holder: new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.6 }),
  conn: new THREE.MeshStandardMaterial({ color: 0x111418, roughness: 0.5 }),
};
/* Simplified geometry (boxes from the DXF + generated rear hardware) lives in
 * `simple`; the real SolidWorks model, when the rack has one, in `cad`. */
const simple = new THREE.Group(); scene.add(simple);
/* panel holder: a saddle, closed on the outside (side = +1 / -1), the connector stands inside it */
const clip = (x, y, z, side) => { const m = new THREE.Mesh(new THREE.TorusGeometry(0.0178, 0.003, 8, 18, Math.PI), MAT.holder); m.rotation.set(Math.PI / 2, 0, side > 0 ? -Math.PI / 2 : Math.PI / 2); m.scale.z = 3; m.position.set(x, y, z); return m; };
const cad = new THREE.Group(); cad.visible = false; scene.add(cad);
const PICK_MAT = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true, opacity: 0 });
const box = (w, h, d, mat, x, y, z, parent) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); (parent || simple).add(m); return m; };

/* models are meshopt-compressed (tools/shrink-glb.js); plain GLB files load too */
const glbLoader = () => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
/* Repeated parts (one geometry placed many times) -> one instanced draw each: far fewer draws on big racks. */
function batchCopies(root) {
  root.updateMatrixWorld(true);
  const groups = new Map(), inv = root.matrixWorld.clone().invert();
  root.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.children.length) return;
    const k = layerOf(o) + '|' + o.geometry.uuid + '|' + o.material.uuid;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  });
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const at = list.map(o => inv.clone().multiply(o.matrixWorld));
    if (at.some(m => m.determinant() < 0)) continue;          /* mirrored copies keep their own draw */
    const m = new THREE.InstancedMesh(list[0].geometry, list[0].material, list.length);
    m.name = layerOf(list[0]);
    at.forEach((x, i) => m.setMatrixAt(i, x));
    m.computeBoundingSphere();
    list.forEach(o => o.removeFromParent());
    root.add(m);
  }
}
/* 'duct', 'duct_3', 'duct_2_14', 'duct_base' -> 'duct' */
const layerOf = o => (o.name || (o.parent && o.parent.name) || '').replace(/_(?:base|part\d+|[0-9_]+)$/, '');
/* Download progress over all models of the page (percent when the server tells the size, else megabytes) */
const cadLoads = new Map();
function cadProgress(url, ev) {
  cadLoads.set(url, ev);
  const all = [...cadLoads.values()], got = all.reduce((a, e) => a + e.loaded, 0), size = all.every(e => e.total) ? all.reduce((a, e) => a + e.total, 0) : 0;
  $('cadBtn').textContent = size && got >= size ? 'CAD model: preparing…' : 'CAD model: ' + (size ? Math.round(got / size * 100) + '%' : (got / 1e6).toFixed(1) + ' MB');
}

/* Downloads a model. three.js' own loader waits forever when the connection drops half-way, so this one notices a cut or a
   20 s silence, tries twice more, then fails with the reason. */
async function getModel(url) {
  for (let turn = 1; ; turn++) {
    const stop = new AbortController(); let quiet;
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => stop.abort(), 20000); };
    try {
      alive();
      const res = await fetch(url, { signal: stop.signal });
      if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { why: res.status === 404 ? 'not on the server' : 'server error ' + res.status, final: res.status < 500 });
      const total = res.headers.get('Content-Encoding') ? 0 : Number(res.headers.get('Content-Length')) || 0;
      if (!res.body) return await res.arrayBuffer();
      const reader = res.body.getReader(), parts = []; let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive(); parts.push(value); loaded += value.length; cadProgress(url, { loaded, total });
      }
      return await new Blob(parts).arrayBuffer();
    } catch (err) {
      if (err.final || turn === 3) throw Object.assign(err, { why: err.why || 'connection lost' });
      cadLoads.delete(url); $('cadBtn').textContent = 'CAD model: trying again…';
      await new Promise(r => setTimeout(r, turn * 1000));
    } finally { clearTimeout(quiet); }
  }
}
/* A model that did not load: the button says why, a click tries again */
const cadFailed = [];
function showCadFailure() {
  const btn = $('cadBtn'), f = cadFailed[0]; if (!f) return;
  btn.disabled = false; btn.classList.remove('on');
  btn.textContent = 'CAD model: ' + f.why + ' · try again';
  btn.title = cadFailed.map(x => x.rack.model.url.split('/').pop() + ': ' + x.why).join('\n');
}
function retryCad() {
  const again = cadFailed.splice(0); $('cadBtn').title = '';
  return Promise.all(again.map(f => loadCad(f.rack))).then(showCadFailure);
}

/* Loads rack.model, or every entry of rack.models ({url, matrix: 16 numbers, column-major, model units -> guide metres}). */
function loadCad(rack) {
  if (rack.models) return Promise.all(rack.models.map(m => loadCad({ model: m }))).then(r => r.every(Boolean));
  if (!rack.model) return Promise.resolve(false);
  const btn = document.getElementById('cadBtn');
  btn.hidden = false; btn.disabled = true; btn.textContent = 'CAD model: loading…';
  return getModel(rack.model.url).then(data => glbLoader().parseAsync(data, '')).then(gltf => {
    const root = gltf.scene;
    batchCopies(root);
    root.matrixAutoUpdate = false;
    root.matrix.fromArray(rack.model.matrix);
    const shared = new Map();
    root.traverse(o => {
      if (!o.isMesh) return;
      const layer = layerOf(o);
      const src = Array.isArray(o.material) ? o.material[0] : o.material;
      const base = CAD_OPACITY[layer] != null && !slim(o) ? CAD_OPACITY[layer] : 1;
      const key = [layer, base, src.color.getHex(), src.map?.uuid, !!o.geometry.attributes.color].join('|');
      if (!shared.has(key)) {          /* one material per look, not per part: fewer switches while drawing */
        const m = surface(o, layer, src);
        m.userData.base = base; m.forceSinglePass = true;
        shared.set(key, m); cadMats.push(m); fade(m, base);
      }
      o.material = shared.get(key);
    });
    cad.add(root);
    applyHighlight();
    btn.disabled = false;
    setCad(true);
    return true;
  }).catch(err => { cadFailed.push({ rack, why: err.why || 'file not readable' }); console.warn(rack.model.url, err); return false; });
}
const CAD_OPACITY = { duct: 0.12 };      /* rear cooling ducts see-through: the rear channels stay visible */
/* fittings and pipes hide nothing, so they stay solid: under 100 mm in their second-largest direction */
const slim = o => {
  const m = new THREE.Matrix4(); if (o.isInstancedMesh) o.getMatrixAt(0, m);
  o.geometry.computeBoundingBox();
  const s = o.geometry.boundingBox.getSize(new THREE.Vector3()).multiply(new THREE.Vector3().setFromMatrixScale(o.isInstancedMesh ? m : o.matrixWorld));
  return s.toArray().sort((a, b) => a - b)[1] < 0.1;
};
const cadMats = [];
/* solid parts are drawn as opaque: see-through + two-sided would draw every part twice */
function fade(m, opacity) {
  const t = opacity < 1;
  if (m.transparent !== t) { m.transparent = t; m.needsUpdate = true; }
  m.opacity = opacity; m.depthWrite = opacity > 0.5;
}
/* With a cable selected the CAD model fades so the whole route shows. */
function cadGhost(on) {
  for (const m of cadMats) {
    fade(m, on ? Math.min(m.userData.base, 0.09) : m.userData.base);
  }
}
function setCad(on) {
  invalidate();
  cad.visible = on; simple.visible = !on;
  const btn = document.getElementById('cadBtn');
  btn.textContent = on ? 'CAD model' : 'Simplified';
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
}

/* the model carries its own colours (tools/step-to-guide.py: real finishes by part name) */
function surface(mesh, layer, source) {
  const geo = mesh.geometry;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  return new THREE.MeshStandardMaterial({ ...finish(layer), color: source.color.clone(), map: source.map,
    vertexColors: !!geo.attributes.color, envMapIntensity: 0.72, side: THREE.DoubleSide });
}

async function installTemplate(kind, url, boxes) {
  try {
    const { scene: root } = await glbLoader().loadAsync(url);
    root.updateMatrixWorld();
    const group = new THREE.Group();
    root.traverse(o => {
      if (!o.isMesh) return;
      const instances = new THREE.InstancedMesh(o.geometry, surface(o, kind, o.material), boxes.length);
      boxes.forEach(({ pose }, i) => {
        const [x, y, z, w, h, d] = pose;
        instances.setMatrixAt(i, new THREE.Matrix4().makeScale(w, h, d).setPosition(x, y, z).multiply(o.matrixWorld));
      });
      group.add(instances);
    });
    if (!group.children.length) return;
    simple.add(group);
    boxes.forEach(({ mesh }) => { mesh.visible = false; });
    invalidate();
  } catch (err) { console.warn('Using box fallback', kind, err); }
}

function buildRack(rack) {
  const batches = new Map();
  const depth = G.moduleDepth;
  for (const p of rack.parts) {
    const w = (p.x1 - p.x0) - 12, h = (p.y1 - p.y0) - 8;
    const d = p.z0 != null ? -p.z0 : p.kind === 'jb' ? 300 : depth;
    const m = box(w * MM, h * MM, d * MM, MAT[p.kind] || MAT.module, (p.x0 + p.x1) / 2 * MM, (p.y0 + p.y1) / 2 * MM, -d / 2 * MM);
    m.userData = { type: 'part', part: p };
    if (rack.templates?.[p.kind]) {
      if (!batches.has(p.kind)) batches.set(p.kind, []);
      batches.get(p.kind).push({ mesh: m, pose: placement(p, d) });
    }
    /* invisible click box (the CAD model is one mesh per layer, so devices are picked by their measured box) */
    const hit = new THREE.Mesh(new THREE.BoxGeometry((p.x1 - p.x0) * MM, (p.y1 - p.y0) * MM, d * MM), PICK_MAT);
    hit.position.set((p.x0 + p.x1) / 2 * MM, (p.y0 + p.y1) / 2 * MM, ((p.z1 != null ? p.z1 : 0) - d / 2) * MM);
    hit.userData = { type: 'part', part: p }; scene.add(hit); pickables.push(hit);
    if (p.kind !== 'module') {
      const tag = document.createElement('div'); tag.className = 'lbl'; tag.textContent = p.id;
      for (const side of [1, -1]) {
        const o = new CSS2DObject(tag.cloneNode(true));
        o.position.set((p.x0 + p.x1) / 2 * MM, (p.y1 + 10) * MM, side > 0 ? 0.03 : ((p.z0 != null ? p.z0 : -depth) - 30) * MM);
        o.userData.side = side; o.userData.normal = new THREE.Vector3(0, 0, side > 0 ? 1 : -1); scene.add(o); sideLabels.push(o);
      }
    }
  }
  for (const [kind, boxes] of batches) installTemplate(kind, rack.templates[kind], boxes);
  /* posts, front and rear (not for a composite of several racks: their CAD models show the frames) */
  const posts = rack.composite ? [] : guidePosts(rack), H = rack.height;
  for (const x of posts) for (const z of [8, -G.rackDepth]) box(0.03, H * MM, 0.03, MAT.frame, x * MM, H / 2 * MM, z * MM);
  /* horizontal fixing brackets at every row rail (rear) */
  if (!rack.composite) for (const y of guideRails(rack)) box(rack.width * MM, 0.012, 0.035, MAT.bracket, rack.width / 2 * MM, (y - 14) * MM, G.zBracket * MM);
  /* vertical cable clamps on the rear posts */
  for (const x of posts) for (const y of guideRails(rack)) box(0.04, 0.03, 0.02, MAT.bracket, x * MM, (y + 90) * MM, (G.zClamp - 22) * MM);
  /* bottom panel (rear) */
  if (!rack.composite) box(rack.width * MM, 0.008, 0.11, MAT.bracket, rack.width / 2 * MM, (G.bottomY - 10) * MM, (G.zClamp + 10) * MM);
  /* Signal Inter-Connection Panel(s) on the panel end: measured (3D racks) or
     the two plates of the DXF rack. The plate is drawn in `simple` (the CAD
     model has its own); an invisible copy stays pickable in both views. */
  const panels = rack.panels || GUIDE_PANELS.map(p => Object.assign({ x: G.panelX, z0: GUIDE_PANEL_Z.z0, z1: GUIDE_PANEL_Z.z1 }, p));
  for (const { x, y0, y1, z0, z1, label, side } of panels) {   /* side: which way the panel faces (racks with panels on both ends) */
    const pw = Math.abs(z1 - z0), pc = (z0 + z1) / 2, geo = new THREE.PlaneGeometry(pw * MM, (y1 - y0) * MM);
    const place = m => { m.rotation.y = Math.PI / 2; m.position.set(x * MM, (y0 + y1) / 2 * MM, pc * MM); return m; };
    simple.add(place(new THREE.Mesh(geo, MAT.panel)));
    const pick = place(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })));
    pick.userData = { type: 'panel', label: label };
    scene.add(pick); pickables.push(pick);
    const t = document.createElement('div'); t.className = 'lbl panel'; t.textContent = label.replace('Signal Inter-Connection Panel', 'Signal panel');
    const o = new CSS2DObject(t); o.position.set((x + (side || SIDE) * 60) * MM, (y1 + 25) * MM, pc * MM); scene.add(o);
    o.userData.normal = new THREE.Vector3(side || SIDE, 0, 0); sideLabels.push(o);   /* shown only from the side it faces */
  }
  /* vertical bracket beside the panel */
  if (!rack.composite) box(0.02, 1.85, 0.02, MAT.bracket, G.panelRiserX * MM, 0.93, (G.zClamp - 25) * MM);
  for (const h of rack.holders || []) { const s = h.side || SIDE; simple.add(clip((h.x + s * GUIDE_INLINE.out) * MM, h.y * MM, h.z * MM, s)); }   /* the CAD model has its own */
  /* front linework from the DXF */
  simple.add(frontLines(rack));
  /* module names on their front faces (racks whose modules carry drawing names, e.g. S1-M1) */
  if (rack.labelModules) for (const p of rack.parts) if (p.kind === 'module') moduleFace(p);
  /* rear port panels */
  for (const p of rack.parts) if (GUIDE_REAR_PORTS[p.kind]) rearPanel(p);
  /* front DC sockets (SSC strip and junction boxes) */
  for (const p of rack.parts) if (GUIDE_FRONT_PORTS[p.kind] && !p.labels) for (const f of GUIDE_FRONT_PORTS[p.kind]) {
    const pos = guidePortPos(rack, { dev: p.id, port: f[0], front: true });
    addPort(p, { id: f[0], label: f[0], conn: 'DC' }, pos, true);
  }
  /* measured front plugs (3D racks) */
  /* measured rear sockets of parts without a technote panel figure (e.g. junction boxes): printed names in p.portLabels */
  for (const p of rack.parts) if (!GUIDE_REAR_PORTS[p.kind] && p.ports && p.portLabels) for (const id of Object.keys(p.portLabels))
    addPort(p, { id: id, label: p.portLabels[id], conn: p.portConn || 'other' }, p.ports[id], !!p.portFront);
  for (const p of rack.parts) if (p.ports && p.labels) for (const id of Object.keys(p.labels))
    addPort(p, { id: id, label: id + ' · ' + p.labels[id], conn: 'DC' }, p.ports[id], true);
}

function moduleFace(p) {
  const wmm = p.x1 - p.x0 - 12, hmm = p.y1 - p.y0 - 8, W = 512, H = Math.max(64, Math.round(W * hmm / wmm));
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#9aa3b2'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#3a4659'; g.lineWidth = 4; g.strokeRect(2, 2, W - 4, H - 4);
  g.fillStyle = '#1b2433'; g.font = `700 ${Math.round(H * 0.42)}px Inter, Segoe UI, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(p.id, W * 0.05, H / 2);
  const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(wmm * MM, hmm * MM), new THREE.MeshBasicMaterial({ map: tex }));
  plane.position.set((p.x0 + p.x1) / 2 * MM, (p.y0 + p.y1) / 2 * MM, ((p.z1 != null ? p.z1 : 0) + 1) * MM);
  simple.add(plane);
}

function frontLines(rack) {
  let n = 0;
  for (const a of rack.lines) n += a.length / 2 - 1;
  const seg = 24;
  n += rack.circles.length * seg;
  const pos = new Float32Array(n * 6);
  let k = 0;
  const u = rack.lineUnit * MM, z = 0.004;
  for (const a of rack.lines) for (let i = 0; i + 3 < a.length; i += 2) {
    pos[k++] = a[i] * u; pos[k++] = a[i + 1] * u; pos[k++] = z; pos[k++] = a[i + 2] * u; pos[k++] = a[i + 3] * u; pos[k++] = z;
  }
  for (const c of rack.circles) for (let s = 0; s < seg; s++) {
    const t0 = s / seg * Math.PI * 2, t1 = (s + 1) / seg * Math.PI * 2;
    pos[k++] = (c[0] + c[2] * Math.cos(t0)) * u; pos[k++] = (c[1] + c[2] * Math.sin(t0)) * u; pos[k++] = z;
    pos[k++] = (c[0] + c[2] * Math.cos(t1)) * u; pos[k++] = (c[1] + c[2] * Math.sin(t1)) * u; pos[k++] = z;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x0b1220, transparent: true, opacity: 0.85 }));
}

/* Rear face drawn like the technote panel figures. */
function rearPanel(p) {
  const list = GUIDE_REAR_PORTS[p.kind];
  const wmm = p.x1 - p.x0 - 12, hmm = p.y1 - p.y0 - 8;
  const W = 1024, H = Math.round(W * hmm / wmm);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#d7dde5'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#3a4659'; g.lineWidth = 6; g.strokeRect(3, 3, W - 6, H - 6);
  g.fillStyle = '#1b2433'; g.font = `700 ${Math.round(W / 26)}px Inter, Segoe UI, sans-serif`; g.textAlign = 'left';
  g.fillText(p.id + ' (rear)', 18, Math.round(W / 22));
  const fs = Math.round(W / (p.kind === 'msm' ? 58 : 44));
  g.font = `600 ${fs}px Inter, Segoe UI, sans-serif`; g.textAlign = 'center';
  const named = list.map(q => Object.assign({}, q, { label: (p.portLabels && p.portLabels[q.id]) || q.label }));
  for (const t of named) {
    const x = t.u * W, y = t.v * H;
    g.fillStyle = '#1b2433'; g.fillText(t.label, x, y - fs * 1.9);
    g.fillStyle = '#2b3445';
    if (t.conn === 'RJ45') g.fillRect(x - fs * 1.2, y - fs * 1.2, fs * 2.4, fs * 2.4);
    else { g.beginPath(); g.arc(x, y, fs * 1.25, 0, Math.PI * 2); g.fill(); }
  }
  const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(wmm * MM, hmm * MM), new THREE.MeshBasicMaterial({ map: tex }));
  plane.rotation.y = Math.PI;
  plane.position.set((p.x0 + p.x1) / 2 * MM, (p.y0 + p.y1) / 2 * MM, ((p.z0 != null ? p.z0 : G.zFace) - 1.5) * MM);
  simple.add(plane);
  for (const t of named) addPort(p, t, guidePortPos(state.rack, { dev: p.id, port: t.id }), false);
}

function addPort(part, t, pos, front) {
  const round = t.conn !== 'RJ45';
  const geo = round ? new THREE.CylinderGeometry(0.011, 0.011, 0.02, 20) : new THREE.BoxGeometry(0.018, 0.018, 0.02);
  if (round) geo.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: front ? 0xc2410c : 0x1f2937, roughness: 0.5, metalness: 0.3 }));
  /* front sockets flush with a face (module terminals) sit just proud of it, others just inside the plug */
  m.position.copy(v3(pos)).add(new THREE.Vector3(0, 0, front ? (pos[2] <= 2 ? 0.006 : -0.005) : 0.01));
  m.userData = { type: 'port', dev: part.id, kind: part.kind, port: t.id, label: t.label, conn: t.conn };
  scene.add(m); portMeshes.push(m); pickables.push(m);
}

/* ---------------- cables ---------------- */
function roundedCurve(pts, r) {
  const path = new THREE.CurvePath();
  const P = pts.map(v3);
  let start = P[0].clone();
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], b = P[i], c = P[i + 1];
    const ab = b.clone().sub(a), bc = c.clone().sub(b);
    const rr = Math.min(r, ab.length() / 2, bc.length() / 2);
    const p1 = b.clone().sub(ab.normalize().multiplyScalar(rr)), p2 = b.clone().add(bc.normalize().multiplyScalar(rr));
    if (start.distanceTo(p1) > 1e-5) path.add(new THREE.LineCurve3(start, p1));
    if (rr > 1e-5) path.add(new THREE.QuadraticBezierCurve3(p1, b.clone(), p2));
    start = p2;
  }
  path.add(new THREE.LineCurve3(start, P[P.length - 1].clone()));
  return path;
}
class SubCurve extends THREE.Curve {
  constructor(base, a, b) { super(); this.base = base; this.a = a; this.b = b; }
  getPoint(t, out = new THREE.Vector3()) { return out.copy(this.base.getPointAt(this.a + (this.b - this.a) * t)); }
}
function tube(curve, radius, mat) {
  const len = curve.getLength();
  return new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(6, Math.ceil(len / 0.015)), radius, radius > 0.007 ? 12 : 8, false), mat);
}

function buildCables() {
  const lanes = guideLanes(state.cables);
  for (const c of state.cables) {
    const legs = guideRoute(state.rack, c, lanes.get(c.id));
    state.routes.set(c.id, legs);
    const color = new THREE.Color(GUIDE_CATS[c.cat].color);
    const radius = guideCableOD(c) / 2 * MM;      /* real outside diameter (cable spec) */
    const list = [];
    legs.forEach((leg, i) => {
      const curve = roundedCurve(leg.pts, 0.03);
      const mat = new THREE.MeshStandardMaterial({ color: leg.customer ? 0x5b6b86 : color, roughness: 0.45, metalness: 0.1, transparent: true, opacity: 1, emissive: color, emissiveIntensity: 0 });
      const grp = new THREE.Group();
      if (leg.customer) {           /* customer-made cable: dashed */
        const n = Math.max(4, Math.round(curve.getLength() / 0.04));
        const dashes = [];
        for (let s = 0; s < n; s += 2) dashes.push(tube(new SubCurve(curve, s / n, Math.min(1, (s + 1) / n)), Math.max(radius, 0.0055), mat).geometry);
        grp.add(new THREE.Mesh(mergeGeometries(dashes), mat));      /* one object per cable, not per dash */
        const tag = document.createElement('div'); tag.className = 'lbl panel'; tag.textContent = c.to.ext;
        const o = new CSS2DObject(tag); o.position.copy(v3(leg.pts[leg.pts.length - 1])); o.visible = false; grp.add(o); grp.userData.tag = o;
      } else grp.add(tube(curve, radius, mat));
      if (leg.tag && !leg.customer) {  /* e.g. the harness number, shown while the cable is selected */
        const tag = document.createElement('div'); tag.className = 'lbl panel'; tag.textContent = leg.tag;
        const o = new CSS2DObject(tag); o.position.copy(curve.getPointAt(0.5)); o.visible = false; grp.add(o); grp.userData.tag = o;
      }
      if (leg.holder) {             /* inline connector in its holder */
        const end = v3(leg.holderAt === 'start' ? leg.pts[0] : leg.pts[leg.pts.length - 1]);
        /* upright in its holder, flat on the panel (TN0160 Fig. 5): AYK cable in at the bottom, customer cable out at the top */
        const cr = guideInlineRadius(leg.pad || (c.holder && c.holder.pad)) * MM;
        const conn = new THREE.Mesh(new THREE.CylinderGeometry(cr, cr, GUIDE_INLINE.half * 2 * MM, 20), MAT.conn); conn.position.copy(end); grp.add(conn);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(cr + 0.001, 0.0016, 6, 20), new THREE.MeshBasicMaterial({ color: leg.extra ? 0xf59e0b : 0x22c55e })); ring.rotation.x = Math.PI / 2; ring.position.copy(conn.position); ring.position.y += 0.025; grp.add(ring);   /* just above the holder */
        if (!state.rack.holders) scene.add(clip(end.x, end.y, end.z, leg.side || SIDE));
      }
      grp.traverse(o => { if (o.isMesh && o.material === mat) { o.userData = { type: 'cable', id: c.id, leg: i }; pickables.push(o); } });
      scene.add(grp);
      list.push({ grp, mat, curve, leg });
    });
    cableMeshes.set(c.id, list);
  }
}

/* ---------------- highlight + player ---------------- */
const spark = new THREE.Vector3();
let lit = false;
/* white dot with a dark rim (visible on white boxes and the light backdrop); lights = [[position, radius in metres], ...] */
function drawLights(lights) {
  if (!lights.length && !lit) return;
  lit = lights.length > 0;
  const k = lightScale, w = lightLayer.width / k, h = lightLayer.height / k, p = new THREE.Vector3();
  pen.setTransform(k, 0, 0, k, 0, 0); pen.clearRect(0, 0, w, h);
  for (const [pos, radius] of lights) {
    const depth = -p.copy(pos).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth < camera.near) continue;
    p.applyMatrix4(camera.projectionMatrix);
    const x = (p.x + 1) / 2 * w, y = (1 - p.y) / 2 * h, r = Math.max(3.5, radius * camera.projectionMatrix.elements[5] * h / 2 / depth);
    pen.fillStyle = '#0b1220'; pen.beginPath(); pen.arc(x, y, r * 1.35, 0, Math.PI * 2); pen.fill();
    pen.fillStyle = '#fff'; pen.beginPath(); pen.arc(x, y, r, 0, Math.PI * 2); pen.fill();
  }
}

function applyHighlight() {
  invalidate();
  const sel = state.sel, grp = state.group, kv = kitView();
  /* group (device view / kit) or the Kit tab's overview (one example of each harness type) */
  const kits = kv ? kitList() : null;
  const reps = kits ? spreadReps(kits) : null;
  const ids = grp ? new Set(grp.ids) : reps ? new Set(reps.values()) : null;
  cadGhost(!!(sel || ids));
  for (const c of state.cables) {
    const visible = shown(c);
    cableMeshes.get(c.id).forEach((e, i) => {
      e.grp.visible = !!(visible || (sel && sel.id === c.id) || (ids && ids.has(c.id)));   /* three.js hides only on === false */
      if (!sel && ids) {
        const on = ids.has(c.id);
        e.mat.opacity = on ? 1 : 0.06; e.mat.depthWrite = on; e.mat.emissiveIntensity = on ? 0.12 : 0;
        if (e.grp.userData.tag) e.grp.userData.tag.visible = false;
        return;
      }
      if (!sel) { e.mat.opacity = 1; e.mat.depthWrite = true; e.mat.emissiveIntensity = 0; if (e.grp.userData.tag) e.grp.userData.tag.visible = false; return; }
      const mine = sel.id === c.id;
      const cur = mine && i === state.step, done = mine && i < state.step;
      e.mat.opacity = mine ? (cur || done ? 1 : 0.35) : 0.07;
      e.mat.depthWrite = e.mat.opacity > 0.5;
      e.mat.emissiveIntensity = cur ? 0.4 : done ? 0.15 : 0;      /* more glow turns pale on the light backdrop */
      if (e.grp.userData.tag) e.grp.userData.tag.visible = mine && i <= state.step;
    });
  }
  /* floating harness tags: one per example in the Kit overview ("H1234501 ×14"), one per cable in a group */
  const want = new Map();
  if (!sel && state.showTags) {
    if (kits) for (const k of kits) want.set(reps.get(k.key), `${esc(k.name)}<b>×${k.qty}</b>`);
    else if (grp) for (const id of grp.ids) { const h = harnessOf(id); want.set(id, esc(h.harness || (grp.kind === 'kit' ? h.length + ' mm' : GUIDE_CATS[h.cat].label.split(' ')[0]))); }
  }
  for (const [id, o] of tagObjs) if (!want.has(id)) o.visible = false;
  for (const [id, html] of want) { const o = tagFor(id); o.element.innerHTML = html; o.visible = true; }
  const ends = grp ? state.cables.filter(c => grp.ids.includes(c.id)).flatMap(c => [c.from, c.to]) : sel ? [sel.from, sel.to] : [];
  for (const m of portMeshes) {
    const on = ends.some(e => e.dev === m.userData.dev && e.port === m.userData.port);
    m.material.emissive = new THREE.Color(on ? 0xffd166 : 0x000000);
    m.material.emissiveIntensity = on ? 1.2 : 0;
  }
}

let sparkT = 0;
function selectCable(id, opts) {
  const c = state.cables.find(x => x.id === id);
  state.back = c && opts && opts.back ? opts.back : null;   /* opened from a device view / kit: the card offers the way back */
  if (state.group) { state.group = null; runs.length = 0; }
  state.sel = c || null; state.step = 0; sparkT = 0;
  if (c) setDrawer(false);
  renderCard(); renderList(); applyHighlight();
  if (c && !(opts && opts.keepCamera)) focusLeg(0, true);
  if (c && !(opts && opts.noplay)) play(true);
  try { history.replaceState(null, '', '#' + (c ? c.id : '')); } catch (e) { /* ignore */ }
}
function setStep(i) {
  if (!state.sel) return;
  const legs = state.routes.get(state.sel.id);
  state.step = Math.max(0, Math.min(legs.length - 1, i)); sparkT = 0; sparkHold = 0;
  applyHighlight(); renderCard(); focusLeg(state.step);
}
/* Route player: the spark runs along each piece of cable ONCE, at the chosen speed;
   while playing, the next step starts when the spark reaches the end of the piece. */
const SPEEDS = { slow: 0.22, normal: 0.45, fast: 0.9 };   /* metres of cable per second */
let speed = 'normal';
try { const v = localStorage.getItem('wirelens.speed'); if (SPEEDS[v]) speed = v; } catch (e) { /* no storage */ }
function setSpeed(v) {
  speed = v; try { localStorage.setItem('wirelens.speed', v); } catch (e) { /* no storage */ }
  document.querySelectorAll('[data-speed]').forEach(b => b.classList.toggle('on', b.dataset.speed === v));
}
let sparkHold = 0;      /* seconds the spark rests at the end before the next step */
function play(on) {
  state.playing = on;
  if (on) sparkHold = 0;
  renderCard(); tick();
}
function sparkDone() {  /* spark reached the end of the current piece */
  if (!state.playing || !state.sel) return;
  const legs = state.routes.get(state.sel.id);
  if (state.step >= legs.length - 1) { state.playing = false; renderCard(); return; }
  setStep(state.step + 1);
}

/* camera tween */
let tween = null;
function flyTo(pos, target, ms) {
  invalidate();
  tween = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: target, start: performance.now(), ms: reduceMotion || noGpu ? 1 : (ms || 900) };
}
function focusLeg(i, wide) {
  const legs = state.routes.get(state.sel.id);
  const b = new THREE.Box3();
  (wide ? legs : [legs[i]]).forEach(l => l.pts.forEach(p => b.expandByPoint(v3(p))));
  const c = b.getCenter(new THREE.Vector3()), size = Math.max(b.getSize(new THREE.Vector3()).length(), 0.5);
  const front = state.sel.front;
  const leg = legs[i];
  let dir = new THREE.Vector3(front ? 0.25 : -0.35, 0.35, front ? 1 : -1);
  if (leg && (leg.holder || leg.customer) && !wide) dir = new THREE.Vector3(SIDE, 0.3, -0.45);
  flyTo(c.clone().add(dir.normalize().multiplyScalar(size * 1.25 + 0.4)), c);
}
const VIEWS = {
  rear: r => [new THREE.Vector3(r.width / 2 * MM + 0.8, 1.6, -5.4), new THREE.Vector3(r.width / 2 * MM, 1.15, -0.4)],
  front: r => [new THREE.Vector3(r.width / 2 * MM - 0.6, 1.5, 5.6), new THREE.Vector3(r.width / 2 * MM, 1.2, 0)],
  panel: r => { const x = G.panelX * MM, y = (r.holders && r.holders.length ? r.holders[0].y : 1400) * MM;
    return [new THREE.Vector3(x + SIDE * 1.7, y + 0.15, -0.9), new THREE.Vector3(x, y, -0.4)]; },
  msm: r => { const m = r.parts.find(p => p.id === 'MSM1') || r.parts.find(p => p.kind === 'msm'); if (!m) return VIEWS.iso(r); return [new THREE.Vector3((m.x0 + m.x1) / 2 * MM - 0.4, (m.y1 + 150) * MM, -2.4), new THREE.Vector3((m.x0 + m.x1) / 2 * MM, (m.y0 + m.y1) / 2 * MM - 0.1, -0.75)]; },
  iso: r => [new THREE.Vector3(SIDE < 0 ? -1.6 : r.width * MM + 1.6, 2.9, -3.6), new THREE.Vector3(r.width / 2 * MM, 1.0, -0.4)],
};
function setView(name) {
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === name));
  const [p, t] = VIEWS[name](state.rack); flyTo(p, t, 1100);
}

/* ---------------- UI ---------------- */
const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
function groupKey(c) {
  if (c.group) return '1 ' + c.group;
  if (c.cat === 'ext') return '0 Customer connections · Signal Inter-Connection Panel';
  if (c.id.startsWith('MSM-')) return '1 MSM';
  const s = c.id.split('-')[0];
  return '2 ' + s.padStart(5, ' ');
}
/* front cables (racks with front power AND front communication): Power / Comm / Both */
let frontShow = 'dc';
try { const v = localStorage.getItem('wirelens.front'); if (['dc', 'comm', 'both'].includes(v)) frontShow = v; } catch (e) { /* no storage */ }
function shown(c) { return state.cats.has(c.cat) && (!c.front || frontShow === 'both' || c.cat === frontShow); }
function setupFrontSeg() {
  const seg = $('frontSeg'), kinds = new Set(state.cables.filter(c => c.front).map(c => c.cat));
  if (!seg || !(kinds.has('dc') && kinds.has('comm'))) return;
  seg.hidden = false;
  const mark = () => seg.querySelectorAll('[data-front]').forEach(b => { b.classList.toggle('on', b.dataset.front === frontShow); b.setAttribute('aria-pressed', String(b.dataset.front === frontShow)); });
  seg.querySelectorAll('[data-front]').forEach(b => b.onclick = () => {
    frontShow = b.dataset.front; try { localStorage.setItem('wirelens.front', frontShow); } catch (e) { /* no storage */ }
    if (state.sel && !shown(state.sel)) selectCable(null);
    mark(); renderList(); applyHighlight();
  });
  mark();
}
function renderChips() {
  $('chips').innerHTML = Object.entries(GUIDE_CATS).map(([k, v]) =>
    `<button class="chip" data-cat="${k}" aria-pressed="${state.cats.has(k)}"><i style="background:${v.color}"></i>${esc(v.label)}</button>`).join('');
  $('chips').querySelectorAll('.chip').forEach(b => b.onclick = () => {
    const k = b.dataset.cat; state.cats.has(k) ? state.cats.delete(k) : state.cats.add(k);
    renderChips(); renderList(); applyHighlight();
  });
}
function renderList() {
  if (state.tab === 'harness') return renderHarness();
  if (state.tab === 'kit') return renderKit();
  if (state.tab === 'bom') return renderBom();
  const q = state.query.trim().toLowerCase();
  const items = state.cables.filter(c => shown(c) && (!q || (c.title + ' ' + c.part + ' ' + c.id + ' ' + (c.to.ext || '')).toLowerCase().includes(q)));
  const groups = {};
  items.forEach(c => (groups[groupKey(c)] = groups[groupKey(c)] || []).push(c));
  const keys = Object.keys(groups).sort();
  /* each group is a dropdown: closed unless opened, searched, or holding the selected cable */
  const isOpen = k => !!q || openGroups.has(k) || (state.sel && groups[k].some(c => c.id === state.sel.id));
  /* a search that names a device offers "all harnesses on it" first */
  const devs = q.length >= 2 ? state.rack.parts.filter(p => p.id.toLowerCase() === q || (p.kind !== 'module' && p.id.toLowerCase().startsWith(q))).slice(0, 6) : [];
  const devHtml = devs.map(p => { const n = guideDeviceCables(state.cables, p.id).length;
    return n ? `<button class="item devhit" data-dev="${esc(p.id)}"><i></i><span>All harnesses on ${esc(p.id)} · ${n}<small>${esc(KINDS[p.kind] || p.kind)}: show them all at once</small></span></button>` : ''; }).join('');
  $('list').innerHTML = devHtml + (keys.length ? keys.map(k => `<details class="group" data-k="${esc(k)}"${isOpen(k) ? ' open' : ''}><summary>${esc(k.slice(2).trim())}<span class="n">${groups[k].length}</span></summary>` + groups[k].map(c =>
    `<button class="item${state.sel && state.sel.id === c.id ? ' sel' : ''}" data-id="${c.id}"><i style="background:${GUIDE_CATS[c.cat].color}"></i><span>${esc(c.title)}<small>${esc(c.part)}</small></span></button>`).join('') + '</details>').join('')
    : '<p style="color:var(--muted);padding:10px">No cable matches.</p>');
  $('list').querySelectorAll('.item[data-id]').forEach(b => b.onclick = () => selectCable(b.dataset.id));
  $('list').querySelectorAll('.item[data-dev]').forEach(b => b.onclick = () => openGroup(deviceGroup(b.dataset.dev)));
  $('list').querySelectorAll('details.group').forEach(d => d.ontoggle = () => { if (q) return; d.open ? openGroups.add(d.dataset.k) : openGroups.delete(d.dataset.k); });
}
const openGroups = new Set();
/* Harnesses tab: every in-rack cable with its harness number and 3D route length (guideHarnesses), CSV download */
function harnessRows() {
  if (!state.harness) state.harness = guideHarnesses(state.rack, state.cables);
  const q = state.query.trim().toLowerCase(), byId = new Map(state.cables.map(c => [c.id, c]));
  return state.harness.filter(h => shown(byId.get(h.id)) && (!q || (h.harness + ' ' + h.title + ' ' + h.id).toLowerCase().includes(q)))
    .sort((a, b) => (a.harness ? 0 : 1) - (b.harness ? 0 : 1) || a.harness.localeCompare(b.harness) || a.group.localeCompare(b.group) || a.id.localeCompare(b.id));
}
function renderHarness() {
  const rows = harnessRows(), total = rows.reduce((n, h) => n + h.length, 0), num = rows.filter(h => h.harness).length;
  $('list').innerHTML = `<div class="hbar"><span>${rows.length} cables · ${num} numbered · ${(total / 1000).toFixed(1)} m</span><button class="btn" id="csvBtn">Download CSV</button></div>
    <div class="hnote">Length = the cable’s route in this 3D guide, socket to socket or to its inline connector, rounded up to 10 mm. An estimate: no bend or service-loop allowance. Customer cables between racks are not included.${rows.some(h => h.assumed) ? ' * Number not printed on the drawing for this cable: taken from a labelled cable of the same kind. Confirm with the supplier.' : ''}</div>
    <table class="htable"><thead><tr><th>Harness</th><th>Cable</th><th style="text-align:right">mm</th></tr></thead><tbody>` +
    rows.map(h => `<tr data-id="${esc(h.id)}"${state.sel && state.sel.id === h.id ? ' class="sel"' : ''}><td class="h${h.harness ? '' : ' none'}">${esc(h.harness || '–')}${h.assumed ? '<span title="Assumed: same kind as a labelled cable. Confirm with the supplier.">*</span>' : ''}</td><td><i style="background:${GUIDE_CATS[h.cat].color}"></i>${esc(h.title)}</td><td class="n">${h.length.toLocaleString('en-US')}</td></tr>`).join('') + '</tbody></table>';
  $('list').querySelectorAll('tbody tr').forEach(r => r.onclick = () => selectCable(r.dataset.id));
  $('csvBtn').onclick = () => downloadCsv(rows);
}
function saveCsv(lines, suffix) {
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });   /* BOM: Excel opens it as UTF-8 */
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = state.rack.name.replace(/[^\w.-]+/g, '_') + (suffix || '') + '.csv'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function downloadCsv(rows, suffix) {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = [['Rack', 'Harness number', 'Number source', 'Cable id', 'From → To', 'Category', 'Group', 'Route length (mm)'].map(q).join(',')]
    .concat(rows.map(h => [state.rack.name, h.harness, h.harness ? (h.assumed ? 'Assumed (same kind as a labelled cable, confirm)' : 'Drawing') : '', h.id, h.title, (GUIDE_CATS[h.cat] || {}).label || h.cat, h.group, h.length].map(q).join(',')));
  saveCsv(lines, (suffix || '') + '_harnesses');
}
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  state.tab = b.dataset.tab;
  document.querySelectorAll('.tab').forEach(t => { t.classList.toggle('on', t === b); t.setAttribute('aria-selected', t === b); });
  $('search').placeholder = state.tab === 'harness' ? 'Find a harness number or cable' : state.tab === 'kit' ? 'Find a harness number or type' : state.tab === 'bom' ? 'Find a part number or name' : 'Find a cable, port or device (e.g. SSC3, EMS)';
  renderList(); applyHighlight();
});
/* BOM tab: harness BOM of the whole project from the AYK Item Master. Made on the server (deploy/admin/wirelens-admin.js
   runs the project's generator with the Item Master key); the tab only shows when the server has it set up. */
const bomApi = p => 'admin-api/bom' + p + (p.includes('?') ? '&' : '?') + 'rack=' + encodeURIComponent(RACK);
async function bomSetup() {
  try { const r = await fetch('admin-api/bom/status', { cache: 'no-store', credentials: 'same-origin' }); if (r.ok && (await r.json()).available) $('bomTab').hidden = false; }
  catch (e) { /* no server: no BOM tab */ }
}
function loadBom(fresh) {
  state.bom = { loading: true };
  renderList();
  fetch(bomApi(fresh ? '?fresh=1' : ''), { cache: 'no-store', credentials: 'same-origin' })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; })
    .then(j => { state.bom = { data: j }; }, e => { state.bom = { error: e.message }; })
    .then(() => { if (state.tab === 'bom') renderList(); });
}
function bomGroup(line) {
  const ids = line.ids.filter(id => state.cables.some(c => c.id === id)); if (!ids.length) return null;
  const lens = ids.map(id => harnessOf(id).length), c0 = state.cables.find(c => c.id === ids[0]);
  const kit = { code: 'BOM-' + (line.pn || line.en), name: (line.pn || 'NEW') + ' ' + line.en, qty: ids.length, cat: c0.cat, ids,
    numbers: line.pn ? [line.pn] : [], harness: line.pn, part: line.en + ' · ' + line.len, length: Math.min(...lens), lengthMax: Math.max(...lens), assumed: false };
  return kitGroup(kit);
}
function renderBom() {
  const b = state.bom;
  if (!b) return loadBom(false);
  if (b.loading) { $('list').innerHTML = '<p class="hnote" style="padding:10px">Making the harness BOM from the AYK Item Master… (up to a minute)</p>'; return; }
  if (b.error) { $('list').innerHTML = `<p class="hnote" style="padding:10px">${esc(b.error)}</p><div class="hbar"><span></span><button class="btn" id="bomRetry">Try again</button></div>`; $('bomRetry').onclick = () => loadBom(true); return; }
  const d = b.data, q = state.query.trim().toLowerCase();
  const all = d.racks.flatMap(r => r.lines), pcs = all.reduce((n, l) => n + l.qty, 0), nNew = all.filter(l => l.status === 'New').length, nChk = all.filter(l => l.status === 'Suggested').length;
  const hit = l => !q || [l.pn, l.en, l.cn, l.len, l.result].join(' ').toLowerCase().includes(q);
  const sel = state.group && state.group.kind === 'kit' && state.group.key;
  const byLen = d.by === 'length';   /* length first: the Wirelens length picked the part, the drawing number is a cross-check */
  const row = (l, here) => `<tr${here ? ` data-l="${esc(l.ids.join(' '))}"` : ''}${sel === 'BOM-' + (l.pn || l.en) && here ? ' class="sel"' : ''} title="${esc(l.result + (l.pdf ? '\nPDF: ' + l.pdf : '') + (l.skipped ? '\nSkipped: ' + l.skipped : '') + (l.near ? '\nNearest parts: ' + l.near : '') + '\n' + l.where.join('\n'))}"><td class="h${l.pn ? '' : ' none'}">${!l.pn ? '<b style="color:#ff9f1c">NEW</b>' : l.status === 'Suggested' ? '<span style="color:#ffd166">' + esc(l.pn) + '</span><small style="display:block;color:#ffd166">check</small>' : esc(l.pn)}</td><td>${esc(l.en)}<small style="display:block;color:var(--muted)">${byLen && l.route ? 'Wirelens ' + esc(l.route) + ' mm → ' : ''}${esc(l.len)}${l.kids.length ? ' · ' + esc(l.kids.map(k => k[2] + '× ' + k[0]).join(', ')) : ''}</small>${byLen && l.inline ? '<small style="display:block;color:var(--muted)">inline connector (junction panel)</small>' : ''}${byLen && l.drawing && l.drawing.split(' ')[0] !== l.pn ? '<small style="display:block;color:#ffd166">drawing: ' + esc(l.drawing) + '</small>' : ''}</td><td class="n"><span class="qty">${l.qty}</span></td></tr>`;
  $('list').innerHTML = `<div class="hbar"><span>${esc(d.project)} · ${d.racks.length} rack${d.racks.length === 1 ? '' : 's'} · ${all.length} lines · ${pcs} pcs${nNew ? ` · <b style="color:#ff9f1c">${nNew} new</b>` : ''}${nChk ? ` · <b style="color:#ffd166">${nChk} to check</b>` : ''}</span><span><button class="btn" id="bomFresh" title="Make it again from the live Item Master">Refresh</button> <a class="btn" id="bomXlsx" href="${esc(bomApi('/xlsx'))}" download>Excel</a></span></div>
    <div class="hnote">Harness part numbers from the AYK Item Master (${d.catalog.items.toLocaleString('en-US')} items, ${esc(d.catalog.at.slice(0, 16).replace('T', ' '))} UTC). ${byLen ? 'The part is found from the Wirelens length: an existing harness of the same type with the same length, else the closest longer one. Its drawing is checked for the inline connector (needed when the cable ends at a junction panel) and gives the connector rows. <b style="color:#ffd166">check</b> = no readable drawing, or the drawing prints another length: check it by hand. The number on the drawing is shown for comparison. <b style="color:#ff9f1c">NEW</b> = no part close to that length: point at the line for the nearest ones. ' : 'A drawing or BOM number on the cable is used as it is (white). Without one, the part of the same type nearest to the Wirelens length is only a <b style="color:#ffd166">suggestion: check</b> it (length alone often picks a neighbouring part). <b style="color:#ff9f1c">NEW</b> = no part near that length: apply for a part number. '}${byLen ? '' : 'Connector rows come from released BOMs where the part was used before. '}Cooling fans are not matched by length. Check before release. Click a line of this rack to see its cables.</div>
    <table class="htable"><thead><tr><th>Part number</th><th>Name · length · connectors</th><th style="text-align:right">Qty</th></tr></thead>` +
    d.racks.map(r => { const lines = r.lines.filter(hit), here = r.id === RACK;
      return `<tbody><tr class="bomrack"><td colspan="3"><b>${esc(r.label)}</b>${here ? ' · this rack' : ''} <small style="color:var(--muted)">${lines.length} lines</small></td></tr>` + lines.map(l => row(l, here)).join('') + '</tbody>'; }).join('') + '</table>';
  $('list').querySelectorAll('tr[data-l]').forEach(tr => tr.onclick = () => {
    const l = d.racks.find(r => r.id === RACK).lines.find(x => x.ids.join(' ') === tr.dataset.l);
    const g = l && bomGroup(l); if (g) openGroup(g);
  });
  $('bomFresh').onclick = () => loadBom(true);
}
/* drag the right edge of the cable list to resize it (remembered per browser) */
/* phones / portrait tablets: the cable list is a drawer */
function setDrawer(open) {
  const app = document.querySelector('.app'), b = $('listBtn'); if (!app) return;
  app.classList.toggle('list-open', open); if (b) b.setAttribute('aria-expanded', String(open));
}
if ($('listBtn')) $('listBtn').onclick = () => setDrawer(!document.querySelector('.app').classList.contains('list-open'));
if ($('scrim')) $('scrim').onclick = () => setDrawer(false);
if ($('sideClose')) $('sideClose').onclick = () => setDrawer(false);
addEventListener('keydown', e => { if (e.key === 'Escape') setDrawer(false); });
(function sideResizer() {
  const r = $('resizer'), app = document.querySelector('.app'); if (!r || !app) return;
  const set = w => { w = Math.max(240, Math.min(Math.round(w), Math.round(innerWidth * 0.6))); app.style.setProperty('--side', w + 'px'); return w; };
  try { const w = +localStorage.getItem('wirelens.side'); if (w) set(w); } catch (e) { /* no storage */ }
  r.addEventListener('pointerdown', e => {
    e.preventDefault(); r.setPointerCapture(e.pointerId); r.classList.add('on');
    const left = () => r.parentElement.getBoundingClientRect().left;   /* the rack rail sits left of the cable list */
    const move = ev => { set(ev.clientX - left()); resize(); };
    const up = ev => { r.classList.remove('on'); r.removeEventListener('pointermove', move); r.removeEventListener('pointerup', up);
      try { localStorage.setItem('wirelens.side', String(set(ev.clientX - left()))); } catch (e2) { /* no storage */ } resize(); };
    r.addEventListener('pointermove', move); r.addEventListener('pointerup', up);
  });
  r.addEventListener('keydown', e => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; const cur = parseInt(getComputedStyle(app).getPropertyValue('--side')) || 340; set(cur + (e.key === 'ArrowRight' ? 20 : -20)); resize(); });
})();
function endName(e) {
  if (e.ext) return e.ext;
  return e.dev + ' · ' + (portLabel(e.dev, e.port) || e.port);
}
function portLabel(dev, port) {
  const p = state.rack.parts.find(x => x.id === dev); if (!p) return port;
  if (p.portLabels && p.portLabels[port]) return p.portLabels[port];
  if (p.labels && p.labels[port]) return port + ' (' + p.labels[port] + ')';
  const t = (GUIDE_REAR_PORTS[p.kind] || []).find(x => x.id === port);
  return t ? t.label : port;
}
/* info card: the arrow at its top right folds the whole panel down to title, player and current step; the "Cable details"
   drop-down holds the facts table. Both choices are remembered on this computer. */
const cardMem = {};
const cardPref = (k, v) => { if (v !== undefined) cardMem[k] = !!v; try { if (v !== undefined) localStorage.setItem('wirelens.card.' + k, v ? '1' : '0'); else if (!(k in cardMem)) cardMem[k] = localStorage.getItem('wirelens.card.' + k) === '1'; } catch (e) { /* no storage */ } return !!cardMem[k]; };
const foldBtn = () => { const m = $('card').classList.contains('min'); return `<button class="btn fold" id="minBtn" aria-expanded="${!m}" aria-label="${m ? 'Open the panel' : 'Fold the panel'}" title="${m ? 'Open the panel' : 'Fold the panel'}">${m ? '▾' : '▴'}</button>`; };
function wireFold() {
  $('minBtn').onclick = () => { cardPref('min', $('card').classList.toggle('min')); $('minBtn').outerHTML = foldBtn(); wireFold(); $('minBtn').focus(); resize(); };
}
function renderCard() {
  const c = state.sel, card = $('card');
  if (!c) { card.hidden = true; resize(); return; }
  const wasHidden = card.hidden;
  const legs = state.routes.get(c.id), cat = GUIDE_CATS[c.cat], conn = GUIDE_CONNECTORS[c.conn] || {};
  card.hidden = false; card.classList.toggle('min', cardPref('min'));
  card.innerHTML = foldBtn() + (state.back ? `<button class="btn backbtn" id="backBtn">← ${esc(state.back.kind === 'dev' ? 'All harnesses on ' + state.back.key : 'Kit ' + state.back.key + ' (×' + state.back.ids.length + ')')}</button><br>` : '') + `
    <span class="badge" style="color:${cat.color}">${esc(cat.label)}</span>
    <h2>${esc(c.title)}</h2>
    <div class="sub">${esc(endName(c.from))} → ${esc(endName(c.to))}</div>
    <details class="more" id="cardMore"${cardPref('details') ? ' open' : ''}><summary>Cable details<small>${esc(conn.name || c.conn)}</small></summary>
    <dl class="kv">
      <dt>Cable</dt><dd>${esc(c.part)}</dd>
      <dt>Connector</dt><dd>${esc(conn.name || c.conn)}</dd>
      <dt>Pins</dt><dd>${esc(conn.pins || '–')}</dd>
      ${(c.facts || []).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
      <dt>AYK supplies</dt><dd>${esc(c.supply)}</dd>
      ${c.customer ? `<dt>Customer</dt><dd>${esc(c.customer)}</dd>` : ''}
      <dt>Technotes</dt><dd>${c.tn.map(t => esc(t + ' ' + (TECHNOTES[t] || ''))).join('<br>')}</dd>
    </dl></details>
    <div class="player">
      <button class="btn" id="prev" aria-label="Previous step">◀</button>
      <button class="btn${state.playing ? ' on' : ''}" id="playBtn">${state.playing ? 'Pause' : (state.step >= legs.length - 1 ? 'Replay' : 'Play route')}</button>
      <button class="btn" id="next" aria-label="Next step">▶</button>
      <span class="speed" role="group" aria-label="Speed">${Object.keys(SPEEDS).map(k => `<button class="btn sp${k === speed ? ' on' : ''}" data-speed="${k}" aria-pressed="${k === speed}">${k === 'slow' ? 'Slow' : k === 'fast' ? 'Fast' : 'Normal'}</button>`).join('')}</span>
      <span class="grow"></span>
      <span style="color:var(--muted);font-size:12px;white-space:nowrap" title="Step ${state.step + 1} of ${legs.length}">${state.step + 1} / ${legs.length}</span>
      <button class="btn" id="close" aria-label="Close">✕</button>
    </div>
    <ol class="steps">${legs.map((l, i) => `<li data-i="${i}" class="${i === state.step ? 'cur' : i < state.step ? 'done' : ''}${l.customer ? ' cust' : ''}">${esc(l.rule)}<span class="tn">${esc(l.tn)}</span></li>`).join('')}</ol>`;
  $('prev').onclick = () => { play(false); setStep(state.step - 1); };
  $('next').onclick = () => { play(false); setStep(state.step + 1); };
  $('playBtn').onclick = () => { if (state.playing) play(false); else { if (state.step >= legs.length - 1) setStep(0); else if (sparkT >= 1) sparkT = 0; play(true); } };
  $('close').onclick = () => { play(false); selectCable(null); };
  if ($('backBtn')) $('backBtn').onclick = () => openGroup(state.back);
  wireFold(); $('cardMore').ontoggle = () => cardPref('details', $('cardMore').open);
  card.querySelectorAll('[data-speed]').forEach(b => b.onclick = () => { setSpeed(b.dataset.speed); b.parentNode.querySelectorAll('[data-speed]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
  card.querySelectorAll('.steps li').forEach(li => li.onclick = () => { play(false); setStep(+li.dataset.i); });
  const cur = card.querySelector('.steps li.cur'); if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  if (wasHidden) resize();
}
function renderPortCard(u) {
  play(false); state.sel = null; state.back = null; state.group = null; runs.length = 0; applyHighlight(); renderList();
  const using = state.cables.filter(c => (c.from.dev === u.dev && c.from.port === u.port) || (c.to.dev === u.dev && c.to.port === u.port));
  const note = GUIDE_PORT_NOTES[u.kind + '.' + u.port] || (u.kind === 'msm' && /^SSC\dB$/.test(u.port) ? GUIDE_PORT_NOTES['msm.SSCxB'] : '');
  const conn = GUIDE_CONNECTORS[u.conn];
  const card = $('card'); card.hidden = false; card.classList.remove('min');
  card.innerHTML = `<span class="badge" style="color:var(--blue)">Port</span><h2>${esc(u.dev)} · ${esc(u.label)}</h2>
    <div class="sub">${esc(conn ? conn.name : u.conn)}</div>
    ${using.length ? '<p style="margin:0 0 6px">Cable on this port:</p>' + using.map(c => `<button class="item" data-id="${c.id}"><i style="background:${GUIDE_CATS[c.cat].color}"></i><span>${esc(c.title)}<small>${esc(c.part)}</small></span></button>`).join('')
      : `<p style="color:var(--muted)">${esc(note || 'No cable on this port in this rack.')}</p>`}
    <div class="player"><span class="grow"></span><button class="btn" id="close">✕</button></div>`;
  card.querySelectorAll('.item').forEach(b => b.onclick = () => selectCable(b.dataset.id));
  $('close').onclick = () => { card.hidden = true; resize(); };
  resize();
}

/* ---------------- groups: device view + harness kit ----------------
   A group = several cables shown at once (all lit, the rest faded), each with a floating harness tag and a light running
   along it. Device view: every cable on one device (click the device, or search its name). Harness kit (Kit tab): every
   cable of one harness type, so installers pick that quantity and fit them together. */
const tagObjs = new Map();   /* cable id -> CSS2DObject (created when first needed) */
function tagFor(id) {
  if (tagObjs.has(id)) return tagObjs.get(id);
  const list = cableMeshes.get(id).filter(e => !e.leg.customer);
  const e = list.length ? list.reduce((a, b) => (b.curve.getLength() > a.curve.getLength() ? b : a)) : cableMeshes.get(id)[0];
  const el = document.createElement('div'); el.className = 'lbl kit';
  const o = new CSS2DObject(el); o.position.copy(e.curve.getPointAt(0.5)); o.visible = false; scene.add(o);
  tagObjs.set(id, o); return o;
}
function kitList() {
  if (!state.harness) state.harness = guideHarnesses(state.rack, state.cables);
  const byId = new Map(state.cables.map(c => [c.id, c]));
  return guideKits(state.harness.filter(h => shown(byId.get(h.id))), { scope: state.kitScope, by: state.kitBy });
}
/* the example cable shown for each kit: spread out so the tags do not sit on top of each other */
function spreadReps(kits) {
  const out = new Map(), used = [];
  for (const k of kits.slice().sort((a, b) => a.qty - b.qty)) {   /* small groups first: they have the fewest choices */
    let best = k.ids[0], bd = -1;
    for (const id of k.ids.slice(0, 80)) {
      const p = tagFor(id).position, d = used.length ? Math.min(...used.map(u => u.distanceTo(p))) : 1e9;
      if (d > bd + 1e-6) { bd = d; best = id; }
      if (bd > 0.6) break;
    }
    out.set(k.key, best); used.push(tagFor(best).position);
  }
  return out;
}
const kitView = () => !state.sel && !state.group && state.tab === 'kit';
function harnessOf(id) { if (!state.harness) state.harness = guideHarnesses(state.rack, state.cables); return state.harness.find(h => h.id === id); }
const KINDS = { ssc: 'SSC', msm: 'MSM', acdp: 'ACDP (AC distribution)', jb: 'Junction box', module: 'Battery module' };
function deviceGroup(dev) {
  const p = state.rack.parts.find(x => x.id === dev); if (!p) return null;
  const links = guideDeviceCables(state.cables, dev);
  return { kind: 'dev', key: dev, title: dev, part: p, ids: links.map(l => l.id), ends: new Map(links.map(l => [l.id, l.end])) };
}
function kitGroup(k) { return { kind: 'kit', key: k.code, title: k.code, kit: k, ids: k.ids.slice(), ends: new Map() }; }
function openGroup(g, opts) {
  if (!g) return;
  play(false); state.sel = null; state.back = null; state.group = g;
  setDrawer(false); buildRuns(); renderGroupCard(); renderList(); applyHighlight();
  if (!(opts && opts.keepCamera)) focusGroup(g);
  try { history.replaceState(null, '', '#' + (g.kind === 'dev' ? 'dev=' : 'kit=') + encodeURIComponent(g.key)); } catch (e) { /* ignore */ }
}
function closeGroup() {
  state.group = null; runs.length = 0; $('card').hidden = true; resize(); renderList(); applyHighlight();
  try { history.replaceState(null, '', '#'); } catch (e) { /* ignore */ }
}
function focusGroup(g) {
  const b = new THREE.Box3();
  for (const id of g.ids) for (const e of cableMeshes.get(id)) if (!e.leg.customer) e.leg.pts.forEach(p => b.expandByPoint(v3(p)));
  if (g.part) { const p = g.part; b.expandByPoint(v3([p.x0, p.y0, p.z0 != null ? p.z0 : -300])); b.expandByPoint(v3([p.x1, p.y1, p.z1 != null ? p.z1 : 0])); }
  if (b.isEmpty()) return;
  const c = b.getCenter(new THREE.Vector3()), size = Math.max(b.getSize(new THREE.Vector3()).length(), 0.6);
  const front = g.ids.filter(id => (state.cables.find(x => x.id === id) || {}).front).length > g.ids.length / 2 || (g.part && g.part.kind === 'module');
  const dir = new THREE.Vector3(front ? 0.25 : -0.35, 0.35, front ? 1 : -1).normalize();
  flyTo(c.clone().add(dir.multiplyScalar(size * 1.05 + 0.5)), c);
}
/* lights running along every cable of the group at once (outward from the device in the device view) */
const runs = [];
function buildRuns() {
  runs.length = 0;
  if (!state.group) return;
  state.group.ids.forEach(id => {
    let curves = cableMeshes.get(id).filter(e => !e.leg.customer).map(e => e.curve);
    if (!curves.length) return;
    const rev = state.group.ends.get(id) === 'to';
    const lens = curves.map(c => c.getLength());
    runs.push({ pos: new THREE.Vector3(), curves, lens, total: lens.reduce((a, b) => a + b, 0), rev, t: 0 });
  });
}
function stepRuns(dt) {
  for (const r of runs) {
    r.t = (r.t + dt * SPEEDS[speed] * 1.6) % (r.total + 0.25);   /* a short rest at the end */
    let d = Math.min(r.t, r.total); if (r.rev) d = r.total - d;
    let k = 0; while (k < r.curves.length - 1 && d > r.lens[k]) { d -= r.lens[k]; k++; }
    r.pos.copy(r.curves[k].getPointAt(Math.max(0, Math.min(1, d / Math.max(r.lens[k], 1e-6)))));
  }
}
function groupRows(g) {
  return g.ids.map(id => { const c = state.cables.find(x => x.id === id), h = harnessOf(id); return { c, h, end: g.ends.get(id) }; })
    .sort((a, b) => (a.h.harness ? 0 : 1) - (b.h.harness ? 0 : 1) || a.h.harness.localeCompare(b.h.harness) || a.c.cat.localeCompare(b.c.cat) || a.c.title.localeCompare(b.c.title));
}
function renderGroupCard() {
  const g = state.group, card = $('card'); if (!g) return;
  const wasHidden = card.hidden; card.hidden = false; card.classList.toggle('min', cardPref('min'));
  const rows = groupRows(g), total = rows.reduce((n, r) => n + r.h.length, 0), numbered = rows.filter(r => r.h.harness).length;
  let head;
  if (g.kind === 'dev') {
    const cats = [...new Set(rows.map(r => r.c.cat))].map(k => `<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${GUIDE_CATS[k].color};margin-right:4px"></i>${esc(GUIDE_CATS[k].label)} <b>${rows.filter(r => r.c.cat === k).length}</b></span>`).join('');
    head = `<span class="badge" style="color:#ffd166">Device</span><h2>${esc(g.key)} · ${rows.length} harness${rows.length === 1 ? '' : 'es'}</h2>
      <div class="sub">${esc(KINDS[g.part.kind] || g.part.kind)} · ${numbered} numbered · ${(total / 1000).toFixed(1)} m in total (route estimate)</div><div class="gsum">${cats}</div>`;
  } else {
    const k = g.kit, cat = GUIDE_CATS[k.cat];
    const nums = k.numbers.length ? 'Harness numbers: ' + k.numbers.slice(0, 8).join(', ') + (k.numbers.length > 8 ? ' … (' + k.numbers.length + ' different)' : '') : 'No harness number on the drawing: match them by length.';
    head = `<span class="badge" style="color:${cat.color}">Harness kit · ${esc(cat.label)}</span><h2>${esc(k.name)} <span class="qty">× ${k.qty}</span></h2>
      <div class="sub">${esc(k.harness ? k.part : nums)}${!k.harness && /^T\d/.test(k.code) ? ' · T-code = same type and length in this guide' : ''}</div>
      <div class="gsum"><span>Each <b>${k.length === k.lengthMax ? k.length.toLocaleString('en-US') : k.length.toLocaleString('en-US') + '–' + k.lengthMax.toLocaleString('en-US')} mm</b></span><span>Total <b>${(total / 1000).toFixed(1)} m</b></span>${k.assumed ? '<span>* number assumed: confirm with AYK</span>' : ''}</div>`;
  }
  const other = r => r.end ? (r.end === 'from' ? r.c.to : r.c.from) : null;
  const body = rows.map(r => {
    const here = r.end ? r.c[r.end] : null;
    const what = g.kind === 'dev' ? `${esc(portLabel(g.key, here.port))} → ${esc(endName(other(r)))}` : `${esc(endName(r.c.from))} → ${esc(endName(r.c.to))}`;
    return `<tr data-id="${esc(r.c.id)}"><td class="h">${esc(r.h.harness || (g.kind === 'kit' && /^T\d/.test(g.key) ? g.key : '–'))}${r.h.assumed ? '*' : ''}</td><td><i style="background:${GUIDE_CATS[r.c.cat].color}"></i>${what}<small>${esc(r.c.part)}</small></td><td class="n">${r.h.length.toLocaleString('en-US')}</td></tr>`;
  }).join('');
  card.innerHTML = foldBtn() + head + `<div class="player"><button class="btn${state.showTags ? ' on' : ''}" id="tagBtn" aria-pressed="${state.showTags}">Numbers on model</button>
      <button class="btn" id="gCsv">Download CSV</button><span class="grow"></span>
      <button class="btn" id="close" aria-label="Close">✕</button></div>
    <table class="gtable"><thead><tr><th>Harness</th><th>${g.kind === 'dev' ? 'Port here → other end' : 'From → To'}</th><th style="text-align:right">mm</th></tr></thead><tbody>${body}</tbody></table>
    <p style="color:var(--muted);font-size:11.5px;margin:4px 0 0">Click a row for its step-by-step route. Lengths: route in this guide, no bend allowance.</p>`;
  card.querySelectorAll('tbody tr').forEach(tr => tr.onclick = () => selectCable(tr.dataset.id, { back: g }));
  $('tagBtn').onclick = () => { state.showTags = !state.showTags; try { localStorage.setItem('wirelens.tags', state.showTags ? '1' : '0'); } catch (e) { /* ignore */ } renderGroupCard(); applyHighlight(); };
  $('gCsv').onclick = () => downloadCsv(rows.map(r => r.h), '_' + g.key.replace(/[^\w.-]+/g, '_'));
  $('close').onclick = closeGroup;
  wireFold();
  if (wasHidden) resize();
}
/* Kit tab: harness types with quantities */
function renderKit() {
  const q = state.query.trim().toLowerCase(), byType = state.kitBy === 'type';
  const kits = kitList().filter(k => !q || (k.name + ' ' + k.numbers.join(' ') + ' ' + k.part + ' ' + (GUIDE_CATS[k.cat] || {}).label).toLowerCase().includes(q));
  const pcs = kits.reduce((n, k) => n + k.qty, 0);
  const seg = (attr, cur, opts) => `<span class="scope" role="group">${opts.map(([v, t]) => `<button class="btn${cur === v ? ' on' : ''}" data-${attr}="${v}" aria-pressed="${cur === v}">${t}</button>`).join('')}</span>`;
  const nums = k => k.numbers.length ? (k.numbers.length <= 2 ? k.numbers.join(', ') : k.numbers[0] + ', ' + k.numbers[1] + ' … ' + k.numbers.length + ' numbers') : 'no harness numbers on the drawing';
  $('list').innerHTML = `<div class="hbar">${seg('scope', state.kitScope, [['front', 'Front'], ['rear', 'Rear'], ['all', 'All']])}${seg('by', state.kitBy, [['type', 'By type'], ['number', 'By number']])}</div>
    <div class="hbar"><span>${kits.length} ${byType ? 'types' : 'harnesses'} · ${pcs} pcs</span><button class="btn" id="kitCsv">Pick list CSV</button></div>
    <div class="hnote">${byType ? 'Cables grouped by what they connect, whatever their number.' : 'One row per harness number' + (kits.some(k => !k.harness) ? ' (T-codes: same type and length, no number on the drawing)' : '') + '.'} The model shows one example of each with its quantity; click a row to light up every place it goes.</div>
    <table class="htable"><thead><tr><th>${byType ? 'Type · harness numbers' : 'Harness · cable'}</th><th style="text-align:right">Qty</th><th style="text-align:right">mm</th></tr></thead><tbody>` +
    (kits.length ? kits.map(k => `<tr data-k="${esc(k.code)}"${state.group && state.group.kind === 'kit' && state.group.key === k.code ? ' class="sel"' : ''}><td><b><i style="background:${GUIDE_CATS[k.cat].color}"></i>${esc(byType ? k.name : k.code)}${k.assumed ? '*' : ''}</b><small style="display:block;color:var(--muted);margin-left:14px">${esc(byType ? nums(k) : k.part)}</small></td><td class="n"><span class="qty">${k.qty}</span></td><td class="n">${k.length === k.lengthMax ? k.length : k.length + '–' + k.lengthMax}</td></tr>`).join('')
      : '<tr><td colspan="3" style="color:var(--muted)">No cable in this view.</td></tr>') + '</tbody></table>';
  $('list').querySelectorAll('tbody tr[data-k]').forEach(r => r.onclick = () => openGroup(kitGroup(kits.find(k => k.code === r.dataset.k))));
  const keep = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
  $('list').querySelectorAll('[data-scope]').forEach(b => b.onclick = () => { state.kitScope = b.dataset.scope; keep('wirelens.kitScope', state.kitScope); renderKit(); applyHighlight(); });
  $('list').querySelectorAll('[data-by]').forEach(b => b.onclick = () => { state.kitBy = b.dataset.by; keep('wirelens.kitBy', state.kitBy); renderKit(); applyHighlight(); });
  $('kitCsv').onclick = () => downloadKitCsv(kits);
}
function downloadKitCsv(kits) {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = [['Rack', state.kitBy === 'type' ? 'Type' : 'Harness / type code', 'Harness numbers', 'Category', 'Front/Rear', 'Qty', 'Length (mm)', 'Cable ids'].map(q).join(',')]
    .concat(kits.map(k => [state.rack.name, k.name, k.numbers.join(' ') + (k.assumed ? ' (some assumed: confirm)' : ''), (GUIDE_CATS[k.cat] || {}).label || k.cat,
      k.front ? 'Front' : 'Rear', k.qty, k.length === k.lengthMax ? k.length : k.length + '-' + k.lengthMax, k.ids.join(' ')].map(q).join(',')));
  saveCsv(lines, '_kit_' + state.kitBy + '_' + state.kitScope);
}

/* picking */
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
let downAt = null;
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hits = ray.intersectObjects(pickables, false).filter(h => {
    const u = h.object.userData;
    if (u.type !== 'cable') return h.object.visible;
    const c = state.cables.find(x => x.id === u.id);
    return (shown(c) || cableMeshes.get(c.id)[0].grp.visible) && cableMeshes.get(c.id)[0].mat.opacity > 0.2;
  });
  if (!hits.length) return null;
  /* a cable or port on (or just behind) a device's face wins over the device itself */
  let best = hits[0];
  if (best.object.userData.type === 'part') { const alt = hits.find(h => h.object.userData.type !== 'part' && h.distance < best.distance + 0.06); if (alt) best = alt; }
  return best.object.userData;
}
renderer.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const u = pick(e);
  if (!u) return;
  if (u.type === 'cable') { if (!state.sel || state.sel.id !== u.id) selectCable(u.id, { keepCamera: true }); else { play(false); setStep(u.leg); } }
  else if (u.type === 'port') renderPortCard(u);
  else if (u.type === 'part') { const g = deviceGroup(u.part.id); if (g && g.ids.length) openGroup(g); }
});
renderer.domElement.addEventListener('pointermove', e => {
  const tip = $('tip');
  if (e.buttons) { tip.style.display = 'none'; return; }
  const u = pick(e);
  if (!u) { tip.style.display = 'none'; renderer.domElement.style.cursor = ''; return; }
  const r = host.getBoundingClientRect();
  let text = '';
  if (u.type === 'port') text = `<b>${esc(u.dev)} · ${esc(u.label)}</b><br><span style="color:var(--muted)">${esc((GUIDE_CONNECTORS[u.conn] || {}).name || u.conn)}</span>`;
  else if (u.type === 'cable') { const c = state.cables.find(x => x.id === u.id); text = `<b>${esc(c.title)}</b><br><span style="color:var(--muted)">${esc(c.part)}</span>`; }
  else if (u.type === 'panel') text = `<b>${esc(u.label)}</b><br><span style="color:var(--muted)">Inline connectors snap into holders here</span>`;
  else if (u.type === 'part') { const n = guideDeviceCables(state.cables, u.part.id).length;
    text = `<b>${esc(u.part.id)}</b><br><span style="color:var(--muted)">${n ? n + ' harness' + (n === 1 ? '' : 'es') + ' · click to show them all' : 'No cable in this guide'}</span>`; }
  tip.innerHTML = text; tip.style.display = 'block';
  tip.style.left = Math.min(e.clientX - r.left + 14, r.width - 290) + 'px'; tip.style.top = (e.clientY - r.top + 14) + 'px';
  renderer.domElement.style.cursor = u.type === 'panel' || (u.type === 'part' && !guideDeviceCables(state.cables, u.part.id).length) ? '' : 'pointer';
});

document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
$('search').oninput = e => { state.query = e.target.value; renderList(); };
$('aboutBtn').onclick = () => { const a = $('about'); a.hidden = !a.hidden; $('aboutBtn').setAttribute('aria-expanded', String(!a.hidden)); };
addEventListener('keydown', e => {
  if (e.key === 'Escape' && state.group && e.target.tagName !== 'INPUT') { closeGroup(); return; }
  if (!state.sel || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') { play(false); setStep(state.step + 1); }
  if (e.key === 'ArrowLeft') { play(false); setStep(state.step - 1); }
  if (e.key === 'Escape') { play(false); selectCable(null); }
});

/* ---------------- loop ---------------- */
const sideLabels = [];
const clock = new THREE.Clock();
function loop() {
  framePending = false;
  // The clock may have been idle for minutes before the next route starts.
  const dt = Math.min(0.1, clock.getDelta());
  if (tween) {
    const k = Math.min(1, (performance.now() - tween.start) / tween.ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    camera.position.lerpVectors(tween.p0, tween.p1, e); controls.target.lerpVectors(tween.t0, tween.t1, e);
    if (k >= 1) tween = null;
    redraw = true;
  }
  controls.update();
  const lights = [];
  if (state.sel) {
    const e = cableMeshes.get(state.sel.id)[state.step];
    if (e) {
      /* once per step: wait for the camera, run to the end, rest briefly, then (if playing) next step.
         The light shows the way, so it also runs with "reduced motion"; only the camera flight is skipped then. */
      if (sparkT < 1) { if (!tween) sparkT = Math.min(1, sparkT + dt * SPEEDS[speed] / Math.max(0.05, e.curve.getLength())); }
      else if (state.playing && (sparkHold += dt) > 0.5) { sparkHold = 0; sparkDone(); }
      lights.push([spark.copy(e.curve.getPointAt(Math.min(1, sparkT))), 0.011]);
    }
  }
  if (state.group) { stepRuns(dt); for (const r of runs) lights.push([r.pos, 0.009]); }
  if (tween) invalidate(); else if ((state.sel && (sparkT < 1 || state.playing)) || (state.group && runs.length)) tick();
  if (redraw) {
    redraw = false;
    /* labels appear only when the camera looks at the side they face (within ~65 deg), fading in */
    for (const o of sideLabels) {
      const v = camera.position.clone().sub(o.position).normalize(), d = v.dot(o.userData.normal);
      o.visible = d > 0.42;
      if (o.visible) o.element.style.opacity = String(Math.min(1, (d - 0.42) / 0.2));
    }
    renderer.render(scene, camera); labels.render(scene, camera);
  }
  drawLights(lights);
}

/* rack list, home dashboard and rail: js/racks.js (assets/guide/racks.json + projects/racks.local.json) */
/* loaded lazily: a cached older index.html may lack the racks.js script tag */
async function racksApi() {
  if (!window.WirelensRacks) await new Promise(res => { const t = document.createElement('script'); t.src = 'js/racks.js?v=' + Date.now(); t.onload = t.onerror = res; document.head.appendChild(t); });
  return window.WirelensRacks || { rackList: async () => [], renderHome: () => {}, renderRail: () => {} };
}
let TECHNOTES = GUIDE_TECHNOTES;

/* ---------------- start ---------------- */
(async function start() {
  const { rackList, renderHome, renderRail } = await racksApi();
  if (!RACK && !$('homeMain')) { location.search = '?rack=s10195-r1'; return; }   /* stale page without the home section */
  if (!RACK) {   /* home dashboard: every rack, grouped by project */
    document.body.classList.add('home'); document.title = 'Wirelens · Rack wiring guides';
    renderHome($('homeMain'), await rackList());
    return;
  }
  if ($('rail')) rackList().then(list => renderRail($('rail'), list, RACK, resize));
  try {
    const entry = (await rackList()).find(x => x.id === RACK);
    const res = await fetch(entry && entry.url ? entry.url : 'assets/guide/' + encodeURIComponent(RACK) + '.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.rack = await res.json();
  } catch (err) {
    $('loading').textContent = 'Could not load the rack (' + err.message + '). Open it through a local web server (see README), not as a file.';
    return;
  }
  const r = state.rack;
  G = guideGeom(r); SIDE = G.panelSide || -1;
  TECHNOTES = Object.assign({}, GUIDE_TECHNOTES, r.technotes || {});
  $('title').textContent = 'Rack ' + r.name + ' · customer wiring guide';
  state.cables = guideCables(r);
  resize();
  buildRack(r);
  buildCables();
  $('cadBtn').onclick = () => cadFailed.length ? retryCad() : setCad(!cad.visible);
  loadCad(r).then(showCadFailure);
  setupFrontSeg(); renderChips(); renderList(); applyHighlight(); bomSetup();
  const counts = {}; r.parts.forEach(p => { counts[p.kind] = (counts[p.kind] || 0) + 1; });
  $('about').innerHTML = `<b>Rack ${esc(r.name)}</b> from <i>${esc(r.source)}</i> (${r.from === 'step' ? 'SolidWorks 3D model' : 'front view, scale 1:' + r.scale}). ${counts.ssc || 0} SSCs, ${counts.acdp || 0} ACDPs, ${counts.msm || 0} MSM, ${counts.jb || 0} junction boxes, ${counts.module || 0} modules; ${state.cables.length} cables.
    Routes follow ${Object.keys(TECHNOTES).join(', ')}.<br><b>Draft assumptions</b><ul>${(r.assumptions || GUIDE_ASSUMPTIONS).map(a => '<li>' + esc(a) + '</li>').join('')}</ul>`;
  $('loading').remove();
  const [p, t] = VIEWS.rear(r); camera.position.copy(p); controls.target.copy(t);
  ready = true;
  invalidate();
  const fromHash = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const m = /^(dev|kit)=(.+)$/.exec(id);
    if (m) {
      if (state.group && state.group.key === m[2]) return;
      if (m[1] === 'dev') return openGroup(deviceGroup(m[2]));
      const hr = guideHarnesses(state.rack, state.cables);
      const k = ['type', 'number'].map(by => guideKits(hr, { scope: 'all', by }).find(x => x.code === m[2])).find(Boolean);
      return k && openGroup(kitGroup(k));
    }
    if (id && state.cables.some(c => c.id === id) && (!state.sel || state.sel.id !== id)) selectCable(id, { noplay: true });
  };
  fromHash();
  addEventListener('hashchange', fromHash);
})();
