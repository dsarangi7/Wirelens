"""Builds the 3D wiring guide's CAD layer from a SolidWorks STEP export.

  assets/guide/<name>.glb         the rack, fasteners dropped, meshes decimated and
                                  merged per layer (module, ssc, msm, frame, duct ...)
  assets/guide/<name>.parts.json  measured devices, connectors, panel holders and
                                  posts (mm) for tools/make-guide-rack.js --step

Frame: the STEP's own (SolidWorks) frame, which for the AYK rack subassemblies is
already the guide frame: x to the right seen from the front, y up, z = 0 at the
front face of the modules, negative towards the rear. GLB units are metres.

Needs Python 3.10+ with:  pip install cascadio trimesh numpy fast-simplification scipy (scipy for --hull)
Run from the repo root:
  python tools/step-to-guide.py "<path>/A2045601 S10195 Rack_Subassembly_1.STEP" s10195-r1
then:
  node tools/make-guide-rack.js --step assets/guide/s10195-r1.parts.json s10195-r1
"""
import collections
import json
import os
import re
import sys
import tempfile

import numpy as np
import trimesh

try:
    import fast_simplification
except ImportError:  # decimation is optional
    fast_simplification = None

DROP = re.compile(r'^F\d{4}|PEM|Rivet|Nut_|_Nut|Screw|Button_Head|Socket_Head|Seal_Gasket|Spacer|P4057601|P0678|P4067801', re.I)

# layer -> (name patterns, colour). First match wins; the rest goes to "misc".
LAYERS = [
    ('module', [r'A96AA'], '#44454a'),
    ('conn_dc', [r'Power_Conncector'], '#cad1ee'),
    ('estop', [r'Estop'], '#b11919'),
    ('conn', [r'P0595', r'P0577', r'P0598', r'P4267901', r'LP-16'], '#d6d7db'),
    ('ssc', [r'P0414', r'P0684', r'P0208', r'P0194', r'P0196'], '#efeff1'),
    ('msm', [r'P4138703', r'P41388', r'P4161301', r'^000_', r'P4019601'], '#efeff1'),
    ('acdp', [r'P4193201', r'P4195801'], '#efeff1'),
    ('jb', [r'P4303702', r'P4303802'], '#efeff1'),
    ('panel', [r'P4591901', r'P4302201'], '#c6c1bc'),
    ('trunk', [r'Cable_Trunk', r'Cable_Support'], '#ebebee'),
    ('duct', [r'Cooling_Duct', r'_Duct', r'Duct_', r'P4396401', r'P4473501', r'P4473601', r'P4239'], '#e4e5e9'),
    ('frame', [r'Rack Vertical', r'P4578001', r'Rack_Bottom', r'Top Cover', r'P4578101', r'P4329601', r'P4249604'], '#c6c4c1'),
]
# Real finishes (the same as the SolidWorks master shown in Rack Studio). The STEP files carry SolidWorks' default lilac
# only, so the colour goes by part name: first match wins, then the layer's colour. A project adds its own part numbers in
# its profile: "colours": [["<name regex>", "#rrggbb"], ...] (checked first).
COLOURS = [
    (r'Estop_Base', '#b11919'),                    # red ring
    (r'Estop', '#ffef23'),                         # yellow button
    (r'^000_', '#414144'),                         # MSM screen
    (r'Rack_(Module_)?Shelf(?!.*(SSC|MSM|ACDP|Junction))', '#698737'),     # green module rails
    (r'Rack[_ ]Vertical|Vertical_(F|B|Frame)|^Ver_[FB]', '#9c9ea5'),
    (r'Cooling_Fan|_Fan(?!\w)|Fan_(Shelf|Mount|Cover)', '#9c9ea5'),
    (r'Cooling_Duct|Duct_Polaris|Duct_Horizontal', '#f0f0f2'),
    (r'Top[ _]Cover', '#ebebed'),
    (r'Bottom_Plate|Rack_Base|Base_Part|Server_Rack_Base|Base_B_', '#dde2ec'),
    (r'Busbar', '#b87333'),
    (r'Fuse|Breaker_(SACE|2P)|Miniature_Breaker', '#3a3b40'),
    (r'(Logic|MSM)_Board', '#2f5d3a'),
]
FALLBACK = '#c6c6c6'
CREASE = 30              # degrees: sheet-metal folds stay sharp, rounds stay smooth
FACE_CAP = 500           # decimate any single part above this many faces
HULL = False             # --hull: convex hull for parts still > 3x FACE_CAP after decimation

# --profile <file.json>: part patterns for another rack family, kept with that project:
#   {"drop": "<extra regex of parts to leave out>", "layers": [[layer, [name regexes]], ...], "colours": [[name regex, "#colour"], ...]}
# --axes: STEP axis that becomes guide x, y, z ('-n' = that axis negated, keeps a proper rotation), e.g.
#   'yzx' for STEPs with x = depth (rear at low x), y = along the rack, z = up;
#   '-zyx' for STEPs with y = up, z = along the rack, x = depth.
# --mirror-x module,ssc,acdp,jb: the rack is the mirror image of the CAD (e.g. control box moved to the other end):
#   flip left-right; parts of the listed layers (and parts inside them) keep their own handedness, they only move.
# --keep module,ssc: layers kept at full detail. --front-ports module: measure the raised sockets on each part's front face.
# After rotating, the model is shifted so x, y start at 0 and z = 0 at the module front faces.
AXES = {'xyz': [0, 1, 2], 'yzx': [1, 2, 0], '-zyx': [-3, 1, 0]}   # -n-1 = that axis negated


def layer_of(name):
    for layer, pats, _ in LAYERS:
        if any(re.search(p, name) for p in pats):
            return layer
    return 'misc'


def colour_of(name, layer):
    for pat, c in COLOURS:
        if re.search(pat, name):
            return c
    return dict((k, c) for k, _, c in LAYERS).get(layer, FALLBACK)


def vertex_colour(c):
    """#rrggbb -> COLOR_0 bytes: glTF vertex colours are linear."""
    rgb = np.array(list(bytes.fromhex(c[1:]))) / 255
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    return [int(x) for x in np.rint(lin * 255)] + [255]


def crease_mesh(v, f, angle=CREASE):
    """Mesh with one normal per face corner: the area-weighted mean of the faces around that point within `angle` of this
    face. A plain average rounds every fold, which made flat sheet metal look like a bent mirror."""
    tri = v[f]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]).astype(float)
    area = np.linalg.norm(n, axis=1)
    ok = area > 1e-14
    f, n, area = f[ok], n[ok], area[ok]
    if not len(f):
        return None
    unit = n / area[:, None]
    corner = f.reshape(-1); face = np.repeat(np.arange(len(f)), 3)
    order = np.argsort(corner, kind='stable')
    start = np.flatnonzero(np.r_[True, np.diff(corner[order]) > 0])
    size = np.diff(np.r_[start, len(order)])
    # every corner paired with all corners at the same point
    rep = np.repeat(size, size)
    a = np.repeat(np.arange(len(order)), rep)
    b = np.repeat(np.repeat(start, size), rep) + (np.arange(rep.sum()) - np.repeat(np.cumsum(rep) - rep, rep))
    fa, fb = face[order[a]], face[order[b]]
    near = np.einsum('ij,ij->i', unit[fa], unit[fb]) > np.cos(np.radians(angle))
    out = np.zeros((len(corner), 3))
    for k in range(3):
        out[:, k] = np.bincount(order[a[near]], weights=n[fb[near], k], minlength=len(corner))
    out /= np.maximum(np.linalg.norm(out, axis=1), 1e-20)[:, None]
    key = np.column_stack([corner, np.rint(out * 200).astype(int)])
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return trimesh.Trimesh(v[corner[first]], np.asarray(inv).reshape(-1, 3), vertex_normals=out[first], process=False)


def base_name(g):
    return re.sub(r'(_\d+)+$', '', g)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    global DROP, LAYERS, COLOURS, FACE_CAP
    args = sys.argv[1:]
    opt = {}
    for k in ('--budget', '--profile', '--axes', '--face-cap', '--keep', '--front-ports', '--mirror-x', '--raw'):
        if k in args:
            i = args.index(k); opt[k] = args[i + 1]; del args[i:i + 2]
    if opt.get('--profile'):
        with open(opt['--profile'], encoding='utf-8') as pf:
            prof = json.load(pf)
        DROP = re.compile(DROP.pattern + ('|' + prof['drop'] if prof.get('drop') else ''), re.I)
        base = dict((k, c) for k, _, c in LAYERS)
        LAYERS = [(x[0], x[1], base.get(x[0], FALLBACK)) for x in prof['layers']]     # finishes are the same for every rack
        COLOURS = [tuple(x) for x in prof.get('colours', [])] + COLOURS
    axes = AXES[opt.get('--axes', 'xyz')]
    budgets = dict(module=4000, frame=1000, duct=900, trunk=800, panel=2000, ssc=4000, msm=4000, acdp=2500, jb=2500,
                   estop=1500, conn=350, conn_dc=600, misc=400)
    if '--face-cap' in opt:
        budgets.clear()
    if '--profile' in opt:
        budgets.update(prof.get('budget', {}))
    for pair in filter(None, opt.get('--budget', '').split(',')):
        key, count = pair.split('=')
        budgets[key] = int(count)
    if any(v < 4 for v in budgets.values()):
        raise ValueError('Face budgets must be at least four')
    keep = set(filter(None, opt.get('--keep', '').split(',')))          # layers shown at full detail (no decimation)
    fports = set(filter(None, opt.get('--front-ports', '').split(',')))  # layers whose front sockets are measured
    FACE_CAP = int(opt.get('--face-cap', FACE_CAP))
    mirror = set(filter(None, opt['--mirror-x'].split(','))) if '--mirror-x' in opt else None   # layers that keep their handedness
    global HULL
    HULL = '--hull' in args
    if HULL:
        args.remove('--hull')
    src, name = args[0], args[1]
    out_dir = args[2] if len(args) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'guide')
    os.makedirs(out_dir, exist_ok=True)

    import cascadio
    with tempfile.TemporaryDirectory() as tmp:
        # --raw <file.glb>: keep the slow STEP conversion there, and reuse it next time
        raw = opt.get('--raw') or os.path.join(tmp, 'raw.glb')
        if not os.path.exists(raw):
            cascadio.step_to_glb(src, raw + '.tmp', tol_linear=1.0, tol_angular=0.5)
            os.replace(raw + '.tmp', raw)
        sc = trimesh.load(raw, force='scene', process=False)

    items = []          # (geom name, layer, mesh in world metres)
    for node in sc.graph.nodes_geometry:
        T, g = sc.graph[node]
        m = sc.geometry[g]
        if not isinstance(m, trimesh.Trimesh) or len(m.faces) == 0:
            continue
        w = trimesh.Trimesh(m.vertices, m.faces, vertex_normals=m.vertex_normals, process=False)
        w.apply_transform(T)
        items.append((g, layer_of(g), w))

    if axes != [0, 1, 2]:   # rotate into the guide frame, then shift
        R = np.zeros((4, 4)); R[3, 3] = 1
        for new, old in enumerate(axes):
            R[new, old if old >= 0 else -old - 1] = 1 if old >= 0 else -1
        for _, _, m in items:
            m.apply_transform(R)
        allv = np.vstack([m.bounds for _, _, m in items])
        mods = [m.bounds[1][2] for _, l, m in items if l == 'module']
        shift = np.eye(4)
        shift[:3, 3] = [-allv[:, 0].min(), -allv[:, 1].min(), -(max(mods) if mods else allv[:, 2].max())]
        for _, _, m in items:
            m.apply_transform(shift)
        print('frame: axes', opt.get('--axes'), 'shift (m)', shift[:3, 3].round(4).tolist())

    if mirror is not None:   # --mirror-x: the drawn rack is the CAD's mirror image (devices on the other side)
        allv = np.vstack([m.bounds for _, _, m in items])
        M = np.eye(4); M[0, 0] = -1; M[0, 3] = allv[:, 0].max() + allv[:, 0].min()
        for _, _, m in items:
            m.apply_transform(M)
        # devices keep their real handedness: each listed-layer part, and everything whose centre lies inside it,
        # is flipped back about that part's own centre (it only moves to the mirrored place)
        devs = [m.bounds.copy() for _, l, m in items if l in mirror]
        done = set()
        for b in sorted(devs, key=lambda b: -np.prod(b[1] - b[0])):     # biggest first: a part belongs to one device
            lo, hi = b[0] - 0.01, b[1] + [0.01, 0.01, 0.03]      # front-mounted parts (E-stop ring) stand proud of the face
            c = (b[0][0] + b[1][0]) / 2
            F = np.eye(4); F[0, 0] = -1; F[0, 3] = 2 * c
            for k, (_, l, m) in enumerate(items):
                if k in done or l in ('frame', 'duct', 'trunk', 'panel'):   # rack structure stays mirrored
                    continue
                q = m.bounds.mean(axis=0)
                if np.all(q >= lo) and np.all(q <= hi):
                    m.apply_transform(F); done.add(k)
        mods = [m.bounds[1][2] for _, l, m in items if l == 'module']
        allv = np.vstack([m.bounds for _, _, m in items])
        shift = np.eye(4)
        shift[:3, 3] = [-allv[:, 0].min(), -allv[:, 1].min(), -(max(mods) if mods else allv[:, 2].max())]
        for _, _, m in items:
            m.apply_transform(shift)
        print('frame: mirrored left-right,', len(done), 'parts kept their own handedness; shift (m)', shift[:3, 3].round(4).tolist())

    # ---------- measured parts (mm) ----------
    def bb(m):
        lo, hi = m.bounds * 1000.0
        return [round(float(v), 1) for v in (*lo, *hi)]

    def front_ports(m, depth=25.0, border=15.0, cell=10.0):
        # Raised features on the part's front face (max z): connected 10 mm cells of vertices within
        # `depth` of the front, away from the outer border. Returns blob centres [x, y, front z] in mm.
        v = m.vertices * 1000.0
        lo, hi = v.min(0), v.max(0)
        f = v[(v[:, 2] > hi[2] - depth) & (v[:, 0] > lo[0] + border) & (v[:, 0] < hi[0] - border) & (v[:, 1] > lo[1] + border) & (v[:, 1] < hi[1] - border)]
        cells = {}
        for p in f:
            cells.setdefault((int(p[0] // cell), int(p[1] // cell)), []).append(p)
        seen, blobs = set(), []
        for c in cells:
            if c in seen:
                continue
            stack, pts = [c], []
            seen.add(c)
            while stack:
                a = stack.pop(); pts += cells[a]
                for d in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
                    n = (a[0] + d[0], a[1] + d[1])
                    if n in cells and n not in seen:
                        seen.add(n); stack.append(n)
            q = np.array(pts)
            w = q.max(0) - q.min(0)
            if len(q) >= 12 and 12 <= w[0] <= 60 and 12 <= w[1] <= 60:      # socket-sized
                blobs.append([round(float(x), 1) for x in ((q[:, 0].min() + q[:, 0].max()) / 2, (q[:, 1].min() + q[:, 1].max()) / 2, hi[2])])
        return sorted(blobs, key=lambda b: (b[0], b[1]))

    found = []
    for g, layer, m in items:
        b = bb(m)
        it = {'name': base_name(g), 'layer': layer, 'box': b}
        if layer in fports:
            it['front'] = front_ports(m)
        found.append(it)
    with open(os.path.join(out_dir, name + '.parts.json'), 'w', encoding='utf-8') as f:
        json.dump({
            'format': 'wireflow-step-parts', 'version': 1, 'source': os.path.basename(src), 'units': 'mm',
            'bounds': [round(float(v) * 1000, 1) for v in np.concatenate([
                np.min([m.bounds[0] for _, _, m in items], axis=0), np.max([m.bounds[1] for _, _, m in items], axis=0)])],
            'frame': {'profile': opt.get('--profile', 's10195'), 'axes': opt.get('--axes', 'xyz')},
            'items': [x for x in found if not DROP.search(x['name'])],
        }, f, ensure_ascii=False)

    # ---------- display mesh ----------
    per = {}
    copies = {}
    kept = faces_in = 0
    repeats = collections.Counter((layer, base_name(g)) for g, layer, _ in items if not DROP.search(g))
    for g, layer, m in items:
        if DROP.search(g):
            continue
        faces_in += len(m.faces)
        many = repeats[(layer, base_name(g))]
        cap = max(60, int(budgets.get(layer, FACE_CAP) * min(1, 50 / many)))      # small parts used by the hundred: less detail each
        rgba = vertex_colour(colour_of(g, layer))
        # Share identical, equally oriented fittings. Keep the original layer node.
        # Compare local geometry at sub-micron precision, including crease normals.
        if len(m.faces) > 100:
            centre = m.bounds.mean(axis=0)
            key = (layer, bytes(rgba),
                   hash(m.faces.tobytes()), hash(np.rint((m.vertices - centre) * 1e7).astype('i4').tobytes()),
                   hash(np.rint(m.vertex_normals * 1e5).astype('i4').tobytes()))
            if key in copies:
                first, offsets = copies[key]
                offsets.append(centre - first)
                kept += 1
                continue
            offsets = [np.zeros(3)]
            copies[key] = (centre, offsets)
        else:
            offsets = [np.zeros(3)]
        if len(m.faces) > cap and fast_simplification is not None and layer not in keep:
            # Weld a disposable copy only. Untouched surfaces retain CAD crease normals.
            work = trimesh.Trimesh(m.vertices, m.faces, process=False)
            work.merge_vertices()
            best = None
            for agg in (2, 4, 6, 8):          # gentle first; stronger only while the part stays far above its budget
                v, f = fast_simplification.simplify(work.vertices.astype(np.float32), work.faces.astype(np.int32),
                                                    target_count=cap, agg=agg)
                if not len(f) or len(f) >= len(m.faces if best is None else best[1]) or not np.isfinite(v).all():
                    continue
                if np.max(np.abs(trimesh.Trimesh(v, f, process=False).bounds - m.bounds)) >= 0.002:
                    break
                best = (v, f)
                if len(f) <= cap * 1.3:
                    break
            if best is not None:
                m = crease_mesh(np.asarray(best[0], dtype=float), np.asarray(best[1])) or m
        if HULL and layer in ('misc', 'conn', 'conn_dc') and len(m.faces) > 3 * cap and layer not in keep:
            try:
                h = m.convex_hull
                if len(h.faces) < len(m.faces):
                    m = h
            except (ValueError, RuntimeError):
                pass
        m.visual = trimesh.visual.ColorVisuals(mesh=m, vertex_colors=np.asarray(rgba, dtype=np.uint8))
        per.setdefault(layer, []).append((m, offsets))
        kept += 1

    # ---------- device templates (<name>-<kind>.glb, unit box centred at 0) ----------
    # One whole device: the layer's bodies are grouped into devices by touching boxes, the biggest device is taken,
    # and every non-structural body inside its box (casing, covers, plates, sockets) goes in. A single CAD body is
    # usually one sheet-metal piece open on some side, which looked hollow when stretched over the device box.
    placed = [(l, m, d) for l, es in per.items() for m, offs in es for d in offs]
    def device(kind, tol=0.005):
        boxes = [(m.bounds + d) for l, m, d in placed if l == kind]
        if not boxes:
            return None
        group = list(range(len(boxes)))
        def root(i):
            while group[i] != i:
                group[i] = group[group[i]]; i = group[i]
            return i
        for i in range(len(boxes)):
            for j in range(i):
                if np.all(boxes[i][0] <= boxes[j][1] + tol) and np.all(boxes[j][0] <= boxes[i][1] + tol):
                    group[root(i)] = root(j)
        devs = {}
        for i, b in enumerate(boxes):
            r = root(i)
            devs[r] = b.copy() if r not in devs else np.array([np.minimum(devs[r][0], b[0]), np.maximum(devs[r][1], b[1])])
        return max(devs.values(), key=lambda b: np.prod(b[1] - b[0]))
    for kind in ('module', 'ssc', 'msm', 'acdp', 'jb'):
        box = device(kind)
        if box is None or min(box[1] - box[0]) <= 0:
            continue
        lo, hi = box[0] - 0.002, box[1] + [0.002, 0.002, 0.03]      # the E-stop ring stands proud of the front
        pieces = []
        for l, m, d in placed:
            if l in ('frame', 'duct', 'trunk', 'panel') or (l in ('module', 'ssc', 'msm', 'acdp', 'jb') and l != kind):
                continue
            c = m.bounds.mean(axis=0) + d
            if np.all(c >= lo) and np.all(c <= hi):
                p = m.copy(); p.apply_translation(d); pieces.append(p)
        part = trimesh.util.concatenate(pieces)
        part.vertex_normals = np.vstack([p.vertex_normals for p in pieces])
        part.apply_translation(-(box[0] + box[1]) / 2)
        part.apply_scale(1 / (box[1] - box[0]))
        part.export(os.path.join(out_dir, name + '-' + kind + '.glb'), include_normals=True)
        print(f'  template {kind:6s} {len(pieces):3d} bodies {len(part.faces):6d} faces')

    out = trimesh.Scene()
    faces_out = 0
    for layer, entries in per.items():
        out.graph.update(frame_to=layer, matrix=np.eye(4))
        singles = []
        for n, (m, offsets) in enumerate(entries):
            if len(offsets) == 1:
                singles.append(m)
                continue
            geom = f'{layer}_part{n}'
            out.geometry[geom] = m
            for i, delta in enumerate(offsets):
                out.graph.update(frame_from=layer, frame_to=f'{layer}_{n}_{i}',
                                 matrix=trimesh.transformations.translation_matrix(delta), geometry=geom)
            faces_out += len(m.faces)
        if singles:
            mesh = trimesh.util.concatenate(singles)
            mesh.vertex_normals = np.vstack([a.vertex_normals for a in singles])
            out.add_geometry(mesh, parent_node_name=layer, node_name=layer + '_base', geom_name=layer)
            faces_out += len(mesh.faces)
        print(f'  {layer:8s} {len(entries):4d} unique parts')
    glb = os.path.join(out_dir, name + '.glb')
    out.export(glb, include_normals=True)
    print(f'{kept} parts, faces {faces_in} -> {faces_out}, layers {sorted(per)}')
    print('written', glb, round(os.path.getsize(glb) / 1e6, 1), 'MB')


if __name__ == '__main__':
    main()
