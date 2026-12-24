---
name: wirelens
description: Build and extend Wirelens, the interactive 3D customer wiring guide for AYK battery racks (three.js page + technote routing rules). Use when adding a rack from a SolidWorks STEP or DXF, changing cable/routing rules from the AYK technotes, or fixing the 3D viewer.
---

# Wirelens: working knowledge

Project root: `G:\WiringTool\Wirelens` (copied from WireFlow's `wiring-guide.html`).
Run: `python -m http.server 8090 --bind 127.0.0.1` in the root, then open `http://127.0.0.1:8090/?rack=<id>`.
Test: `node tests/guide.test.js` (87 checks) and `node tests/admin.test.js` (11). Keep them green; add checks for every new rack.

## Conventions
- Pure front end, no build. Classic script `js/guide-data.js` (globals, `module.exports` for Node) loads before the ES module `js/guide3d.js`.
- three.js **0.160.0** in `js/lib/three-0.160.0/` via importmap (no CDN: slow in China): OrbitControls, CSS2DRenderer, GLTFLoader, meshopt decoder.
- Loading speed: after every GLB build run `node tools/shrink-glb.js <file.glb>` (meshopt, about 5x smaller, same triangles; skips
  compressed files; `npm install` in `tools/offline` first). `batchCopies` in guide3d.js draws repeated parts as instances;
  `layerOf` turns `duct_2_14` into `duct` (opacity per layer). Data deploys keep the date of unchanged files, so browsers keep them.
- Engine code (guide-data.js) is deterministic, pure and in **mm**. The scene is in metres (`MM = 0.001`).
- English-only UI. Commit only when the user asks.
- Frame: x to the right **seen from the front**, y up, z = 0 at the module front faces, negative towards the rear. The AYK SolidWorks frame already matches this, so the GLB matrix is the identity.

## Technotes (in `technotes/`, all rev 02)
- TN0159 230 VAC control power (ACDP)
- TN0160 SSC rack wiring
- TN0162 string to bus (DC, front)
- TN0163 MSM rack wiring
- DWG2527 S10195 electrical connection diagram
- TN0164 fire fighting is **out of scope** (user decision)

## Port naming: preserve exactly (user requirement, 23 Nov 2026)
Port labels in the UI, cable titles, cards and tooltips must be the names **printed on the hardware / technote panel figures, character for character**. Never reword, add spaces or "fix" spelling. Internal ids (`ExtHVIL`, `RemoteE`, `ACInP`) are code only and never shown.
- **SSC** (TN0160 rear panel): `PowerP` `PowerB` `CommP` `CommB` `Ext-HVIL` `Cooling Fan` `Estop`
- **ACDP** (TN0159 Fig. 2): `SSC3 B` `SSC3 P` `SSC2 B` `SSC2 P` `SSC1 B` `SSC1 P` `MSM B` `MSM P` `AC PowerIn B` `AC PowerIn P`
- **MSM** (TN0163 rear panel): `Cloud` `EMS` `PCS` `Spare` `SSC 1P`…`SSC 9B` `Estop1`…`Estop9` `DryContact` `Ex.FanFB` `RemotE` `PowerP` `PowerB` `Valve1` `Valve2`
- Note: the technote body text says "RemoteE", "Power Primary" and "Comm P.", but the panel prints `RemotE`, `PowerP` and `CommP`. The printed panel wins.
- `tests/guide.test.js` checks every label against these lists. A new rack or device with other printed names needs the figure, and the list updated.
- Front DC (owner, Dec 2026; electrical connection diagram): the SSC front reads, left to right, `S` `N` (RJ45 comm), then
  `String+` `Bus+` `Bus-` `String-` (port ids `S+` `B+` `B-` `S-`). The junction box has `Bus+` and `Bus-`. The CAD's keying
  letters on those SSC sockets (C, A, B, D) are NOT the cable plug names: never map by "same letter".

## Cable rules (`guideCables`, 66 cables for 9 SSC / 3 ACDP / 1 MSM / 5 JB)
- **AC P/B:** ACDP `SSCnP/B` → SSC PowerP/B. Each ACDP feeds 3 SSCs (exact least-distance branch-and-bound, cap 3). ACDP1 `MSMP/B` → MSM.
- **Comm:** MSM `SSCnP` → SSCn CommP (RJ45). MSM `SSCnB` is not wired. SSC CommB is shown unwired with a "confirm" note (TN0160 and TN0163 conflict).
- **E-stop:** MSM `Estopn` → SSCn Estop (LP16-4).
- **DC (front, TN0162):** SSC → junction box (cap 2 SSCs per JB, P1/P2). Junction box Bus+ → SSC Bus+ (inner left), Bus- → SSC Bus- (inner right); String+ / String- (outer sockets) take the string's ends (top module upper / M1 lower). Map SSC sockets by position, left to right. Lock out inverter power first.
- **Customer, via the Signal Inter-Connection Panel:**
  - Each ACDP AC PowerIn P/B: 2 mm pad, LP16-3.
  - MSM Cloud / EMS / PCS: 5 mm pad, RJ45.
  - MSM RemotE: LP16-4R, 10k/1k NC E-stop network. Without a remote E-stop, AYK supplies a 1 kΩ plug.
  - The customer cable is drawn dashed.
- **Numbering (AYK rule, `cadProposeNumbers`):** MSM1 left to right. SSC1 / ACDP1 = the one closest to MSM1. JBs left to right.

## Routing rules (`guideRoute`, legs = {rule, tn, pts, holder?, customer?})
- **MSM (TN0163):** service loop over the top, fixed only at the loop-back clip, then the horizontal fixing bracket.
- **SSC (TN0160):** up from the rear port, over the top, down the side bracket nearest the destination, through the grommet, to that side's clamp.
- **Grommet holes (owner, 23 Dec 2026, TN0160 Fig. 1 / 2):** MSM and SSC wires go through the round grommet holes of the cross plate behind the
  device where the rack has them: `part.holes[port] = {x, y, z, n}`, `part.holePlate = {of, zr}`, `part.loopZ` (front clips). Opt-in: racks
  without `holes` keep the rules above. Optional for other plates: `holePlate.zf` (front edge of a plate bent forward at the top),
  `holePlate.what` (name of hole and plate in the step), `part.loopY` (height of the front clips), `hole.xt` (x of the way back over the top).
- **Other measured geometry (opt-in):** `geom.clampX` = x of the bundles when they run BESIDE the posts, tied to horizontal cross bars
  (heights in `geom.rails`; without it bundles sit on the post); `part.sideTrunks = [low x, high x]` of `{x, y, z0, z1}` = cable trunks
  beside the ACDP; `part.exitY` = free way straight back from the junction-box sockets.
- **Inline connectors stand inside the panel holders (owner, 23 Dec 2026):** a holder is a saddle closed on the outside. Builders take the
  holder x from `guideHolderX(box, side)` (never the box centre); the connector radius is `guideInlineRadius(pad)`. After a reroute, check
  the cables against the STEP triangles too, not only the device boxes: posts, brackets and pipe supports are not in the rack JSON.
- **Signal panel (owner's photo):** the AYK bundle comes over the panel's top edge, down the outer face in front of the connectors, round the bend
  formers and up into each connector; customer cables leave at the top. Project builders precompute it as `cable.legs`.
- **ACDP (TN0159):** to the left or right side sheet metal with cable ties.
- **Between devices:** vertical clamps on the posts. The two ends share a post when they can. Otherwise use the horizontal bracket or tray at the nearest rail. The destination end gets the same rules reversed, prefixed "At <dev>:".
- **To the customer:** down the clamps, along the bottom panel, up the riser beside the panel, into the holder, then the customer cable (down the cable trunk on 3D racks).
- **Signal panel with cable guides** (updated panel of the liquid-cooled racks, owner's picture Dec 2026), opt-in per cable: `cable.holder.guide`
  (fields: comment of `guidePanelRuns` in `js/guide-data.js`). AYK cables come from the BOTTOM on the outer side, in the slotted tray at the REAR
  edge, run level to the quarter-round guide of their holder and enter the connector; the customer cable uses the tray at the FRONT edge and the
  other end of the connector. Seen from outside a left-end panel: AYK from above, customer from below. The panel part is point symmetric, not
  mirrored: turned round for a right-end panel, AYK enters from below and the customer from above. Runs are nested, they never cross.
  Cables go out just above the bottom beam (`ye`), or past the diagonal brace of the end post (`yo` / `yj`). Holders without `guide` keep the old rule.
- **3D racks (`geom.slotRouting`):** runs behind a device use z = rear face − 45 and stay under `slotTop` (the part above). The modules plug into the rear cooling ducts, so there is no space behind them. Vertical runs at `zClamp` on the rear posts. Horizontal runs in the bottom or top rear tray (`geom.rails`).
- Lanes (`guideLanes`) offset parallel cables by ±9 mm.
- Thickness: `guideCableOD(cable)` = `cable.od`, else the "OD …" in its Cable spec, else by category (DC 18.5, comm 8 mm); the viewer draws that.

## Rack data (`assets/guide/<id>.json`)
- Common fields: `{name, source, width, height, columns, parts:[{id,kind,x0,y0,x1,y1}], lines, circles}`.
- 3D racks add:
  - per part: `z0, z1, slotTop, ports{id:[x,y,z]}, labels{id:'Bus+'}`
  - `geom` overriding `GUIDE_GEOM` (via `guideGeom(rack)`): postX0, postPitch, zClamp, zBracket, rails, bottomY, panelSide ±1, panelX, panelRiserX, slotRouting
  - `panels`, `holders` (used in order: power first, then comm; overflow → `extra:true`, orange ring, "confirm" note)
  - `trunk`
  - `model {url, matrix}`, `assumptions[]`
- `assets/guide/racks.json` feeds the header picker. The default rack is in `js/guide3d.js` (`RACK`).

## Adding a rack
1. **Preferred input: SolidWorks STEP (AP203/AP214), whole assembly in one file.** SolidWorks GLB export fails on big assemblies. Its export is also often newer than the local SW2021: error 8192 = future version.
2. `python tools/step-to-guide.py <file.STEP> <id>`
   - Needs `cascadio`, `trimesh`, `numpy`, `fast-simplification`. Run in a venv and use `python -I` on untrusted files.
   - It drops fasteners and gaskets, decimates to ≤500 faces per part, and merges into one mesh per layer: module, ssc, msm, acdp, jb, conn, conn_dc, estop, panel, trunk, duct, frame, misc. About 7 MB for S10195.
3. `node tools/make-guide-rack.js --step assets/guide/<id>.parts.json <id>`. It prints counts and warnings: fix any `!` lines.
4. Add the rack to `racks.json`, add tests, and check it in the browser (Rear, Front, Signal panel, MSM, Overview, plus one cable of each category).

Part numbers recognised (S10195; a new rack type may need new patterns in **both** tools):

| Part | Part numbers |
|---|---|
| Module | `A96AA` |
| SSC | `P0414-01` (body) + `P0684-02` (base) |
| SSC rear sockets | `P0595` LP16, `P0577` RJ45, `P0598` fan. 7 per SSC, read right→left from the front = TN0160 order: PowerP, PowerB, CommP, CommB, ExtHVIL, CoolingFan, Estop |
| SSC front plugs | `Power_Conncector_360_A/B/C/D` (C = BUS+, D = BUS−) |
| MSM | `P4138703` + `P41388` (top plate) |
| ACDP | `P4193201-a` (rear face only about 151 mm deep) |
| JB | `P4303702`, with front plugs `P4018902` = C and `P4019002` = D |
| Panel | `P4591901` |
| Holders | `P4302201` |
| Cable trunk | `P4278301` |
| Rear posts | `P4578001` |
| Trays | `P4473601` (bottom), `P4473501` (top) |

The demo project has 4 rack types. **All of them use the same SSC and MSM models** (user, 23 Nov 2026), so the SSC/MSM patterns and the SSC rear-socket mapping above apply to every rack. Only the layout, the ACDP/JB/panel parts and the counts can differ.

DXF fallback (front view only): `node tools/make-guide-rack.js <dxf> <id> --scale 50`. It needs TEACH boxes, and possibly MANUAL parts, per rack in that file.

## S10195 facts
- **Rack 1** (`s10195-r1`, STEP A2045601 Subassembly_1):
  - 12 columns of 500 mm, 108 modules, 9 SSCs, 3 ACDPs, **2 MSMs**, 5 JBs.
  - Panel on the **right** end from the front: y 1140–1458, 8 holders in 2 rows of 4.
- **Rack 2** (`s10195`, DXF A2045701 Subassembly_2): a different layout, 1 MSM. The panel side is assumed left.
- **Open points (left as drafted, user 23 Nov 2026):**
  - MSM2 is unwired.
  - 10 customer connections vs 8 holders (2 extras flagged).
  - The CAD MSM has 12 RJ45 + 10 round sockets, so MSM/ACDP ports use the technote figure.

## CAD and drawing input
- Native SolidWorks (Pack and Go) is not read: export ONE STEP of the whole assembly. SolidWorks 2025 on the dev PC does it
  unattended via VBScript: `Set sw = CreateObject("SldWorks.Application")`, `sw.OpenDoc(path, 2)`, `doc.SaveAs3(out, 0, 1)`
  (PowerShell COM fails with TYPE_E_ELEMENTNOTFOUND; `OpenDoc6` needs by-reference ints VBScript cannot pass). About 5 min for
  a 4,500-component rack; default export is AP203, which the tools read.
- No DXF? AutoCAD PDFs keep the vectors: pymupdf `get_drawings()` gives every path with colour and width (cable kinds by colour),
  `get_text('words')` the labels with positions. Fit drawing points to the CAD with anchors measured in both (SSC and JB plugs).
- Check the CAD date against the drawing revision: a later drawing revision can move devices (e.g. the control box moved to the other end; use `--mirror-x`).

## Home page and logins
- Home (`js/racks.js`, `index.html` #home): hero, then scrolling tutorial (left, pinned sketch `#tm`; each `.tstep` sets
  `data-screen` / `data-mode` / `data-hl`) and project folders (right, sticky; `#project=<name>`, Back closes it; search covers
  all projects). Neutral colours on `body.home` only.
- Footer `footer.h-beian` at the bottom of `#home`: China ICP filing number 粤ICP备2025451734号-1 (link beian.mps.gov.cn),
  required for the server in China (company request, Dec 2026). Keep it; it is in offline copies too.
- Logins: nginx `auth_basic` + a users file outside the repo. Admin service `deploy/admin/wirelens-admin.js` (127.0.0.1,
  nginx passes `X-Remote-User`, admins from its config, writes need `X-Requested-With: wirelens`); `js/admin.js` = Users tab.
  Dev test: `node deploy/admin/wirelens-admin.js <cfg> --dev you@example.com --static .` with a throwaway users file.
- CI/CD (`deploy/CI-CD.md`): push to Gitea `main` = tests, then live. Project data: `deploy/Push-ProjectData.ps1` -> private
  Gitea repo `Wirelens-data` -> checked, live. By hand:
- Server: code by `git pull` (`deploy/Update-Wirelens.ps1`), project data by `deploy/Make-ServerPackage.ps1` -> `dist/` zip ->
  `Update-Wirelens.ps1 -DataZip`. Admin service = Task Scheduler task (SYSTEM), not PM2. Details: `deploy/SERVER.md`.
- Customer projects never on GitHub Pages (public): company server behind the login only.

## Offline copy (owner request, Dec 2026: field sites without internet)
- `node tools/make-offline.js --dir <folder>` writes one zip per project + `Wirelens-offline-all.zip` + `offline.json`;
  `--out <zip> [--project "<name>"]` makes one. Build-time packages: `npm install` in `tools/offline` (three.js pinned to the
  importmap version, the tool checks; esbuild). `Make-ServerPackage.ps1` runs it into the data zip's `projects\`.
- The user unpacks the zip and double-clicks `index.html` (file://, no server, no internet). Browsers block fetch() and module
  scripts on file://, so the pack has: `lib/wirelens.js` = `js/guide3d.js` + three.js bundled as ONE classic script (esbuild
  IIFE); every rack JSON / GLB as a classic script `data/N.js` (`WirelensOffline.add(path, type, text|base64)`);
  `lib/offline.js` (`tools/offline/runtime.js`) replaces `window.fetch` and loads a data script on first use; `./` links go
  to `index.html`; `html.offline` class + "Offline copy · date" badge. App code is unchanged: keep data access via `fetch()`.
- Home page: `js/racks.js` reads `projects/offline.json` and shows "Download … for offline use" (all projects on the folder
  list, each project in its folder). The zips sit directly in `projects/` because nginx 404s `projects/<x>/` outside `cad/`.
- If `index.html` script tags change, `offlineHtml()` throws: update it. Tests: `node tests/offline.test.js`. Check a pack
  from disk in a real browser (the app's browser pane shows local files only as static snapshots): Playwright Chromium
  `--headless=new --screenshot=... "file:///.../index.html?rack=<id>"` started via Start-Process.
- Offline zips carry confidential data out of the login: they are only behind it on the server; the README in each says so.

## Device view and harness kit
- Info card: the arrow at its top right folds the panel to title + player + current step; "Cable details" is a drop-down, closed by default.
  Both remembered (`wirelens.card.min` / `.details`). Bump the `?v=` numbers of the scripts in `index.html` when they change.
- Device view: click a device (invisible pick boxes from part boxes; cables/ports on its face win), search its name, or
  `#dev=<id>`. All its cables lit together, harness tags, running lights, card with port → other end and lengths.
  Engine `guideDeviceCables`. A cable opened from a group gets a "← back" button.
- Kit tab: `guideKits(rows, {by: 'type'|'number', scope: 'front'|'rear'|'all'})`. Type = category + kinds at both ends
  (`guideHarnesses` rows carry `ends`). One example per group in the model ("name ×qty"); a group lights every place
  (`#kit=<code>`), tagged with number or length. Default by type (unique numbers per cable make "by number" ×1).
- BOM tab: project harness BOM with Item Master part numbers + Excel, made on the server by the admin service running the
  generator in its config (`"bom": {script, api, apiKey}`; `--rack --api --catalog --out --view`). Hidden unless
  `admin-api/bom/status` is available. Generator = confidential data in `projects/<folder>/`, packaged via
  `projects/server-tools.txt`. Details in AGENTS.md.

## Viewer gotchas
- Inline CSS: check the braces balance after editing. A stray `}` dropped `aside { min-height: 0 }`; long harness lists then
  stretched the page and broke the 3D view and the mouse.
- CSS2DRenderer sets a z-index on each label, so `#view` needs `z-index: 0` or the labels cover the info card.
- The CAD fades (`cadGhost`) while a cable is selected. Ducts are always at 0.12 opacity; slim fittings and pipes (< 100 mm) are solid.
- Keep the GLB normals and vertex colours. See Real view below.
- `camera.setViewOffset` keeps the subject clear of the card.
- Must be served over http (it fetches JSON and GLB).

## Other rack families and confidential projects
`python -I tools/step-to-guide.py --profile <project>/step-profile.json --axes yzx <STEP> <id> <out_dir>`
- `--profile <file.json>`: `{"drop": "<extra regex>", "layers": [[layer, [name regexes]], ...], "colours": [[name regex, "#rrggbb"], ...]}` for racks whose part numbers differ.
  Keep a confidential project's profile in its git-ignored folder, never in `tools/`.
- `--mirror-x module,ssc,acdp,jb`: the built rack is the CAD's mirror image (control box moved to the other end after the CAD).
  Flips left-right; parts of those layers, and parts inside them, keep their own handedness (only move), so sockets keep their
  real order. Frame, ducts, trunk and panel stay mirrored. Shifts so x, y start at 0 and z = 0 at the module fronts.
- `--axes`: when the STEP frame is not the guide frame. `yzx`: x = depth, y = along, z = up. `-zyx`: y = up, z = along, x = depth.
  The model is then shifted so x, y start at 0 and z = 0 at the module front faces.
- See Real view below for the limited hull fallback.
- **Confidential projects live in `projects/<name>/` (git-ignored; the GitHub repo is public).** No project names, part numbers or
  banks in committed files. The viewer lists them through `projects/racks.local.json` [{id, label, url}] (git-ignored);
  the public picker only reads `assets/guide/racks.json`.
- Project racks can carry: `rack.cables` (explicit list, used as-is by `guideCables`), `cable.facts` [[label, value]] (card rows),
  `cable.holder` {x,y,z,pad,panel,n,pn,side?,riserX?}, `cable.holderTn` (technote cited on the holder/customer steps), `cable.group`
  (list heading), holder-only cables (no `from.dev`), `rack.technotes` (extra technote names), `part.portLabels` (printed names
  overriding the technote figure). Cable categories `hvil` and `valve`.
- `geom.sideView: 'rear'`: route texts name left/right as seen from the rear (geometry stays in the front-view frame).
  Per-holder `side` / `riserX` for racks with panels on both sides; `geom.directPanel` runs along the post straight to the panel.

## Other agents
`AGENTS.md` (root) is the shared guide for Cursor/Grok, ChatGPT/Codex and Gemini; `skills/wirelens/SKILL.md` is a copy of this file.
Keep both in sync after editing (`Copy-Item .claude/skills/wirelens/SKILL.md skills/wirelens/SKILL.md`).

## Real view (15 December 2026)

The viewer uses sRGB, ACES at exposure 0.94 and a PMREM room, with the lights and light backdrop of Rack Studio
(`#view` in index.html), so a rack looks the same in both tools. Surfaces are matt (`js/finish.js`: metalness 0.16,
roughness 0.64); shinier or brushed values made the racks look like mirrors (owner, Dec 2026).
Colours come from the model: SolidWorks STEP files carry only a default lilac, so `COLOURS` in step-to-guide.py sets
the real finish by part name (black modules, green rails, white device boxes, red E-stop ring with yellow button).
A project's own part numbers go in its profile: `"colours": [["<name regex>", "#rrggbb"]]`.
Keep selected-cable glow low: on the light backdrop a strong emissive turns the cable pale.
Models are downloaded by `getModel` (retries, 20 s silence limit), not by GLTFLoader.load: three.js r160 waits forever when a
connection drops half-way. A failure shows its reason on the CAD button ("not on the server", "connection lost"); a click retries.
Call invalidate() for any visible change outside the active animation loop.
The moving lights (route player, device view) are drawn on their own 2D canvas (`drawLights`), with `tick()` instead of
`invalidate()`: the rack is not rendered again for them, so they stay smooth without a graphics card. Do not put moving
objects back into the 3D scene. They also run with "reduced motion" (only the camera flight is skipped). `noGpu`
(software rendering) shows the #noGpu note, lowers the resolution and skips the flights.
CAD layer roots keep their names and transforms. Children share identical geometry
by translation. Retain COLOR_0, surface normals, rear duct opacity and ghosting.
The engine reads rack.templates (kind to sibling GLB URL) and instances centred
unit casings on measured boxes. Missing templates leave the old boxes visible.
A template is one whole device (all non-structural bodies inside the biggest device box of that layer),
not one CAD body: a single body is usually an open sheet-metal piece and looks hollow when stretched.
Socket, click and route geometry is independent of template geometry.

Use a persistent venv with cascadio, trimesh, fast-simplification, scipy and numpy.
Build in a staging folder. Compare original layer bounds and names, then copy
only the rack GLB and its kind GLBs into the rack directory for visual updates.
Keep the original measured parts and routing JSON. Run register-templates after
each JSON rebuild, including composite banks. Offline packs discover the URLs there.

```powershell
python -I tools/step-to-guide.py "<STEP>" s10195-r1 projects/s10195/realism/stage
# After checking and copying the demo GLBs into assets/guide
node tools/register-templates.js assets/guide/s10195-r1.json
node tools/register-templates.js assets/guide/s10195.json assets/guide/s10195-r1.glb
node tests/finish.test.mjs
```

For other families preserve the profile, axes, mirror and front socket flags.
Defaults are per layer. A profile budget object overrides them, then CLI
`--budget module=4000,frame=1000,conn=350` overrides individual values.
Legacy --face-cap sets a uniform base. --keep bypasses reduction on named layers.
Only the reduction copy is welded. Aggression rises 2, 4, 6, 8 until a part is near its budget, never past 2 mm.
Normals split at folds over 30 degrees (`crease_mesh`): plain averages smear flat sheet metal.
`--raw <file.glb>` keeps the slow STEP conversion, so a rebuild with new colours or budgets takes seconds.
--hull is an optional last resort for oversized misc or connector parts.
