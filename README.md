# Site Installation Progress

monday views on Holden project boards for site supervisors and project managers. The app has three parts, each
with its own page in this repository:

| Part | Folder | What it does |
|---|---|---|
| My week (board view) | repository root | The signed-in user's installation tasks in Outstanding, This week and Upcoming lists. Users enter Actual % and a weekly comment. Writes Actual %, Comments this week, Actual % Timestamp and Status. |
| Site installation (POAP widget) | `poap-summary/` | Planned against actual % and status for each installation package, from the weekly snapshots and the live board. Read-only. |
| Marked-up programme (POAP widget) | `poap-programme/` | The live installation programme against the Latest Baseline, with a status-date line and each task On track, Late or Done. Read-only. |

| | |
|---|---|
| App ID | 12415793 |
| Hosted on | Project boards |
| Used by | Site supervisors and project managers |

## Files

| File | What it holds |
|---|---|
| `index.html` | My week page |
| `css/styles.css` | My week styles |
| `js/monitoring.js` | Error monitoring for all three parts: sends errors to the central Error Ingest workflow |
| `js/load-diary.js` | Keeps a short record of page loads on the device, to show what happened on failed loads |
| `js/monday-sdk.js` | The monday SDK (`monday-sdk-js` 0.5.9), bundled in the repo |
| `js/diagnostics.js` | Start-up step log |
| `js/my-week.js` | My week: settings (`CONFIG`), API version, data loading, rendering and saving |
| `poap-summary/index.html`, `css/`, `js/` | Site installation widget, with its own copy of the SDK and `poap-summary.js` |
| `poap-programme/index.html`, `css/`, `js/` | Marked-up programme widget, with its own copy of the SDK and `poap-programme.js` |

Columns are found by title. Tasks are the lowest rows under an Install / Installation row.

## Workflow dependencies

- **Weekly programme snapshot** copies the Actual % and comments entered in My week, then clears "Comments this week".
- **Friday Actual % reminder** reads the Actual % Timestamp the app stamps.
- The two POAP widgets read the rows written by **Weekly programme snapshot**.

## monday.com API version

All monday.com calls use API version **2026-07**, the same as the n8n workflows (handover document, Section 9.1).
Each part creates its own SDK connection, so the version is set in three places:

| Part | Where |
|---|---|
| My week | `js/my-week.js`, `CONFIG.apiVersion` |
| Site installation | `poap-summary/js/poap-summary.js`, `monday.setApiVersion("2026-07")` after the SDK is created |
| Marked-up programme | `poap-programme/js/poap-programme.js`, `monday.setApiVersion("2026-07")` after the SDK is created |

To move to a newer API version, change all three, test each part on a test board, and release.

## Deploying

Pushing to `main` deploys through `.github/workflows/deploy.yml`, which calls Holden's shared monday deploy
workflow (`Holden-Installations/shared-workflows`, `monday-deploy.yml`). Pull requests to `main` run it too, and
it can be started by hand from the Actions tab. It needs the `MONDAY_API_TOKEN` repository secret.

When you change My week, update `window.APP_VERSION` in `js/my-week.js`.

Release steps (handover document, Section 8.7.5):
1. Make the change on a branch and open a pull request.
2. Test it against a test project board.
3. Merge; the pipeline deploys it to monday code as a new app version.
4. Tag the release and record it in the app version register (handover document, Section 9.3).
