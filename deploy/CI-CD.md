# Wirelens CI/CD (Gitea Actions)

Two pipelines on the runner of the production server (label `windows`, host mode, one job at a time):

| | Code | Project data (confidential) |
|---|---|---|
| Gitea repo | `Wirelens` (also on public GitHub) | `Wirelens-data`, **private, never on GitHub** |
| Start it | push or merge to `main` | `.\deploy\Push-ProjectData.ps1 -Message "..."` on the development PC |
| Checks | all `tests/*.test.js` (every push, every branch) | `tools/check-data.js`: every rack, its JSON and 3D model |
| Puts live | `deploy/deploy-server.ps1 -Sha <commit>`: git pull, restart `AYK_Wirelens_Admin` only if `deploy/admin/` changed | `deploy/deploy-server.ps1 -DataFrom projects`: mirrors to `C:\apps\Wirelens\projects` |
| Then | site and admin service must answer; offline copies are rebuilt when their content changed | the same |

- A push to another branch only runs the tests: nothing goes live.
- Nothing is deployed when a test or check fails.
- New viewer feature **and** new data for it: push the code first, then the data.
- New harness PDFs: run the project's `pdf-index.py`, then `Push-ProjectData.ps1`.
- GitHub has its own workflow (`.github/workflows/pages.yml`) for the public demo page.

## One-time setup

1. Gitea, avatar, Settings, Actions, Runners: a user-level runner is **Idle** (it serves all repos).
2. Gitea, Wirelens, Settings: **Actions** ticked.
3. `C:\apps\Wirelens` is a clean clone on `main`: `git -C C:\apps\Wirelens status`.
4. The runner's account can write `C:\apps\Wirelens` and stop / start `AYK_Wirelens_Admin`; `node` and `npm` are on its PATH.
5. Create the repo `Wirelens-data`: **private**, empty (no README), Actions ticked. The push script stops if it is not private.
6. First push of the code to `main`, wait until it is green, then the first `Push-ProjectData.ps1`.

## When it is red

Gitea, the repo, Actions, the run, open the red step.

- **Tests** / **Check the racks**: the line says what is wrong. Nothing was deployed. Fix and push again.
- **"changed by hand"**: someone edited files in `C:\apps\Wirelens`; undo them (`git -C C:\apps\Wirelens status`), re-run.
- **"does not answer"**: nginx or the task `AYK_Wirelens_Admin` is down on the server.
- **"The site IS updated, but ..."**: only the offline downloads are old. Re-run when npm works or no download is running.

## Go back to an earlier version

- Code: `git revert <commit>` and push `main`.
- Data: in `dist\wirelens-data`: `git fetch --unshallow`, `git revert <commit>`, `git push`; also put the old files back in
  `projects\`, or the next `Push-ProjectData.ps1` sends the new ones again.
