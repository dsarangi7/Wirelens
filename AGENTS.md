# AGENTS.md: working on Wirelens

Guide for any coding agent (Claude Code, Cursor/Grok, ChatGPT/Codex, Gemini, Copilot …).
Read this file first, then `skills/wirelens/SKILL.md` (full working knowledge).
If `projects/*/AGENTS.md` exists locally, read it too: it holds the confidential project notes.

## What this is
Wirelens is an interactive 3D customer wiring guide for AYK battery racks. The user picks a cable, it lights up,
and **Play route** walks it step by step along the AYK technote rules to its port, holder or panel.
Pure front end, no build step: `index.html` + `js/guide-data.js` (rules, router, pure, Node-testable) +
`js/guide3d.js` (three.js 0.160.0 scene, from `js/lib/three-0.160.0/` via importmap; no CDN: it was slow in China).

## Run and test
```powershell
python -m http.server 8090 --bind 127.0.0.1      # in the repo root; open http://127.0.0.1:8090/?rack=<id>
node tests/guide.test.js                           # must stay green (87+ checks)
node tests/admin.test.js                           # admin service (users file editor, BOM routes), 13 checks
node tests/shrink-glb.test.js                      # model compression + local three.js files
node tests/offline.test.js                         # offline copy builder + runtime (pack check needs npm install in tools/offline)
```
Confidential project racks also have their own tests (see the project's AGENTS.md); run them before you finish.
The page must be served over http (it fetches JSON and GLB). After a change, hard-reload the browser.

## Hard rules (the owner insists on these)
1. **Port names exactly as printed** on the hardware / technote panel figures, character for character
   (`PowerP`, `Ext-HVIL`, `Cooling Fan`, `RemotE`, `SSC 1P`, `AC PowerIn B` …). Never reword, add spaces or "fix" spelling.
   Internal ids (`ExtHVIL`, `RemoteE`) are code only. The lists are in `skills/wirelens/SKILL.md`.
2. **Confidential project data never goes into git.** The GitHub repo is PUBLIC. Everything project-specific
   (drawings, STEP, rules, part numbers, bank lists, CAD output, project notes) lives in `projects/<name>/`,
   which is git-ignored, and the source folders (`*Cable and Rack Arrangement/`, `technotes/`, `*.dxf`, `*.STEP`) are ignored too.
   Before committing, scan the diff for project names and part numbers (e.g. `H6\d{6}`, `P4\d{6}`) that are not S10195 demo data.
3. **Commit or push only when the owner asks.** Pushing goes to both remotes: `origin` (company Gitea) and `github`.
   End commit messages with a line naming the agent that made them. The Gitea push can fail on authentication from an
   agent shell: then say so and let the owner run `git push origin main` (never ask for or store the password).
4. **Engine code is generic.** `js/` and `tools/` must not hard-code a project: project data comes in through the rack
   JSON (`rack.cables`, `geom`, `portLabels` …) or a profile file passed on the command line.
5. English-only UI. Keep tests green; add tests for every new rack or rule.
6. Technote TN0164 (fire fighting) is out of scope.

## Layout
```
index.html, js/guide-data.js, js/guide3d.js, js/cad.js   the app
js/racks.js              home page (no ?rack=): project folders + scrolling tutorial; collapsible rack rail in the viewer
js/admin.js              home page "Users" tab for admins (talks to deploy/admin through nginx at admin-api/)
assets/guide/            published racks: <id>.json, <id>.glb, racks.json (picker list)
tools/step-to-guide.py   SolidWorks STEP -> <id>.glb + <id>.parts.json (cascadio, trimesh, fast-simplification, scipy);
                         --profile, --axes, --mirror-x (see below), --keep, --front-ports, --hull
tools/make-guide-rack.js rack JSON from a DXF, or from parts.json with --step (S10195 family)
tools/shrink-glb.js      compress rack GLBs in place, about 5x (meshopt, no visible change): run after every step-to-guide.py build
tools/make-offline.js    offline copies (zip, opens from disk without internet); tools/offline: runtime.js + npm packages
tests/guide.test.js      engine tests;  tests/admin.test.js  admin service tests
deploy/                  production server: Update-Wirelens.ps1, Make-ServerPackage.ps1, SERVER.md, nginx-wirelens.conf,
                         admin/wirelens-admin.js (+ .example.json config)
skills/wirelens/         agent skill files (copy of .claude/skills/wirelens): read SKILL.md
projects/                LOCAL ONLY, git-ignored: confidential projects (rules, builders, CAD, tests, notes)
projects/racks.local.json  local rack entries {id, label, url, project, group, title, desc} for confidential racks
                         (published ones in assets/guide/racks.json; project/group/title/desc drive the home page and rail)
docs/wiring-guide-3d.md  routing rules, assumptions
.github/workflows/pages.yml  tests + GitHub Pages deploy;  .gitea/workflows/ci-cd.yml  tests + deploy to the company server (deploy/CI-CD.md)
```

## Frame and units
Engine data is in **mm**; the three.js scene is in metres (`MM = 0.001`).
x to the right **seen from the front**, y up, z = 0 at the module front faces, negative towards the rear.
STEP files in another frame are rotated by `step-to-guide.py --axes` (`yzx`, `-zyx`).
`--mirror-x module,ssc,acdp,jb`: when the built rack is the CAD's mirror image (e.g. the control box was moved to the other
end after the CAD was made). The rack is flipped left-right; parts of the listed layers, and parts inside them, keep their own
handedness (they only move), so sockets stay in their real order. Frame, ducts, trunk and panel stay mirrored.

## Rack JSON features an agent will meet
`parts[{id,kind,x0..z1,ports,labels,portLabels,portConn,portFront,slotTop}]`, `geom` (posts, clamps, trays, panel side,
`slotRouting`, `directPanel`, `sideView:'rear'`), `panels`, `holders`, `model` or `models[]`, `composite`,
`labelModules`, `cables[]` (explicit list with `facts`, `holder{panel,n,pn,side,riserX}`, `holderTn`, `group`,
precomputed `legs[{rule,tn,pts,holder,customer,tag,holderAt}]`), `technotes`, `assumptions`. Measured extras (all opt-in): `part.holes`,
`part.holePlate`, `part.loopY/loopZ`, `part.sideTrunks`, `part.exitY`, `geom.clampX`. Panel holder x = `guideHolderX(box, side)`, so the
inline connector stands inside its holder. `holder.guide` (opt-in) = signal panel with cable guides and a tray at each edge: AYK cable in the
rear tray, customer cable in the front tray, entering the connector from opposite ends (`guidePanelRuns`). Details: SKILL.md.

## Home page (`js/racks.js`, `index.html` #home)
- Hero (title with an animated wire, AYK logo spinning in a glass panel), then a split: scrolling tutorial on the left
  (a pinned sketch `#tm`; each `.tstep` sets `data-screen` / `data-mode` / `data-hl`), projects on the right (sticky).
- Projects show as folders (`#project=<name>` in the URL, Back closes it); search covers every project.
- Footer `footer.h-beian`: the China ICP filing number (粤ICP备2025451734号-1, linked to beian.mps.gov.cn), required because
  the production server is in China (company request, Dec 2026). Keep it at the bottom of `#home`; do not remove or reword it.
- Home colours are neutral graphite (`body.home` overrides the CSS variables); the rack viewer keeps its blue theme.
- If you edit the inline CSS, check the braces balance: one stray `}` once dropped the `aside { min-height: 0 }` rule, so long
  harness lists stretched the page to 4500 px and broke the 3D view and the mouse.

## Device view and harness kit (service team request, Dec 2026)
- **Device view**: click a device in the 3D model (invisible click boxes from the measured part boxes; a cable or port on its
  face wins), or type its name in the Cables search ("All harnesses on SSC3"), or link `#dev=SSC3`. All its cables light up
  together with a floating harness tag each and a light running outward along each one; the card lists port → other end,
  number and length; a row opens that cable's route with a "← back" button. Engine: `guideDeviceCables(cables, dev)`.
- **Kit tab**: `guideKits(guideHarnesses(...), {by, scope})`. `by: 'type'` (default) groups by what the cable connects
  (category + kinds of device at both ends, e.g. "Module ↔ module · DC"); `by: 'number'` by harness number (unnumbered:
  same type and length within 60 mm, coded T1, T2 ...). The model shows one example per group (spread apart) tagged
  "name ×qty"; a row lights up every place (`#kit=<code>`), tagged with the number or, without one, the length.
- **BOM tab** (Dec 2026): harness BOM of the whole project with AYK Item Master part numbers, Excel download. Shown only
  when `admin-api/bom/status` says `available` (company server with the BOM set up; never on GitHub Pages). The admin
  service runs the generator named in its config (`"bom": {script, api, apiKey}`) as
  `node <script> --rack <id> --api <api> --catalog <tmp> --out <tmp.xlsx> --view <tmp.json>` with `WIRELENS_API_KEY`, caches
  10 min per rack; routes `bom/status`, `bom?rack=`, `bom/xlsx?rack=` (`fresh=1` re-makes it), any signed-in user. The
  generator, its harness families and part numbers are confidential project data in `projects/<folder>/` (git-ignored),
  shipped by `Make-ServerPackage.ps1` from the folders listed in `projects/server-tools.txt` (.js files only; nginx hides
  `projects/<folder>/` except `cad/`). View JSON: {project, catalog{items, at}, racks:[{id, label, lines:[{status Old|New|Suggested (picked by length only: shown yellow "check"); optional inline, pdf, skipped, route, delta, near, drawing with top-level by:"length" = the Wirelens length picked the part, the drawing number is a cross-check,
  pn, en, cn, len, qty, where[], ids[], result, kids[[pn, name, qty]]}]}]}; a line of the open rack lights its cables (kit group).
  Why type by default: on real projects each front harness often has its own number, so "by number" gives ×1 everywhere.

## Offline copy (field sites without internet, Dec 2026)
The home page offers "Download … for offline use" (all projects, or one project in its folder). The zip opens by double-clicking
`index.html`, with no server and no internet: viewer + three.js bundled into one classic script, rack JSON/GLB as data scripts,
`window.fetch` answered from them (`tools/offline/runtime.js`). Built by `tools/make-offline.js` (inside `Make-ServerPackage.ps1`).
Keep data loading through `fetch()` and update `offlineHtml()` when the script tags in `index.html` change. Details: SKILL.md.

## Logins and the admin panel
- The production site is behind nginx `auth_basic`; the users file (`email:$apr1$...`) lives in the nginx `conf` folder,
  never in the repo. Hash lines can be made with `apr1()` from `deploy/admin/wirelens-admin.js` or `openssl passwd -apr1`.
- `deploy/admin/wirelens-admin.js` (Node, no packages) edits that file. It listens on 127.0.0.1 only; nginx forwards
  `/wirelens/admin-api/` to it with `X-Remote-User`; only admins named in its config file may change users. Writes need the
  `X-Requested-With: wirelens` header (blocks cross-site forms). nginx reads the users file on every request: no reload.
- `js/admin.js` shows "Signed in as" and, for admins, the Users tab (add with a generated password, reset, remove, change own
  password). Without the service (local dev server) it stays hidden.
- Local test of the panel without nginx: `node deploy/admin/wirelens-admin.js <cfg.json> --dev you@example.com --static .`
  with a THROWAWAY users file in the config.
- Never put a real password, email list or users file in the repo.

## Production server (details: `deploy/SERVER.md`, and the `ayk-server-deploy` skill if you have it)
- Windows server, the existing nginx serves the site as static files from a git clone; code comes from the company Gitea
  with `git pull` (`deploy/Update-Wirelens.ps1`). No nginx reload for code updates.
- CI/CD (`deploy/CI-CD.md`): a push to Gitea `main` tests and puts the code live; `deploy/Push-ProjectData.ps1` sends the project
  data to the private Gitea repo `Wirelens-data`, which checks it and puts it live. **A push to `main` is a production deploy.**
- Confidential project data (`projects/`) never goes into this repo (it is on public GitHub). By hand, without CI/CD: `deploy/Make-ServerPackage.ps1` zips `racks.local.json` and
  each listed rack's `.json` / `.glb` into `dist/` (git-ignored); on the server `Update-Wirelens.ps1 -DataZip <zip>` mirrors it in.
- The admin service runs as a Task Scheduler task (SYSTEM, at startup, restart on failure), not PM2: PM2 on that server is
  resurrected as SYSTEM, so an Administrator PM2 list would not survive a reboot. `Update-Wirelens.ps1` restarts the task.
- The public GitHub Pages site shows only the demo racks. Customer projects go on the company server behind the login,
  never on GitHub Pages (owner decision, Dec 2026).

## CAD input notes
- Native SolidWorks files (Pack and Go) are not read by the tools: export one STEP of the whole assembly. SolidWorks 2025
  on the development PC can do it unattended through VBScript (`CreateObject("SldWorks.Application")`, `OpenDoc`, `SaveAs3`);
  PowerShell COM fails there with TYPE_E_ELEMENTNOTFOUND, and `OpenDoc6` needs by-reference ints VBScript cannot pass.
- Without a DXF, a front wiring diagram can be read from its PDF: AutoCAD PDFs keep the vectors, so cables are told apart
  by colour and line width (pymupdf `get_drawings()`), labels come from `get_text('words')`.
- AutoCAD `*.dwg` files are git-ignored like the other drawings.
- Check the converted frame before building: print the module / SSC boxes from `<id>.parts.json`. A SolidWorks STEP can
  already be in the guide frame (no `--axes`); `--axes` keys mean "new axis i = old axis list[i]".
- PDF colours vary between drawings (one project's Cat6 green is (0.07, 0.40, 0.20), below the old g > 0.5 cut-off): list the
  colour/width pairs inside the rack area first. Drawn cables may hide a stretch behind a part or leave small gaps; join
  collinear ends only when both pieces head towards each other.
- SSC front DC sockets are mapped by POSITION, left to right `String+` `Bus+` `Bus-` `String-`; the junction box Bus+ / Bus- go to
  the SSC Bus+ / Bus- (inner pair). An earlier "TN0162 same plug letter" reading (SSC C/D ↔ JB C/D) put the junction-box cables
  on the String sockets and was wrong (owner, 3 Dec 2026).
- Drawings without harness numbers: a project on the same hardware may borrow numbers from another project's racks for the
  same harness type (category + device kinds + sockets at both ends) and a route length within 100 mm, flagged `pnAssumed`
  (shown with *; "Number source" fact). Say so to the owner and ask for the real harness list.
- Python tools need a venv OUTSIDE the temp folders (a scratch venv was cleaned once and broke pymupdf).

## Workflow that worked
1. Plan first, step by step, and confirm open questions with the owner (they answer quickly).
2. Read the source drawing / technote yourself (pypdf / pymupdf / ezdxf in a scratch venv; run untrusted files with `python -I`).
3. Change the generic engine only when needed; put project facts in the project folder.
4. Rebuild, run every test suite, then check in the browser (rear, front, simplified, one cable per category).
5. Write what you learned into the project README / AGENTS.md so the next agent can continue, and update THIS file and
   `skills/wirelens/SKILL.md` when the app, tools or deployment change (they fell 8 commits behind once).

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

## Claude handoff (15 December 2026)

Continue the Real view work in this same checkout. At handoff HEAD was
`c7a272a` and the changes were uncommitted. Run `git status --short` first.
A fresh clone or a tracked diff alone will miss the new files.

- Review `js/finish.js` alongside `js/guide3d.js` for rendering and placement.
- The demo rack GLB and both demo JSON files are already updated. Keep the five
  untracked `assets/guide/s10195-r1-*.glb` templates with them. The converter
  changes, new `tools/register-templates.js` and `tests/finish.test.mjs` belong
  to the same change. Consult local project notes for private rebuilds.
- Handoff verification passed for guide (73), admin (11), offline (5),
  finish surface and placement checks, and all six local project test suites.
- Browser check done by Claude (15 Dec): `?rack=s10195-r1` front/rear in CAD and simplified views, composite
  `?rack=s10195`, socket alignment, device picking (click and `#dev=`), ghosting and Play route (runs to the
  last step with on-demand rendering). No console errors. The offline demo pack carries the five templates.
- Fixed then: each template was ONE CAD body (the biggest in its layer), e.g. an SSC cover open at the bottom,
  stretched over the whole device box, so SSC / MSM / ACDP looked hollow. `step-to-guide.py` now groups a
  layer's bodies into devices by touching boxes, takes the biggest device and puts every non-structural body
  inside its box (casing, covers, plates, sockets, E-stop) into `<name>-<kind>.glb`. Check: each template side
  is open or closed exactly as the same device in the rack GLB (SSC: rear open in both). The rack GLB itself
  is unchanged (same nodes, transforms, geometry). Staging: `projects/s10195/realism/stage2`.
- `tests/finish.test.mjs` now runs in both CI workflows.
- Not done yet: the confidential project racks (projects/*) still use their old GLBs and have no templates.
  Rebuild each in a staging folder with its own profile / axes / mirror / front-port flags (project AGENTS.md),
  compare layer names and bounds, then copy and run register-templates (banks too). Ask the owner first.
