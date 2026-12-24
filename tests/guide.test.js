/* WireFlow — 3D customer wiring guide tests (js/guide-data.js).
 * Uses the S10195 rack built by tools/make-guide-rack.js.
 * Run: node tests/guide.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const D = new Function(fs.readFileSync(path.join(ROOT, 'js', 'guide-data.js'), 'utf8') +
  '\nreturn { GUIDE_INLINE, guideHolderX, guideInlineRadius, GUIDE_TECHNOTES, GUIDE_GEOM, GUIDE_REAR_PORTS, GUIDE_CATS, GUIDE_CONNECTORS, guideGeom, guidePortPos, guideCables, guideRoute, guideLanes, guidePart, guidePosts, guideHarnesses, guideHarnessNo, guideKits, guideDeviceCables, guideCableOD };')();
const rack = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'guide', 's10195.json'), 'utf8'));

let passed = 0; const failed = [];
function ok(name, cond, info) { if (cond) passed++; else failed.push(name + (info ? '  [' + info + ']' : '')); console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (info ? '  [' + info + ']' : '')); }

/* ---------- rack from the DXF ---------- */
const count = k => rack.parts.filter(p => p.kind === k).length;
ok('S10195: 9 SSCs, 3 ACDPs, 1 MSM, 5 junction boxes', count('ssc') === 9 && count('acdp') === 3 && count('msm') === 1 && count('jb') === 5);
ok('S10195: 108 modules = 9 SSCs x 12', count('module') === 108);
ok('S10195: 12 columns at 500 mm pattern', rack.columns.length === 12 && rack.columns.every((x, i) => i === 0 || x - rack.columns[i - 1] === 500));
ok('S10195: 1:50 drawing gives a 6.17 x 2.54 m rack', Math.abs(rack.width - 6169) < 5 && Math.abs(rack.height - 2536) < 5);
const ssc1 = D.guidePart(rack, 'SSC1'), msm = D.guidePart(rack, 'MSM1'), acdp1 = D.guidePart(rack, 'ACDP1');
const dist = (a, b) => Math.hypot((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2, (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
ok('SSC1 is the SSC closest to the MSM (AYK rule)', rack.parts.filter(p => p.kind === 'ssc').every(s => dist(s, msm) >= dist(ssc1, msm)));
ok('ACDP1 is the ACDP closest to the MSM (AYK rule)', rack.parts.filter(p => p.kind === 'acdp').every(s => dist(s, msm) >= dist(acdp1, msm)));
ok('hand-placed parts are marked', rack.parts.filter(p => p.manual).length === 14, String(rack.parts.filter(p => p.manual).length));
ok('no two device boxes overlap by more than 70 mm', (() => {
  const dev = rack.parts.filter(p => p.kind !== 'module');
  for (let i = 0; i < dev.length; i++) for (let j = i + 1; j < dev.length; j++) {
    const a = dev[i], b = dev[j], w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w > 70 && h > 70) return false;
  }
  return true;
})());

/* ---------- cable list ---------- */
const cables = D.guideCables(rack);
const by = {}; cables.forEach(c => { by[c.cat] = (by[c.cat] || 0) + 1; });
ok('66 cables: 10+10 AC, 9 comm, 9 E-stop, 18 DC, 10 customer', cables.length === 66 && by.acP === 10 && by.acB === 10 && by.comm === 9 && by.estop === 9 && by.dc === 18 && by.ext === 10, JSON.stringify(by));
ok('cable ids are unique', new Set(cables.map(c => c.id)).size === cables.length);
ok('every cable end resolves to a port', cables.every(c => [c.from, c.to].every(e => e.ext || D.guidePortPos(rack, e).every(Number.isFinite))));
ok('every cable cites known technotes', cables.every(c => c.tn.length && c.tn.every(t => D.GUIDE_TECHNOTES[t])));
ok('every cable has a known category and connector', cables.every(c => D.GUIDE_CATS[c.cat] && D.GUIDE_CONNECTORS[c.conn]));
const ports = cables.flatMap(c => [c.from, c.to]).filter(e => !e.ext).map(e => e.dev + '.' + e.port);
ok('no port carries two cables', new Set(ports).size === ports.length);
ok('MSM SSC n P and Estop n go to SSC n (TN0163)', cables.filter(c => c.cat === 'comm' || c.cat === 'estop').every(c => {
  const n = c.to.dev.slice(3); return c.from.port === (c.cat === 'comm' ? 'SSC' + n + 'P' : 'Estop' + n);
}));
ok('MSM SSC n B ports stay unwired (TN0163)', !ports.some(p => /^MSM1\.SSC\dB$/.test(p)));
ok('SSC Comm P is used, Comm B is not', ports.filter(p => /\.CommP$/.test(p)).length === 9 && !ports.some(p => /\.CommB$/.test(p)));
const feeds = {}; cables.filter(c => c.cat === 'acP' && c.to.dev.startsWith('SSC')).forEach(c => { feeds[c.from.dev] = (feeds[c.from.dev] || 0) + 1; });
ok('each ACDP feeds exactly 3 SSCs (ACDP has SSC1-3 ports)', Object.values(feeds).length === 3 && Object.values(feeds).every(n => n === 3), JSON.stringify(feeds));
ok('P and B of one SSC come from the same ACDP slot', cables.filter(c => c.cat === 'acP' && c.to.dev.startsWith('SSC')).every(p => {
  const b = cables.find(c => c.id === p.to.dev + '-acB'); return b && b.from.dev === p.from.dev && b.from.port === p.from.port.replace(/P$/, 'B');
}));
ok('MSM Power P/B come from ACDP1 MSM P/B (TN0159)', ['P', 'B'].every(v => { const c = cables.find(x => x.id === 'MSM-ac' + v); return c && c.from.dev === 'ACDP1' && c.from.port === 'MSM' + v; }));
ok('ACDP feeds stay short: no SSC more than 3 columns from its ACDP', cables.filter(c => c.cat === 'acP' && c.to.dev.startsWith('SSC')).every(c => {
  const a = D.guidePart(rack, c.from.dev), s = D.guidePart(rack, c.to.dev); return Math.abs((a.x0 + a.x1) / 2 - (s.x0 + s.x1) / 2) <= 1550;
}));
const jbUse = {}; cables.filter(c => c.cat === 'dc').forEach(c => { jbUse[c.to.dev] = (jbUse[c.to.dev] || 0) + 1; });
ok('each junction box takes at most 2 SSCs (4 sockets)', Object.values(jbUse).every(n => n <= 4 && n % 2 === 0), JSON.stringify(jbUse));
ok('DC polarity: B+ to P n +, B- to P n -', cables.filter(c => c.cat === 'dc').every(c => c.from.port.slice(-1) === c.to.port.slice(-1)));
const ext = cables.filter(c => c.cat === 'ext');
ok('customer cables: 6 AC PowerIn (3 ACDPs x P/B) + Cloud, EMS, PCS, RemotE', ext.filter(c => /ACIn[PB]$/.test(c.from.port)).length === 6 && ['Cloud', 'EMS', 'PCS', 'RemoteE'].every(p => ext.some(c => c.from.port === p)));
ok('customer cables have distinct holders', new Set(ext.map(c => c.holder.y + ',' + c.holder.z)).size === ext.length);
ok('power holders use the 2 mm pad, communication the 5 mm pad', ext.every(c => c.holder.pad === (c.conn === 'LP16-3' ? 2 : 5)));

/* ---------- routes ---------- */
const lanes = D.guideLanes(cables);
const routes = new Map(cables.map(c => [c.id, D.guideRoute(rack, c, lanes.get(c.id))]));
ok('every route has legs with finite points', [...routes.values()].every(r => r.length >= 2 && r.every(l => l.pts.length >= 2 && l.pts.every(p => p.length === 3 && p.every(Number.isFinite)))));
ok('every leg has a rule and a technote', [...routes.values()].every(r => r.every(l => l.rule.length > 10 && D.GUIDE_TECHNOTES[l.tn])));
ok('legs join end to start', [...routes.values()].every(r => r.every((l, i) => i === 0 || Math.hypot(...l.pts[0].map((v, k) => v - r[i - 1].pts[r[i - 1].pts.length - 1][k])) < 1)));
ok('routes start at the from-port', cables.filter(c => !c.to.ext || true).every(c => {
  const p = D.guidePortPos(rack, c.from), q = routes.get(c.id)[0].pts[0]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1;
}));
ok('device-to-device routes end at the to-port', cables.filter(c => !c.to.ext).every(c => {
  const r = routes.get(c.id), p = D.guidePortPos(rack, c.to), q = r[r.length - 1].pts.slice(-1)[0]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1;
}));
const G = D.GUIDE_GEOM;
ok('rear routes stay behind the rear faces (except in the end bay at the signal panel and the TN0160 loop over the SSC top)', cables.filter(c => !c.front).every(c => routes.get(c.id).every(l => l.customer || /over the top of the SSC/.test(l.rule) || l.pts.every(p => p[0] < 85 || p[2] <= G.zFace - G.portOut + 0.5))));
ok('SSC exits loop over the top of the SSC (TN0160 Fig. 1/2): up at the rear, forward to the front edge, across, back to the rear', cables.filter(c => !c.front && /^SSC/.test(c.to.dev || '')).every(c => {
  const r = routes.get(c.id), loop = r.find(l => /over the top of the SSC/.test(l.rule));
  if (!loop) return false;
  const s = rack.parts.find(p => p.id === c.to.dev), P = loop.pts, zs = P.map(p => p[2]);
  const z0 = s.z0 != null ? s.z0 : G.zFace, z1 = s.z1 != null ? s.z1 : 0;
  return P.every(p => p[1] >= s.y1 - 1) && Math.max(...zs) > z0 + 0.6 * (z1 - z0) && Math.abs(P[0][2] - P[P.length - 1][2]) < 1;
}));
ok('MSM cables start with the service loop over the MSM (TN0163)', cables.filter(c => c.from.dev === 'MSM1').every(c => {
  const r = routes.get(c.id); return /Service loop/.test(r[1].rule) && r[1].pts.some(p => p[1] > msm.y1);
}));
ok('SSC cables pass over the top of the SSC (TN0160)', cables.filter(c => !c.front && (c.to.dev || '').startsWith('SSC')).every(c => {
  const s = D.guidePart(rack, c.to.dev); return routes.get(c.id).some(l => l.pts.some(p => p[1] > s.y1 && Math.abs(p[0] - (s.x0 + s.x1) / 2) < 260));
}));
ok('customer routes: bottom panel, riser, holder, then customer cable (TN0160/TN0163)', ext.every(c => {
  const r = routes.get(c.id), n = r.length;
  return r[n - 1].customer && r[n - 2].holder && /bottom panel/.test(r[n - 4].rule) && /vertical bracket/.test(r[n - 3].rule)
    && r[n - 4].pts.every(p => p[1] < G.bottomY + 40);
}));
ok('the holder leg ends on the Signal Inter-Connection Panel, rising into an upright inline connector from below (TN0160 Fig. 5)', ext.every(c => { const r = routes.get(c.id), l = r[r.length - 2], P = l.pts, e = P[P.length - 1], b = P[P.length - 2];
  return Math.abs(Math.abs(e[0] - G.panelX) - D.GUIDE_INLINE.out) < 0.5 && Math.abs(b[0] - e[0]) < 0.5 && Math.abs(b[2] - e[2]) < 0.5 && b[1] < e[1] - 20; }));
ok('customer cables leave the top of the inline connector', ext.every(c => { const P = routes.get(c.id).slice(-1)[0].pts; return P[1][1] > P[0][1] + 20 && Math.abs(P[1][0] - P[0][0]) < 0.5; }));
ok('ACDP cables go to the side sheet metal first (TN0159)', cables.filter(c => c.from.dev.startsWith('ACDP')).every(c => /side sheet metal/.test(routes.get(c.id)[0].rule)));
ok('DC routes start with the inverter lock-out (TN0162)', cables.filter(c => c.cat === 'dc').every(c => /Lock out the power from the inverter/.test(routes.get(c.id)[0].rule)));
ok('routes are deterministic', JSON.stringify(cables.map(c => D.guideRoute(rack, c, lanes.get(c.id)))) === JSON.stringify([...routes.values()]));

/* ---------- port labels = names printed on the panels (technote figures) ---------- */
const PRINTED = {
  ssc: ['PowerP', 'PowerB', 'CommP', 'CommB', 'Ext-HVIL', 'Cooling Fan', 'Estop'],                                  /* TN0160 SSC rear panel */
  acdp: ['SSC3 B', 'SSC3 P', 'SSC2 B', 'SSC2 P', 'SSC1 B', 'SSC1 P', 'MSM B', 'MSM P', 'AC PowerIn B', 'AC PowerIn P'], /* TN0159 Fig. 2 */
  msm: ['Cloud', 'EMS', 'PCS', 'Spare', 'Estop1', 'Estop2', 'Estop3', 'Estop4', 'Estop5', 'Estop6', 'Estop7', 'Estop8', 'Estop9',
    'DryContact', 'Ex.FanFB', 'RemotE', 'PowerP', 'PowerB', 'Valve1', 'Valve2'].concat([1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(n => ['SSC ' + n + 'P', 'SSC ' + n + 'B'])), /* TN0163 MSM rear panel */
};
ok('port labels are exactly the printed panel names (SSC, ACDP, MSM)', Object.keys(PRINTED).every(k => {
  const a = D.GUIDE_REAR_PORTS[k].map(t => t.label).sort(), b = PRINTED[k].slice().sort(); return a.length === b.length && a.every((x, i) => x === b[i]);
}));
ok('cable titles name ports by their printed labels', cables.filter(c => c.cat !== 'dc').every(c => [c.from, c.to].every(e => {
  if (e.ext) return true;
  const p = D.guidePart(rack, e.dev), t = D.GUIDE_REAR_PORTS[p.kind].find(x => x.id === e.port); return c.title.includes(t.label);
})));

/* ---------- rack 1 from the SolidWorks STEP (tools/step-to-guide.py + --step) ---------- */
const r1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'guide', 's10195-r1.json'), 'utf8'));
const n1 = k => r1.parts.filter(p => p.kind === k).length;
const G1 = D.guideGeom(r1);
ok('R1: 9 SSCs, 3 ACDPs, 2 MSMs, 5 junction boxes, 108 modules', n1('ssc') === 9 && n1('acdp') === 3 && n1('msm') === 2 && n1('jb') === 5 && n1('module') === 108);
ok('R1: CAD model and identity alignment', r1.model && /s10195-r1\.glb$/.test(r1.model.url) && r1.model.matrix.join() === '1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1'
  && fs.existsSync(path.join(ROOT, r1.model.url)));
ok('R1: every device has a rear face behind the front (z0 < 0)', r1.parts.every(p => p.z0 < -100 && p.z1 > -5));
const m1 = D.guidePart(r1, 'MSM1'), d1 = (a, b) => Math.hypot((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2, (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
ok('R1: SSC1 / ACDP1 closest to MSM1 (AYK rule)', ['ssc', 'acdp'].every(k => r1.parts.filter(p => p.kind === k).every(s => d1(s, m1) >= d1(D.guidePart(r1, k.toUpperCase() + '1'), m1))));
ok('R1: every SSC has the 7 measured rear sockets in TN0160 order (rear view, left to right)', r1.parts.filter(p => p.kind === 'ssc').every(s => {
  const ids = ['PowerP', 'PowerB', 'CommP', 'CommB', 'ExtHVIL', 'CoolingFan', 'Estop'];
  return ids.every(id => s.ports[id] && s.ports[id][2] < s.z0) && ids.every((id, i) => i === 0 || s.ports[id][0] < s.ports[ids[i - 1]][0]);
}));
ok('R1: front DC sockets: SSC String+, Bus+, Bus-, String- from the left; junction box Bus+ / Bus-', r1.parts.filter(p => p.kind === 'ssc').every(p => ['S+', 'B+', 'B-', 'S-'].map(k => p.labels[k]).join() === 'String+,Bus+,Bus-,String-' && ['S+', 'B+', 'B-', 'S-'].every((k, i, a) => !i || p.ports[k][0] > p.ports[a[i - 1]][0])) && r1.parts.filter(p => p.kind === 'jb').every(p => Object.values(p.labels).filter(l => /^Bus[+-]$/.test(l)).length >= 2));
const c1 = D.guideCables(r1), L1 = D.guideLanes(c1);
const by1 = {}; c1.forEach(c => { by1[c.cat] = (by1[c.cat] || 0) + 1; });
ok('R1: same 66 cables as the technotes give', c1.length === 66 && by1.dc === 18 && by1.ext === 10, JSON.stringify(by1));
ok('R1: junction box Bus+ / Bus- go to the SSC Bus+ / Bus- (labels match at both ends)', c1.filter(c => c.cat === 'dc').every(c => D.guidePart(r1, c.from.dev).labels[c.from.port] === D.guidePart(r1, c.to.dev).labels[c.to.port]));
const R1 = new Map(c1.map(c => [c.id, D.guideRoute(r1, c, L1.get(c.id))]));
ok('R1: every route is continuous and ends at its port', c1.every(c => {
  const r = R1.get(c.id); if (!r.every((l, i) => i === 0 || Math.hypot(...l.pts[0].map((v, k) => v - r[i - 1].pts[r[i - 1].pts.length - 1][k])) < 1)) return false;
  if (c.to.ext) return true;
  const p = D.guidePortPos(r1, c.to), q = r[r.length - 1].pts.slice(-1)[0]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1;
}));
ok('R1: rear runs stay inside the rack (between the front and the rear trays)', c1.filter(c => !c.front).every(c => R1.get(c.id).every(l => l.customer || l.pts.every(p => p[2] < 0 && p[2] >= G1.zBracket - 40 && p[0] > -1 && p[0] < r1.width + 60))));
ok('R1: runs behind a device stay in its own slot (below the part above)', c1.filter(c => !c.front && !c.to.ext).every(c => {
  const r = R1.get(c.id), f = D.guidePart(r1, c.from.dev), t = D.guidePart(r1, c.to.dev);
  const under = (d, legs) => !d.slotTop || legs.every(l => l.pts.every(p => p[1] < d.slotTop));
  return under(f, r.slice(0, 1)) && under(t, r.filter(l => l.rule.startsWith('At ' + t.id + ':')));
}));
const ext1 = c1.filter(c => c.cat === 'ext');
ok('R1: customer cables go to the measured holders on the right-end panel', G1.panelSide === 1 && ext1.filter(c => !c.holder.extra).length === r1.holders.length
  && ext1.every(c => { const r = R1.get(c.id), l = r[r.length - 2]; return l.holder && Math.abs(Math.abs(l.pts[l.pts.length - 1][0] - r1.holders[0].x) - D.GUIDE_INLINE.out) < 0.5; }));
ok('R1: holders beyond the CAD ones are flagged for confirmation', ext1.filter(c => c.holder.extra).every(c => /confirm its position/.test(R1.get(c.id).slice(-2)[0].rule)));
ok('R1: customer cables leave down the cable trunk', ext1.every(c => R1.get(c.id).slice(-1)[0].pts.some(p => Math.abs(p[0] - r1.trunk.x) < 1 && p[1] < r1.trunk.y0 + 50)));

ok('geom.posts: explicit post list overrides the evenly spaced pattern', (() => { const G = D.guidePosts; return G({ width: 3000, geom: { posts: [156, 684, 1712, 2240] } }).join() === '156,684,1712,2240' && G({ width: 1000, geom: { postX0: 100, postPitch: 400 } }).join() === '100,500,900'; })());

/* harness list (Harnesses tab) */
{ const hr = D.guideHarnesses(rack), cs = D.guideCables(rack), L = D.guideLanes(cs);
  ok('harness list: one row per cable, lengths positive and rounded up to 10 mm', hr.length === cs.length && hr.every(h => h.length > 0 && h.length % 10 === 0));
  ok('harness list: length = in-rack route only (customer legs excluded)', (() => { const c = cs.find(x => x.holder), legs = D.guideRoute(rack, c, L.get(c.id));
    const sum = ls => ls.reduce((n, l) => n + l.pts.slice(1).reduce((m, p, i) => m + Math.hypot(p[0] - l.pts[i][0], p[1] - l.pts[i][1], p[2] - l.pts[i][2]), 0), 0);
    const h = hr.find(x => x.id === c.id); return h.length === Math.ceil(sum(legs.filter(l => !l.customer)) / 10) * 10 && h.length < Math.ceil(sum(legs) / 10) * 10; })());
  ok('harness number: from the holder P/N, "AYK P/N" or "Harness number" facts, blank when not numbered', D.guideHarnessNo({ holder: { pn: 'H1234501' } }) === 'H1234501'
    && D.guideHarnessNo({ facts: [['Harness number', 'H1234502']] }) === 'H1234502' && D.guideHarnessNo({ facts: [['Harness number', '– (not numbered)']] }) === ''); }

/* harness kit (Kit tab) and device view */
{ const R = (id, harness, cat, part, len, front) => ({ id, harness, cat, part, length: len, front: !!front, assumed: false });
  const rows = [R('a', 'H1000001', 'dc', 'link', 350, 1), R('b', 'H1000001', 'dc', 'link', 360, 1), R('c', '', 'dc', 'link', 400, 1), R('d', '', 'dc', 'link', 430, 1),
    R('e', '', 'dc', 'link', 900, 1), R('f', '', 'comm', 'cat6', 400, 1), R('g', 'H1000002', 'acP', 'power', 2000, 0)];
  const k = D.guideKits(rows, { scope: 'front' });
  ok('kit: numbered cables group by harness number, with quantity and an example cable', k[0].code === 'H1000001' && k[0].qty === 2 && k[0].rep === 'a' && k[0].ids.join() === 'a,b');
  ok('kit: unnumbered cables group by type and length (within 60 mm), coded T1, T2 ...', k.filter(x => !x.harness).map(x => x.code + ':' + x.qty + ':' + x.length).join() === 'T1:1:400,T2:2:400,T3:1:900'
    && k.find(x => x.code === 'T2').ids.join() === 'c,d');
  ok('kit: scope front / rear / all', D.guideKits(rows, { scope: 'rear' }).map(x => x.code).join() === 'H1000002' && D.guideKits(rows).length === k.length + 1);
  ok('kit: every cable of the rack is in exactly one kit', (() => { const hr = D.guideHarnesses(rack), all = D.guideKits(hr).flatMap(x => x.ids);
    return all.length === hr.length && new Set(all).size === hr.length; })());
  const T = (id, harness, cat, a, b, len) => Object.assign(R(id, harness, cat, 'x', len, 1), { ends: [a, b] });
  const kt = D.guideKits([T('a', 'H1000001', 'dc', 'module', 'module', 350), T('b', 'H1000002', 'dc', 'module', 'module', 900), T('c', '', 'dc', 'module', 'ssc', 700),
    T('d', 'H1000003', 'comm', 'module', 'module', 350)], { by: 'type' });
  ok('kit by type: what the cable connects, whatever its number; lists the numbers', kt[0].name === 'Module ↔ module · DC' && kt[0].qty === 2 && kt[0].numbers.join() === 'H1000001,H1000002'
    && kt[0].length === 350 && kt[0].lengthMax === 900 && kt.length === 3);
  ok('kit by type: every cable of the rack is in exactly one group', (() => { const hr = D.guideHarnesses(rack), all = D.guideKits(hr, { by: 'type' }).flatMap(x => x.ids);
    return all.length === hr.length && new Set(all).size === hr.length && hr.every(h => h.ends.length === 2); })());
  const cs = D.guideCables(rack), dv = D.guideDeviceCables(cs, 'SSC1');
  ok('device view: every cable on SSC1, with the end that is on it', dv.length === cs.filter(c => c.from.dev === 'SSC1' || c.to.dev === 'SSC1').length && dv.length >= 4
    && dv.every(d => cs.find(c => c.id === d.id)[d.end].dev === 'SSC1')); }

/* rack navigation (js/racks.js): home dashboard and rail grouping */
const NAV = require(path.join(__dirname, '..', 'js', 'racks.js'));
const pubList = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'guide', 'racks.json'), 'utf8'));
const navDemo = [{ id: 'a', label: 'X1 · Bank 1 · local', url: 'p/a.json' }, { id: 'b', label: 'Plain rack' },
  { id: 'c', label: 'X1 · Type B', project: 'X1', group: 'Battery racks', title: 'Type B', desc: '7 SSC' }, { id: 'd', label: 'X2 · rack', project: 'X2' }];
const nav = NAV.rackGroups(navDemo);
ok('racks: grouped by project in order of first appearance', nav.map(p => p.project).join() === 'X1,Racks,X2');
ok('racks: label without fields splits into project and title, "· local" dropped and flagged', (() => { const r = NAV.rackInfo(navDemo[0]); return r.project === 'X1' && r.title === 'Bank 1' && r.local && r.group === 'Racks'; })());
ok('racks: explicit project / group / title win', nav[0].groups.map(g => g.name).join() === 'Racks,Battery racks' && nav[0].groups[1].racks[0].title === 'Type B');
ok('racks: search matches title, group or description, case-insensitive', NAV.rackGroups(navDemo, 'ssc').length === 1 && NAV.rackGroups(navDemo, 'BATTERY')[0].groups[0].racks[0].id === 'c' && NAV.rackGroups(navDemo, 'zzz').length === 0);
ok('racks: every published rack has a project, group and title, and its JSON exists', pubList.every(x => x.project && x.group && x.title && fs.existsSync(path.join(__dirname, '..', 'assets', 'guide', x.id + '.json'))));

/* ---------- cable thickness and grommet holes ---------- */
{
  const od = (cat, spec, x) => D.guideCableOD(Object.assign({ cat, facts: spec ? [['Bend radius', '10 × OD = R80'], ['Cable spec', spec]] : [] }, x || {}));
  ok('cable thickness: from the spec text (max, range, tolerance), an explicit od first, else by category', od('dc', '1×95 mm², OD 18.5 mm max') === 18.5 && od('acP', '3×1.5 mm², OD 9–12 mm') === 10.5 &&
    od('comm', 'OD 8.0 ± 0.5 mm') === 8 && od('estop', 'OD 5-9 mm. Pin 1') === 7 && od('dc', '', { od: 22 }) === 22 && od('dc') === 18.5 && od('comm') === 8 && Object.keys(D.GUIDE_CATS).every(k => od(k) > 4));
  const r1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'guide', 's10195-r1.json'), 'utf8')), cs = D.guideCables(r1), ln = D.guideLanes(cs);
  const c = cs.find(x => x.cat === 'comm' && D.guidePart(r1, x.to.dev).kind === 'ssc' && D.guidePart(r1, x.from.dev).kind === 'msm'), pts = r => D.guideRoute(r, c, ln.get(c.id));
  const before = JSON.stringify(pts(r1)), h = JSON.parse(JSON.stringify(r1)), holes = [];
  for (const e of [c.from, c.to]) { const d = D.guidePart(h, e.dev), q = D.guidePortPos(h, e); const o = { x: q[0] + 60, y: d.y1 - 25, z: d.z0 - 20, n: 4 }; d.holes = { [e.port]: o }; d.holePlate = { of: 7, zr: d.z0 - 60 }; d.loopZ = d.z1 - 30; holes.push(o); }
  const legs = pts(h), segs = legs.flatMap(l => l.pts.slice(1).map((b, i) => [l.pts[i], b]));
  const through = o => segs.some(([a, b]) => { if ((a[2] - o.z) * (b[2] - o.z) >= 0) return false; const k = (o.z - a[2]) / (b[2] - a[2]); return Math.hypot(a[0] + (b[0] - a[0]) * k - o.x, a[1] + (b[1] - a[1]) * k - o.y) < 14; });
  ok('grommet holes: a rack with measured holes sends the cable through its hole at both ends, and the steps name it', holes.every(through) && legs.filter(l => /hole 4 of 7, counted from the left seen from the rear/.test(l.rule)).length === 2);
  ok('grommet holes: the route stays in one piece; racks without holes keep the old rules', legs.every((l, i) => !i || l.pts[0].every((v, k) => Math.abs(v - legs[i - 1].pts[legs[i - 1].pts.length - 1][k]) < 0.01)) && !/hole \d of/.test(before) && JSON.stringify(pts(r1)) === before);
}
/* racks whose bundles run beside the posts, with bent hole plates, cable trunks beside the ACDP and a shelf below the junction box */
{
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'guide', 's10195-r1.json'), 'utf8')), cs = D.guideCables(base), ln = D.guideLanes(cs);
  const kind = (r, e) => (D.guidePart(r, e.dev) || {}).kind, route = (r, c) => D.guideRoute(r, c, ln.get(c.id)), flat = legs => legs.flatMap(l => l.pts);
  const joined = legs => legs.every((l, i) => !i || l.pts[0].every((v, k) => Math.abs(v - legs[i - 1].pts[legs[i - 1].pts.length - 1][k]) < 0.01));
  const beside = JSON.parse(JSON.stringify(base)), posts = D.guidePosts(base);
  beside.geom.clampX = posts.flatMap(x => [x - 45, x + 45]);
  const c = cs.find(x => x.cat === 'comm' && kind(base, x.from) === 'msm' && kind(base, x.to) === 'ssc'), b = route(beside, c), long = flat(b).filter((q, i, a) => i && Math.abs(q[1] - a[i - 1][1]) > 200 && Math.abs(q[0] - a[i - 1][0]) < 1);
  ok('bundles beside the posts: long vertical runs use geom.clampX, not the post itself, and the steps say so', joined(b) && b.some(l => /beside the rack post, tied to the horizontal cross bars/.test(l.rule)) && !b.some(l => /vertical cable clamp/.test(l.rule) && l.tn === 'TN0160') &&
    long.filter(q => q[2] < -600).every(q => posts.every(x => Math.abs(q[0] - x) > 20)));
  const bent = JSON.parse(JSON.stringify(beside)), d = D.guidePart(bent, c.to.dev), q = D.guidePortPos(bent, c.to);
  d.holes = { [c.to.port]: { x: q[0] + 60, y: d.y1 - 25, z: d.z0 - 60, n: 2, xt: q[0] + 20 } }; d.holePlate = { of: 4, zr: d.z0 - 100, zf: d.z0 - 27, what: 'square bushing in the plate' }; d.loopZ = d.z1 - 20; d.loopY = d.y1 + 12;
  const t = route(bent, c), P = flat(t);
  ok('grommet holes: a plate bent forward is passed in front of its edge, the clips set the height of the loop, the hole keeps its own name', joined(t) && t.some(l => /square bushing in the plate behind the SSC: hole 2 of 4/.test(l.rule)) &&
    P.some(v => Math.abs(v[1] - (d.y1 + 12)) < 6 && v[2] > d.z1 - 60) && !P.some(v => Math.abs(v[0] - q[0]) < 1 && v[1] > q[1] + 5 && v[2] < d.holePlate.zf) && P.some(v => Math.abs(v[0] - (q[0] + 20)) < 6 && v[2] > d.z1 - 60));
  const ac = cs.find(x => x.cat === 'acP' && kind(base, x.from) === 'acdp' && kind(base, x.to) === 'ssc'), side = JSON.parse(JSON.stringify(base)), A = D.guidePart(side, ac.from.dev);
  A.sideTrunks = [A.x0 - 15, A.x1 + 15].map(x => ({ x, y: A.y0 - 40, z0: -640, z1: -300 }));
  const st = route(side, ac), inT = flat(st).filter(v => A.sideTrunks.some(k => Math.abs(v[0] - k.x) < 9 && Math.abs(v[1] - k.y) < 15));
  ok('ACDP: with a cable trunk on each side the wires go in at its front end and out at the rear', joined(st) && /to the cable trunk on the (left|right) side, through the trunk to the rear/.test(st[0].rule) && Math.max(...inT.map(v => v[2])) > -300 && Math.min(...inT.map(v => v[2])) < -640 && !/cable trunk on the/.test(route(base, ac)[0].rule));
  const jb = JSON.parse(JSON.stringify(base)), J = jb.parts.find(x => x.kind === 'jb'), hv = { id: 'T-hvil', cat: 'hvil', from: { dev: J.id, port: 'T' }, to: ac.to, facts: [] };
  J.ports = Object.assign({}, J.ports, { T: [J.x0 + 40, J.y0 + 40, J.z0 - 15] }); const down = flat(D.guideRoute(jb, hv, 0)); J.exitY = J.y0 + 40; const back = D.guideRoute(jb, hv, 0);
  ok('junction box: straight back from the socket when the shelf below closes the way down', down[2][1] < J.y0 && Math.abs(flat(back)[2][1] - (J.y0 + 40)) < 10 && /straight back/.test(back[0].rule));
}
/* inline connectors stand inside the panel holders (saddles closed on the outside) */
{
  const seat = (box, side) => D.guideHolderX(box, side) + side * D.GUIDE_INLINE.out;
  ok('panel holders: the connector axis is the seat inside the holder, on either side of the rack', Math.abs(seat([95, 0, 0, 137.5, 27, 44], -1) - 114.2) < 0.11 && Math.abs(seat([733, 0, 0, 775.5, 27, 44], 1) - 756.3) < 0.11 && Math.abs(seat([0, 0, 0, 35, 24, 52], 1) - 13) < 0.11);
  ok('panel holders: the connector fills the seat inside its silicone pad', D.guideInlineRadius(2) === 13 && D.guideInlineRadius(5) === 11);
  const R = { ...r1, holders: [{ x: 100, y: 1000, z: -200, n: 1 }, { x: 100, y: 1065, z: -250, n: 2 }, { x: 100, y: 1065, z: -350, n: 3 }] };
  const low = h => D.guideRoute(R, { ...ext1[0], legs: undefined, holder: { ...h, pad: 2 } }, 2).find(l => l.holder).pts[0][1];
  ok('panel holders: cables of both rows run below the lower row, whatever the numbering', R.holders.every(h => low(h) < 1000 - D.GUIDE_INLINE.half - 20 && low(h) > 900));
}
/* signal panel with cable guides and a tray at each edge: AYK at the rear, customer at the front, from opposite ends (opt-in) */
{
  const px = Math.max(...D.guidePosts(r1)), hold = up => ({ x: px + 100, y: 1000, z: -400, n: 1, pad: 2, side: 1, guide: { xt: px + 116, az: -700, ay: 1000 + up * 150, xr: px + 116, cy: 1000 - up * 200, cz: -60, ce: 1000 + up * 150, xi: px - 60, ye: 70, ze: -720, yt: 700 } });
  const go = (up, more) => { const h = hold(up); Object.assign(h.guide, more); return D.guideRoute(r1, { ...ext1[0], legs: undefined, holder: h }, 0); };
  const at = up => { const L = go(up), k = L.findIndex(l => l.holder), A = L[k].pts, C = L[k + 1].pts, e = A[A.length - 1]; return { L, A, C, e, from: Math.sign(A[A.length - 2][1] - e[1]), cust: Math.sign(C[1][1] - e[1]), rule: L[k].rule }; };
  const U = at(1), W = at(-1);
  ok('guided panel: AYK cable from above and the customer cable from below, or the other way round', U.from === 1 && U.cust === -1 && /DOWN into the top/.test(U.rule) && W.from === -1 && W.cust === 1 && /UP into the bottom/.test(W.rule));
  ok('guided panel: AYK cable in the rear tray, customer cable in the front tray, both end in the holder', [U, W].every(q => q.A[0][2] === -700 && q.C.some(p => p[2] === -60) && q.L[q.L.length - 1].customer && Math.hypot(q.e[0] - px - 116, q.e[1] - 1000, q.e[2] + 400) < 0.01));
  ok('guided panel: the legs join up from the port to the connector', [U, W].every(q => q.L.slice(1, -1).every((l, i) => Math.hypot(...l.pts[0].map((v, k) => v - q.L[i].pts[q.L[i].pts.length - 1][k])) < 0.01)));
  const way = more => { const L = go(1, more); return { y: v => L.some(l => !l.customer && l.pts.some(p => Math.abs(p[1] - v) < 6)), t: L.map(l => l.rule).join(' ') }; };
  const inner = way({ xi: 1e5 }), brace = way({ xi: 0, yo: 300 }), jog = way({ xi: 0, yj: 240 });
  ok('guided panel: out just above the bottom beam; from the rack-end post past the diagonal brace (above it, or on its inner side)', inner.y(70) && /along the bottom panel/.test(inner.t) && /just above the bottom beam/.test(inner.t)
    && brace.y(300) && !brace.y(70) && /above the lowest brace/.test(brace.t) && jog.y(240) && jog.y(70) && /inner side of the diagonal brace/.test(jog.t));
}

console.log('\n' + (failed.length ? 'FAILED ' + failed.length + ':\n  ' + failed.join('\n  ') : 'Guide tests passed: ' + passed));
process.exitCode = failed.length ? 1 : 0;
