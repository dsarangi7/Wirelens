# Wirelens on the production server

Site: **{{SERVER}}/wirelens/** · Folder on the server: **C:\apps\Wirelens** · Web server: the existing nginx
Package built: {{BUILT}}

How it fits together:

| What | Where it comes from | How it gets updated |
|---|---|---|
| Viewer code: `index.html`, `js\`, `assets\` | Gitea `{{GITEA}}` | `git pull` (Update-Wirelens.ps1) |
| Project data: `projects\` (racks list + rack models + offline copies for the home page download, **confidential**) | `Wirelens-data.zip` in this package | `Update-Wirelens.ps1 -DataZip ...` |
| nginx settings | `nginx-wirelens.conf` | once, at install |

`projects\` is not in git on purpose, so `git pull` never overwrites or deletes it.

## First install (once)

On the server, in PowerShell:

1. Install **Git for Windows** if `git --version` fails (https://git-scm.com/download/win).
2. Unzip this package to a work folder, for example `C:\apps\_wirelens-package`.
3. Get the code from Gitea (asks for your Gitea sign-in the first time):
   ```powershell
   git clone {{GITEA}} C:\apps\Wirelens
   ```
4. Add the project data and check everything:
   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\apps\_wirelens-package\Update-Wirelens.ps1 -DataZip C:\apps\_wirelens-package\Wirelens-data.zip
   ```
   It ends with `OK: N project racks, code at ...`.
5. nginx: open the nginx folder (the one the `AYK_Nginx` task starts), edit `conf\nginx.conf`, and paste the
   contents of `nginx-wirelens.conf` **inside** the `server { ... }` block your other tools use. Then:
   ```powershell
   .\nginx.exe -t          # test the config
   .\nginx.exe -s reload   # apply it
   ```
6. Open **{{SERVER}}/wirelens/** in a browser. Check that the project racks show on the dashboard and one opens.
   Also check that **{{SERVER}}/wirelens/.git/config** gives 404 (git files must not be served).

## Updating

Normally nothing is done here: **CI/CD updates the server** (`deploy\CI-CD.md`). A push to `main` of the Wirelens repo puts the
code live, `deploy\Push-ProjectData.ps1` on the development PC puts the project data live.

By hand, if the runner is down:

- **Code**: `powershell -ExecutionPolicy Bypass -File C:\apps\Wirelens\deploy\deploy-server.ps1`
- **Project data**: on the development PC run `.\deploy\Make-ServerPackage.ps1`, copy `dist\Wirelens-server-package.zip` to the
  server, unzip it, then:
  ```powershell
  powershell -ExecutionPolicy Bypass -File C:\apps\Wirelens\deploy\Update-Wirelens.ps1 -DataZip <unzipped folder>\Wirelens-data.zip
  ```

No nginx reload is needed for updates, and users don't need Ctrl+F5 (the site sends `Cache-Control: no-cache`).

## Notes

- Never edit files in `C:\apps\Wirelens` by hand on the server: `git pull` will then refuse to update.
- The project data is AYK-confidential: keep the site behind the same sign-in / network access as the other tools.
- Troubleshooting: 404 on everything → the `alias` path in nginx.conf is wrong (must end with `/`);
  racks show but a model does not load → check the `.glb` line in the `types` block; "Loading the rack…" hangs →
  run Update-Wirelens.ps1 without `-DataZip` and read its check output.

## Logins and the admin panel

The site asks for a sign-in (nginx `auth_basic`). The users file `C:\nginx\nginx-1.30.3\conf\wirelens.htpasswd`
holds one `email:$apr1$...` line per person and is never in git. Admins manage it from the **Users** tab on the
Wirelens home page; that tab talks to a small service, `deploy\admin\wirelens-admin.js` (Node, no packages), on
`127.0.0.1:3015`, started at boot by the Task Scheduler task `AYK_Wirelens_Admin` (as SYSTEM, like the other AYK
tasks). nginx re-reads the users file on every request, so changes apply at once.

Install once (PowerShell as Administrator):

1. Check Node (`node --version`) and that port 3015 is free:
   `Get-NetTCPConnection -LocalPort 3015 -State Listen -ErrorAction SilentlyContinue` must print nothing.
2. Copy `wirelens.htpasswd` and `wirelens-admin.json` (made on the development PC, in `dist\`) to
   `C:\nginx\nginx-1.30.3\conf\`. The config lists the admin emails (see `deploy\admin\wirelens-admin.example.json`).
3. Create and start the task:
   ```powershell
   $a = New-ScheduledTaskAction -Execute 'C:\Program Files\nodejs\node.exe' -Argument 'C:\apps\Wirelens\deploy\admin\wirelens-admin.js C:\nginx\nginx-1.30.3\conf\wirelens-admin.json' -WorkingDirectory 'C:\apps\Wirelens'
   $t = New-ScheduledTaskTrigger -AtStartup
   $s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
   Register-ScheduledTask -TaskName AYK_Wirelens_Admin -Action $a -Trigger $t -Settings $s -User SYSTEM -RunLevel Highest
   Start-ScheduledTask -TaskName AYK_Wirelens_Admin
   ```
   Check: `Invoke-RestMethod http://127.0.0.1:3015/health` gives `ok : True`.
4. Make sure the Wirelens block in `nginx.conf` matches `nginx-wirelens.conf` (the `admin-api` location and the
   two `auth_basic` lines), then `.\nginx.exe -t` and `.\nginx.exe -s reload`.

Admins are only changed in `wirelens-admin.json` (then restart the task: `Stop-ScheduledTask AYK_Wirelens_Admin;
Start-ScheduledTask AYK_Wirelens_Admin`); the panel cannot remove an admin. `Update-Wirelens.ps1` restarts the
task after each update.

### Harness BOM (BOM tab)
The viewer's **BOM** tab shows the project's harness BOM with part numbers from the AYK Item Master (BOM Engineering
Workspace, read-only endpoint `/api/integrations/wirelens/catalog`) and downloads it as Excel. To switch it on, add to
`wirelens-admin.json` (outside the site folder: it holds the key) and restart `AYK_Wirelens_Admin`:

    "bom": { "script": "C:/apps/Wirelens/projects/harness-bom/bom.js", "api": "http://127.0.0.1:3001", "apiKey": "<WIRELENS_API_KEY of the workspace>" }

The key is the same as `WIRELENS_API_KEY` in the workspace's `.env.local`. The generator comes with the project data
(data zip). Without the `bom` block, or if the script is missing, the tab stays hidden.
