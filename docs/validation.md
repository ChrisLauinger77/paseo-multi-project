# Validation

## Release v0.8.0 preflight — 2027-01-02

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, type checking, lint, and the format check passed. All 61 unit tests, 52 compatibility tests, and 15 browser tests passed with stock Paseo 0.23.3 and Chrome Headless Shell 161.0.8219.4. The integration suites ran sequentially against isolated daemons with test providers.

The prompt tests cover Local and Worktree follow-ups, including the rule against Local fallback for an explicitly requested fresh worktree. The daemon tests cover sending a follow-up to an idle worker over MCP and native tools, recovering both reports when a running worker produces one completion notification, restoring the subscription for an archived worker, and replaying older launch prompts. The opt-in real-provider smoke and native-device testing were outside this run.

The package dry run contained 38 files, including the manifest, both runtime entries, all imported local modules, the listing overview, and both declared assets. The stock daemon loaded the packed source without development dependencies. The declared screenshot matches the current task form and uses sample data. The production-only audit found zero vulnerabilities. The clean install reported 18 findings in the development dependency tree. The Paseo minimum remains `>=0.23.3`.

## Release v0.7.1 preflight — 2027-01-01

On Linux x64 with Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint, and the format check passed. All 59 unit tests, 47 compatibility tests, and 15 browser tests passed on stock Paseo 0.23.3. The integration suites used isolated daemons with only test providers enabled. The opt-in real-provider smoke and native-device testing were outside this run.

The package dry run contained 38 files, including the manifest, both runtime entries, all imported local modules, the listing overview, and both declared assets. The stock daemon loaded the packed source without development dependencies. The declared screenshot matches the current default task form and uses sample data. `npm audit --omit=dev` reported zero vulnerabilities. The Paseo requirement is unchanged from v0.7.0.

## No project workspace cleanup and saved archive default — 2027-01-01

Optional cleanup now includes the coordinator's own No project workspace when its folder is empty. The compatibility test verifies that the workspace stays with cleanup off, that a folder with files is kept and reported, and that an empty one is archived while an unrelated No project workspace and a managed worktree remain. The browser tests save the new default in Agent defaults, check that it preselects the archive dialog, and change the choice there without changing the saved default. They also verify that a settings update does not change an open dialog and that Archive waits for a delayed settings response. The compatibility test confirms that the empty managed folder is removed from disk. A file written just before archival verifies that a folder left behind by Paseo is reported with its path. The preserved managed worktree hosts a worker of the archived task, so it is a cleanup candidate.

On Linux x64 with Node 24.24.0 and stock Paseo 0.23.3, all 59 unit tests, 47 compatibility tests, and 15 browser tests passed, as did the format check, typecheck, and lint. The CI-pinned Node 22 runtime was not used for this run.

## Release v0.7.0 preflight — 2027-01-01

On Linux x64 with Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint, and the format check passed. All 59 unit tests, 46 compatibility tests, and 14 browser tests passed on stock Paseo 0.23.3 with Chrome Headless Shell 161.0.8219.4. The integration suites used isolated daemons with only test providers enabled. The opt-in real-provider smoke and native-device testing were outside this run.

The package dry run contained 38 files, including the manifest, both runtime entries, all 28 imported local modules, the listing overview, and both declared assets. The stock daemon loaded the packed source without development dependencies. The declared screenshot matches the current default task form and uses sample data. `npm audit --omit=dev` reported zero vulnerabilities. The full install reported 19 findings in the development dependency tree.

The manifest requires Paseo `>=0.23.3` for the daemon and connected app. Earlier compatibility checks below record the rejection of the v0.7.0 package on stock 0.15.4 and 0.23.2.

## No project replay after coordinator recovery — 2027-01-01

The regression reproduced `agent_request_outcome_unknown` when an unchanged launch was replayed after the coordinator recovered. On that response, the plugin now returns the same coordinator while it is idle or running. The test verifies that Paseo attempts to deliver the original prompt only once and that an archived coordinator is excluded. Four focused compatibility tests passed on stock Paseo 0.23.3, covering this case and the lost send and startup replies.

On Node 22.24.0 and npm 10.9.9, all 105 unit and compatibility tests and the focused No project browser test passed. Formatting, typecheck, and lint passed.

## No project first-turn recovery review follow-up — 2027-01-01

The regression test reproduced the launch error when the fake provider refused the first turn. The fix returns the existing coordinator in error. Two unchanged retries return the same coordinator and workspace with a single provider delivery attempt, even after the fake provider recovers. A message sent explicitly from the coordinator chat starts a turn. The lost-send-reply and lost-startup-reply tests also passed.

On stock Paseo 0.23.3 with Node 22.24.0 and npm 10.9.9, all 105 unit and compatibility tests and all 14 browser tests passed. Formatting, typecheck, and lint passed.

## No project prompt delivery and Refresh review follow-up — 2027-01-01

The regression tests reproduced the extra naming session and failed Refresh with fake providers. The fixture now disables every built-in provider without a test adapter. With workspace naming configured, a No project launch starts one coordinator model session. The tests also verify that the task is withheld when the managed directory is missing, a lost send reply delivers the prompt and inline image only once, and Refresh unblocks Start task after a failed provider-options request. The lost-startup-reply test still verifies recovery after workspace archival.

On Linux x64 with Node 22.24.0 and npm 10.9.9, formatting, typecheck, lint, and the package dry run passed. All 59 unit tests, 45 compatibility tests, and 14 browser tests passed on stock Paseo 0.23.3 with Chrome Headless Shell 161.0.8219.4.

## No project coordinator — v0.7.0 — 2027-01-01

The manifest enforces Paseo `>=0.23.3` for the daemon and the client app. This is the first stable release that enables projectless workspaces on the server plugin connection. Isolated stock Paseo 0.15.4 and 0.23.2 daemons rejected the v0.7.0 package at load time. Paseo 0.23.2 already advertises the app feature. An isolated probe on 0.23.2 reproduced a refused server plugin creation that left a managed workspace visible to the app. [Paseo server plugin fix](https://github.com/getpaseo/paseo/pull/14087)

On Linux x64 with Node 22.24.0 and npm 10.9.9, formatting, typecheck, lint, and the format check passed. All 59 unit tests, 42 compatibility tests, and 14 browser tests passed on stock Paseo 0.23.3 with Chrome Headless Shell 161.0.8219.4. The standalone compatibility run also passed. The package dry run contained 38 files, and the stock daemon loaded the packed source without development dependencies. The declared screenshot shows the default task form with sample data.

The integration tests verify separate managed directories, placement in the daemon-provided directory, unchanged retries after a lost response and a settings change, and Worktree creation in a selected worker project. They check attachment validation before workspace creation, attachment delivery over MCP and native tools on session open and resume, definite startup failure cleanup, preserved workspace and identity after uncertain failures, and preservation of managed workspaces that contain archived agents or belong to an archived task. The unit tests cover missing and throwing parent lookups. The browser test saves No project, launches a task, and reopens its coordinator from Recent tasks.

The lost-failure regression test discards the reply after cleanup archives the workspace. It then verifies that an unchanged retry replays the original request, receives another daemon-confirmed failure, and can submit with a fresh identity. The separate workspace and agent requests could fail that replay before agent-stage progress once archival removed the directory. Using Paseo's combined workspace and initial-agent creation for No project keeps the failure replayable. All nine focused compatibility cases and the focused browser case passed after this change. The full rerun passed all 101 unit and compatibility tests and all 14 browser tests.

The tests use isolated daemons and deterministic providers. The opt-in real-provider smoke and native-device tests did not run.

## Paseo 0.23.3 minimum for v0.7.0 — 2027-01-01

Plugin v0.7.0 requires `>=0.23.3`. This is the first stable Paseo release with the [server plugin fix for No project workspaces](https://github.com/getpaseo/paseo/pull/14087). The stock manifest validator rejects 0.23.2 and accepts 0.23.3 for both the daemon and the connected app. The README lists the requirements from earlier release tags.

On Linux x64 with Node 22.24.0 and npm 10.9.9, formatting, typecheck, lint, and the format check passed. All 58 unit tests, 34 compatibility tests and 13 browser tests passed on stock Paseo 0.23.3 with Chrome Headless Shell 161.0.8219.4. The standalone compatibility run passed as well and included loading the packed plugin without development dependencies. A separate stock Paseo 0.23.2 daemon rejected the packed plugin with the new minimum.

## Paseo 0.23.2 compatibility — 2026-12-30

The [PR #89 CI run](https://github.com/ChrisLauinger77/paseo-multi-project/actions/runs/52734365391/job/163211602747) opened Agent defaults in both layouts but timed out checking the old URL. The browser test now accepts either settings route for the fixture's exact host and plugin. Both desktop and compact tests also passed on 0.22.4, including the checks that going back preserves the task draft.

With the updated test in a separate installation of PR #89 (`0ddde28`), typecheck, lint, formatting checks, 58 unit tests, 34 compatibility tests and all 13 browser tests passed against stock Paseo 0.23.2. The run used Linux x64, Node 22.24.0, npm 10.9.9, Chrome Headless Shell 161.0.8219.4, isolated daemons and test providers. The plugin runtime and minimum Paseo version are unchanged. Native devices and the opt-in real-provider smoke were not tested.

## Release 0.6.0 preflight — 2026-12-30

On macOS arm64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. All 58 unit tests, 34 compatibility tests and 13 browser tests passed against stock Paseo 0.22.4 with Chrome Headless Shell 161.0.8219.4. The tests used isolated daemons and test providers. The opt-in real-provider smoke and native device tests did not run. `npm audit --omit=dev` reported no vulnerabilities. The full install reported 16 vulnerabilities in the development dependency tree.

Worktree naming coverage checks the workspace title and actual Git branch, verifies that follow-up worktrees start from the selected base even after the first worker commits, and replays a coordinator request seeded with a prompt recorded from v0.5.0. Before the version bump, all three focused compatibility tests and typecheck passed in a separate stock Paseo 0.15.0 installation. Changing a shared prompt line in a temporary checkout made the historical replay test fail with the expected key conflict. The Paseo minimum remains `>=0.15.0`.

The package dry run contained 38 files, including the manifest, both entries, all runtime modules, the listing overview and both declared assets. The compatibility suite loaded the packed source without development dependencies. The declared screenshot still matches the current task form and shows sample data.

## Release 0.5.0 preflight — 2026-12-26

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. `npm audit --omit=dev` reported no vulnerabilities. All 58 unit tests and 32 compatibility tests passed against stock Paseo 0.22.4, and all 13 browser tests passed (1.1 minutes) with Chrome Headless Shell 161.0.8219.4.

This release adds the worktree base setting described below. Before the version bump, the same source passed typecheck and the compatibility tests in a separate stock Paseo 0.15.0 installation with Node 24.24.0. Versions between 0.15.0 and 0.22.4 were not rerun. Tests used isolated daemons and deterministic providers. The opt-in provider smoke and native device tests did not run.

The package dry run included 38 files covering the manifest, both entry points, 28 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The listing screenshot was replaced with one from this browser run because the task form now shows the worktree base. The Paseo minimum remains `>=0.15.0`. Tasks that start worktrees from the current branch now send the selected projects' branch names to the agent provider. Attachment retention is unchanged.

## Worktree base setting — 2026-12-26

On Linux x64 with Node 24.24.0 (CI pins 22.24.0), typecheck, lint, 58 unit tests, 32 compatibility tests and all 13 browser tests passed against stock Paseo 0.22.4. Typecheck and the 32 compatibility tests also passed in a separate 0.15.0 installation; browser tests did not run there.

A new compatibility test checks out a branch with an unpushed commit that its remote ref lacks. The discovery tool returns the local branch ref, `create_workspace` with that ref starts the worktree at the unpushed commit, and omitting it still starts from the default branch. The test also covers a detached HEAD, an unchanged launch retry after a branch switch, and that branch names of unselected projects and of Default branch tasks are not returned. Unit tests cover the limit of four concurrent Git lookups, their cancellation, and branch names Paseo cannot use exactly. A probe of the 0.22.4 base resolver confirmed that it trims a trailing non-breaking space and refuses names ending in `/HEAD`. The coordinator settings browser test saves the new default and launches with it. The tests call the tools directly; a real model following the new prompt instruction has not been exercised.

## Release 0.4.0 preflight — 2026-12-25

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. `npm audit --omit=dev` reported no vulnerabilities. All 40 unit tests and 31 compatibility tests passed against stock Paseo 0.22.4, and all 13 browser tests passed (1.1 minutes) with Chrome Headless Shell 161.0.8219.4.

This release adds the settings button described below and updates development dependencies. Paseo 0.15.0 and the versions between it and 0.22.4 were not rerun. Tests used isolated daemons and deterministic providers. The opt-in provider smoke and native device tests did not run.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The listing screenshot was replaced with one from this browser run because the task screen now shows the settings button. The Paseo minimum remains `>=0.15.0`. Provider data delivery and attachment retention are unchanged.

## Settings button on the task screen — 2026-12-24

On Linux x64, typecheck, lint, the format check, all 71 unit and compatibility tests and all 13 browser tests passed against stock Paseo 0.22.4. The desktop and compact form tests open Agent defaults with the new button, go back and check that the task text and selected projects are kept. Another test holds a launch and checks that the button is disabled until it finishes; it failed before the fix. The button uses `openSettings`, which the published 0.15.0 plugin types already declare; the change was not run on 0.15.0. The provider smoke and native devices were not tested.

## Release 0.3.1 preflight — 2026-12-24

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. `npm audit --omit=dev` reported no vulnerabilities. All 40 unit tests and 31 compatibility tests passed against stock Paseo 0.22.4, and all 12 browser tests passed (1.0 minute) with Chrome Headless Shell 161.0.8219.4.

This release fixes the launch retry after an upgrade described below. Before the version bump, the same source passed typecheck and the same tests in a separate stock Paseo 0.15.0 installation with Node 24.24.0. Versions between 0.15.0 and 0.22.4 were not rerun. Tests used isolated daemons and deterministic providers. The opt-in provider smoke and native device tests did not run.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The interface is unchanged since 0.3.0, so the listing screenshot remains current. The Paseo minimum remains `>=0.15.0`. Provider data delivery and attachment retention are unchanged.

## Launch retry after an upgrade — 2026-12-24

Version 0.3.0 added a title to the coordinator workspace request. Retrying a launch whose workspace was created by 0.2.2 therefore failed with `workspace_request_key_conflict`. Launch now repeats the request without the title after that conflict.

On Linux x64 with Node 24.24.0 (CI pins 22.24.0), typecheck, 40 unit tests and 31 compatibility tests passed against stock Paseo 0.22.4 and in a separate 0.15.0 installation. All 12 browser tests, including the project list reload tests, passed on 0.15.0 and were not rerun on 0.22.4. Two new compatibility tests cover a workspace created with the old request, with and without an existing coordinator; both failed without the fix. A temporary test also ran the launch code of 0.2.2 and 0.3.0 before retrying with this version. Each retry returned the original workspace and left one workspace and one coordinator. Versions between 0.15.0 and 0.22.4, the provider smoke and native devices were not tested.

## Release 0.3.0 preflight — 2026-12-24

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. `npm audit --omit=dev` reported no vulnerabilities. All 40 unit tests and 29 compatibility tests passed against stock Paseo 0.22.4, and all 12 browser tests passed (1.0 minute) with Chrome Headless Shell 161.0.8219.4.

This release combines the coordinator project setting, the coordinator workspace title and the project list reload described below. The first two passed on Paseo 0.15.0 before the reload was added. This run did not repeat 0.15.0 or the versions between it and 0.22.4. Tests used isolated daemons and deterministic providers. The opt-in provider smoke and native device tests did not run.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The task form is unchanged unless a coordinator project is set, so the listing screenshot remains current. The Paseo minimum remains `>=0.15.0`. Provider data delivery and attachment retention are unchanged.

## Coordinator project list reload — 2026-12-24

On Linux x64 with Node 24.24.0 (CI pins 22.24.0), typecheck, lint, the format check, 40 unit tests, 29 compatibility tests and 12 browser tests passed against stock Paseo 0.22.4. Two new browser tests register a project and set it as the coordinator project while the task form or Agent defaults is open. Both failed without the reload. They also check that a project that is still missing after the reload is reported. Other Paseo versions, the provider smoke and native devices were not tested.

## Coordinator project setting — 2026-12-24

On macOS arm64 with Node 22.23.2 (CI pins 22.24.0) and npm 10.9.8, formatting, typecheck, lint and the format check passed. All 40 unit tests and 29 compatibility tests passed against stock Paseo 0.22.4, and all ten browser tests passed (56.6 seconds) with Chrome Headless Shell 161.0.8219.4. The same source passed typecheck and the same tests in a separate Paseo 0.15.0 installation. Versions between them were not rerun.

The compatibility tests launch from a non-Git coordinator project with Worktree targets, check that this project is absent from the coordinator's prompt, create a target worktree through the coordinator's tools, and check provider options in the coordinator project's directory. They also cover the unset setting, a removed and a changed project, and one coordinator after a lost response when the setting loads before the retry. The browser tests save, keep, clear and replace the setting, block a launch with a removed or changed project, and retry a launch after a failed settings read. They also check that a settings read failure after a successful one blocks the launch. Agent defaults with a project list that fails to refresh was not tested.

Test providers are deterministic. The author of #78 also reported one real task with Claude, using a build that included #76: the coordinator started in the configured project, and only the two selected projects got workers. The opt-in provider smoke and native device tests did not run. The Paseo minimum remains `>=0.15.0`.

## Coordinator workspace title — 2026-12-24

On macOS arm64 with Node 22.23.2 (CI pins 22.24.0) and npm 10.9.8, formatting, typecheck, lint and the format check passed. All 30 unit tests, 24 compatibility tests and eight browser tests passed against stock Paseo 0.22.4 with Chrome Headless Shell 161.0.8219.4. The same source passed typecheck and the same tests in a separate Paseo 0.15.0 installation. Versions between them were not rerun. The new compatibility test checks the workspace and coordinator titles and an unchanged launch retry. No paid provider smoke or native device tests ran.

## Release 0.2.2 preflight — 2026-12-23

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. npm reported 16 vulnerabilities in the development dependency tree and none with `npm audit --omit=dev`.

All 30 unit tests and 23 compatibility tests passed against stock Paseo 0.22.4. All eight browser tests passed (46.5 seconds) with Chrome Headless Shell 161.0.8219.4. The new test empties the provider snapshots sent to the app and checks that Agent defaults still lists providers through the server RPC. It timed out with the previous settings screen code. The app's switch to such a connection was traced in its bundle and not exercised in the desktop app.

Before the version bump, the same fix also passed typecheck, all 30 unit, 23 compatibility and eight browser tests in a separate stock Paseo 0.15.0 installation with Node 24.24.0. Versions between 0.15.0 and 0.22.4 were not rerun. Tests used isolated daemons and deterministic providers. No paid provider smoke or native device tests ran.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The interface is unchanged, so the listing screenshot remains current. The Paseo minimum remains `>=0.15.0`. Provider data delivery and attachment retention are unchanged.

## Release 0.2.1 preflight — 2026-12-23

On Linux x64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. npm reported 16 vulnerabilities in the development dependency tree and none with `npm audit --omit=dev`.

All 30 unit tests and 23 compatibility tests passed against stock Paseo 0.22.4. All seven browser tests passed (42.9 seconds) with Chrome Headless Shell 161.0.8219.4. They cover saving the default isolation, starting a task form with it, overriding it for one task and keeping that choice on a launch retry. Tests used isolated daemons and deterministic providers. No paid provider smoke or native device tests ran.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The listing screenshot still matches the desktop form with sample data. The Paseo minimum remains `>=0.15.0`. Provider data delivery and attachment retention are unchanged.

## Release 0.2.0 preflight — 2026-12-14

On macOS arm64 with Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint and the format check passed. npm reported 12 vulnerabilities in the development dependency tree and none with `npm audit --omit=dev`.

All 29 unit tests and 23 compatibility tests passed against stock Paseo 0.21.3. The orchestration tests used the worker configuration from the coordinator prompt and verified default completion delivery over both MCP and native tools. The first browser run lacked the required Chromium executable. With Chrome Headless Shell 160.0.8195.19 installed in a temporary directory, all seven browser tests passed (42.1 seconds). Tests used isolated daemons and deterministic providers. No paid provider smoke or native device tests ran.

The package dry run included 37 files covering the manifest, both entry points, 27 runtime modules, the overview and both declared assets. The stock daemon loaded the packed source without development dependencies. The listing screenshot still matches the desktop form with sample data. The Paseo minimum remains `>=0.15.0`. Setup, provider data delivery and attachment retention are unchanged.

## Release 0.1.9 preflight — 2026-12-11

On macOS arm64 with CI-pinned Node 22.24.0 and npm 10.9.9, a clean `npm ci`, formatting, typecheck, lint, and the format check passed. Against stock Paseo 0.21.0, all 29 unit and 23 daemon compatibility tests passed (55.81 seconds), and all seven Chromium browser tests passed (44.5 seconds) using Chrome Headless Shell 159.0.8154.6. The suites ran sequentially against isolated daemons with temporary data and deterministic test providers.

The package dry run listed 37 files, including the manifest, both runtime entries, all 27 local runtime modules, the overview, and both declared assets. The compatibility suite loaded the packed source without development dependencies. The declared screenshot was refreshed from the desktop browser run and inspected for the current interface, alphabetical project order, and sample data.

The release keeps the minimum at `>=0.15.0` and does not change setup, provider data flow, or attachment retention. Older compatibility evidence below comes from earlier runs. No real-provider smoke or native-device tests ran.

## Paseo 0.21.0 development baseline — 2026-12-11

[PR #53](https://github.com/ChrisLauinger77/paseo-multi-project/pull/53) updates all four Paseo development pins to 0.21.0. CI typechecking failed because the synthetic session-open request was missing the newly required `capabilities` field. Once that fixture was fixed, the daemon tests exposed a second issue. The MCP test client now uses the agent-specific URL and headers provided by the stock daemon to the test provider instead of constructing a URL from the agent ID. Plugin runtime code and the manifest minimum (`>=0.15.0`) are unchanged.

A separate installation of the PR lockfile on macOS arm64 with CI-pinned Node 22.24.0 and npm 10.9.9 passed typecheck, lint, formatting, all 29 unit tests, all 23 daemon compatibility tests and all seven Chromium browser tests after the fixture fixes. A separate 0.20.3 installation also passed typecheck, lint, the unit suite and two focused daemon tests covering MCP discovery and orchestration. No real-provider smoke or native-device tests ran.

## Paseo 0.19.3 development baseline — 2026-12-09

[PR #47](https://github.com/ChrisLauinger77/paseo-multi-project/pull/47) updates all four Paseo development pins to 0.19.3. Its browser checks initially timed out because the stock app [asks for client plugin approval](https://github.com/getpaseo/paseo/pull/11717) before rendering the plugin. The isolated browser fixture now verifies the prompt identifies Multi-project tasks and clicks Allow when present. It still waits for the requested screen to render. This changes neither plugin runtime code nor the manifest minimum (`>=0.15.0`).

On macOS arm64 with CI-pinned Node 22.23.5, a clean `npm ci`, typecheck, lint and format check passed. All 28 unit, 23 daemon compatibility and seven Chromium tests passed against 0.19.3. A separate 0.18.1 installation also passed two focused Chromium tests covering first entry to Settings and Tasks without an approval prompt. No real-provider smoke or native-device tests ran.

## Release 0.1.8 preflight — 2026-11-26

The release candidate uses stock Paseo 0.17.5, CI-pinned Node 22.23.5, and npm 10.9.9 on macOS arm64. A clean `npm ci` passed, followed by formatting, typecheck, lint, and the format check. All 28 unit, 23 compatibility, and seven Chromium browser tests passed. The compatibility suite loaded the packed source without development dependencies.

The package dry run listed 36 files and included the manifest, both runtime entries, all 26 local runtime modules, the overview, and both declared assets. The declared screenshot was refreshed from a stock-browser test with sample projects and attachments and compared with the fresh desktop release capture. Earlier evidence below covers the focused 0.15.0 tests. The real-provider smoke and native-device testing remain opt-in or separate from this preflight.

## Per-provider agent defaults — 2026-11-26

On macOS arm64 with CI-pinned Node 22.23.5 and npm 10.9.9, typecheck, lint and formatting passed against the branch's stock Paseo 0.17.5 pin. All 28 unit tests, 23 compatibility tests and seven Chromium browser tests passed. The package dry run listed 36 files. The compatibility suite loaded the packed source without development dependencies. An earlier run against Paseo 0.17.3 covered the initial defaults implementation.

The three focused provider-defaults browser tests also passed in a separate stock Paseo 0.15.0 installation. Its typecheck and lint passed after removing two newer session-hook fields from an existing test fixture in that copy. Browser coverage includes desktop and compact settings, project-only options, clearing hidden child values, selective recovery when a provider rejects stale values, catalog failure recovery, conflicted saves and removals, task-only overrides, and unchanged launch retries after saved settings change.

## Release 0.1.7 preflight — 2026-11-19

This release publishes the minimum-only requirement `>=0.15.0` (no upper bound), replacing v0.1.6's `>=0.15.0 <0.17.0`. The manifest, README and distributed overview agree. Since v0.1.6, the only distributed-file changes are the manifest requirement, the overview's compatibility sentence, README text and `package.json` version/development pins; plugin runtime code, data access and attachment storage/retention are unchanged. The development baseline is stock Paseo **0.16.2**. Compatibility claims rest on the evidence below: 0.15.4 for the 0.15 series, 0.16.0 and 0.16.2, and 0.17.0-beta.1.

A clean `npm ci` with CI-pinned Node **22.23.5** / npm **10.9.9** on macOS arm64 at the release revision was followed by passing `format`, `typecheck`, `lint` and `format:check`. All **51 unit/compatibility tests** passed (28 unit, 23 compatibility; 100.9 seconds), and all **four Chromium browser tests** passed (44.3 seconds) with Playwright's Chrome Headless Shell 159.0.8154.6. No tests were skipped. `npm pack --dry-run --ignore-scripts` lists 30 files, including the manifest, both runtime entries, all 23 runtime modules reachable from them, the overview and the declared screenshot; the compatibility suite loaded the packed source without development dependencies. The declared `assets/screenshot.png` was compared with this run's desktop form capture and still shows the current interface with sample data. No real-provider smoke or native-device test was run.

## Default 0.16.2 test baseline — 2026-11-19

The development baseline moves to exact published **0.16.2** versions of `@getpaseo/client`, `@getpaseo/plugin`, `@getpaseo/protocol` and `@getpaseo/server` (Renovate PR #22). The PR's CI failed only on the hardcoded `0.16.0` package version assertion, before the remaining compatibility tests ran. Tests now take `PASEO_VERSION` from the `@getpaseo/server` pin in `package.json`: the fixture's `daemonVersion`/`appVersion`, the opt-in real-provider fixture and the compatibility assertion, which now checks that all four installed Paseo packages equal the pin. Future grouped Paseo updates need no test version edits. The manifest minimum `>=0.15.0` is unchanged. No plugin runtime code changed, and no assertions were weakened.

Clean `npm ci` with CI-pinned Node **22.23.5** / npm **10.9.9** on macOS arm64 installed all four Paseo packages at 0.16.2. The server's bundled JavaScript identifies `@getpaseo/app` as 0.16.2, while its Expo manifest still reports 0.16.1. Type checking, linting and formatting passed. All **51 unit/compatibility tests** passed (104.9 seconds), including the packed-source load. All **four Chromium browser tests** passed (46.5 seconds) with Playwright's Chrome Headless Shell 159.0.8154.6, installed via `npx playwright install chromium` as in CI. No real-provider smoke or native-device test was run.

## Minimum-only requirement and Paseo 0.17.0-beta.1 check — 2026-11-19

The manifest requirement changed from `>=0.15.0 <0.17.0` to `>=0.15.0`. The plugin no longer caps the Paseo version, so new Paseo releases load without a plugin release; incompatibilities are fixed in plugin releases instead. Most registry plugins use a minimum-only range: a scan of all 226 npm-distributed registry plugins found 203 whose latest version declares only a minimum, while the 21 bounded ones republish to extend their upper bound with each Paseo minor series.

Against the stock `assertPluginCompatibility` from `@getpaseo/protocol@0.17.0-beta.1`, the previous range was rejected ("requires Paseo >=0.15.0 <0.17.0. Your daemon is 0.17.0-beta.1"). The new `>=0.15.0` range is accepted, because the host also checks the prerelease's stable core 0.17.0.

The plugin was tested against unmodified published **0.17.0-beta.1** packages (`@getpaseo/client`, `@getpaseo/plugin`, `@getpaseo/protocol`, `@getpaseo/server`, npm `beta` tag) in a separate copy of the repository, with Node **22.23.5** / npm **10.9.9** on Linux x86_64. Only the four package pins, the lockfile, fixture `daemonVersion`/`appVersion` and the package version assertion were changed to 0.17.0-beta.1. The plugin source was unchanged. Results:

- `npm run typecheck` and `npm run lint`: passed.
- `npm test`: all **51 unit/compatibility tests** passed (93.1 seconds), including the packed-source load and the stock server version assertion for 0.17.0-beta.1.
- `npm run test:browser`: all **four Chromium browser tests** passed (46.6 seconds) against the bundled 0.17.0-beta.1 web app. An external Playwright config pointed at the sandbox's preinstalled Chrome for Testing 153.0.8010.12, because the pinned Playwright's browser download was absent.

A fresh lockfile-free `npm install` with the beta pins failed inside npm's peer resolution (`Cannot read properties of null (reading 'edgesOut')`, involving vitest). Installing over the existing lockfile succeeded. The default development baseline stays at 0.16.0; no real-provider smoke or native-device test was run. The published v0.1.6 keeps its `<0.17.0` cap until a new plugin release.

## Default 0.16.0 test baseline — 2026-11-16

The development baseline now uses exact published **0.16.0** versions of `@getpaseo/client`, `@getpaseo/plugin`, `@getpaseo/protocol` and `@getpaseo/server`, with the npm-generated lockfile, compatibility/browser fixture, version assertion and opt-in real-provider fixture synchronized. These pins select the isolated test host; they do not constrain the Paseo installation on the user's machine. The supported range remains `>=0.15.0 <0.17.0`, and earlier 0.15.4 results remain support evidence for the 0.15 series.

This is a development follow-up after **v0.1.6**. The published tag is unchanged and retains its documented 0.15.4 release-test baseline. Pin descriptions in the earlier validation sections below refer to the revisions tested at that time.

Clean `npm ci` with CI-pinned Node **22.23.5** / npm **10.9.9** on Linux x86_64 passed, followed by all **51 unit/compatibility tests** (28 unit and 23 compatibility; 70.32 seconds) and all **four real Chromium browser tests** (38.4 seconds), with no skips. Type checking, linting, formatting and the 30-file package dry run passed. The compatibility suite loaded packed source without development dependencies. Installed package inspection confirmed all four Paseo packages are 0.16.0; the server's bundled JavaScript identifies `@getpaseo/app` as 0.16.0.

The fixture adaptations are test-only: remove the obsolete `AgentClient.listFeatures` method and provide the new `background` and `metadata` session-hook request fields. No runtime plugin code, manifest compatibility range or user data flow changed, and no assertions were weakened. The optional real-provider fixture's versions were updated and type checked, but no real-provider smoke was run.

Browser testing used installed **Chromium 156.0.8078.79** through an external config at `/workspace/work/paseo-baseline-0.16/browser.config.ts`, preserving the tracked config and the previously documented download workaround. Command logs are in `/workspace/work/paseo-baseline-0.16/logs/`; six screenshots are in `/workspace/work/paseo-baseline-0.16/repo/artifacts/`. Tests used deterministic providers, isolated loopback daemons and temporary resources under `/workspace/work/paseo-baseline-0.16/tmp`; no installed daemon/app or running agents were changed. Native-device behavior remains untested.

## Release 0.1.6 preflight — 2026-11-16

A clean `npm ci` with CI-pinned Node **22.23.5** / npm **10.9.9** on Linux x86_64 was followed by all **51 unit/compatibility tests** (28 unit, 23 compatibility; 54.49 seconds) and all **four Chromium browser tests** (34.9 seconds) passing against the unchanged stock Paseo **0.15.4** development baseline. No tests were skipped. Type checking, linting, formatting and `npm pack --dry-run --ignore-scripts` passed. The package contains 30 files, including the manifest, both runtime entries, all imported runtime modules, updated overview and declared screenshot. The compatibility suite loaded the packed source without development dependencies.

The browser run used installed **Chromium 156.0.8078.79**, selected through an external config at `/workspace/work/paseo-v0.1.6/browser.config.ts`; the tracked Playwright config is unchanged. This retains the documented workaround for the pinned browser download's HTTP 403. Six new screenshots are in `/workspace/paseo-multi-project/artifacts/`; the desktop form and compact archive dialog were visually inspected. The declared `assets/screenshot.png` was also inspected and still shows the current interface with sample data. Command logs are in `/workspace/work/paseo-v0.1.6/logs/`.

The stable **0.16.0** evidence below was completed before the release version bump and is reused for this release. The final requirement remains `>=0.15.0 <0.17.0`, synchronized across the manifest, README and distributed overview. Development dependencies and the default fixture stay at 0.15.4. No 0.15.0 run is claimed. These release changes only synchronize version metadata and the tagged README example; plugin runtime behavior is unchanged.

All release tests used isolated loopback daemons, temporary homes/projects/worktrees/attachments beneath `/workspace/work/paseo-v0.1.6/tmp`, and deterministic provider adapters. No normal daemon was changed, permission requests were not granted, and no real-provider smoke or native-device testing was performed.

## Stable Paseo 0.16 compatibility — 2026-11-16

Verdict: compatible with unmodified published stable Paseo **0.16.0**, including its matching bundled web app. The final manifest range is `>=0.15.0 <0.17.0`, declaring support for the 0.15 and 0.16 minor series. Patch releases within those series are assumed compatible under the user's policy. No 0.15.0 installation or test was performed; 0.15.4 evidence below is reused, not a new runtime run.

### Environment and release identity

- Plugin: version 0.1.5, starting commit `c47d423cc37cda48b081f32040c9a7621bbabc28` (lock file maintenance).
- Linux x86_64; CI-pinned Node **22.23.5**, npm **10.9.9**. Tooling was installed in the dedicated test root, with no global installation.
- Published `@getpaseo/client`, `@getpaseo/plugin`, `@getpaseo/protocol` and `@getpaseo/server`: all **0.16.0**, confirmed in the npm-generated target lockfile and installed dependency tree. The server's bundled JavaScript identifies both the Expo manifest and `@getpaseo/app` as **0.16.0**.
- npm `latest` resolved to 0.16.0 (the `beta` tag also pointed to that same stable version). [Upstream v0.16.0](https://github.com/getpaseo/paseo/releases/tag/v0.16.0) is marked `prerelease: false`, published 2026-11-16 at 06:58:16 UTC. No beta packages or unreleased source were used.
- Reviewed the release's plugin changes and breaking removal of `agent.turn.after.timeline`. This plugin does not use that field. No plugin runtime changes were required.

### Results

| Check against 0.16.0                                         | Result                                           |
| ------------------------------------------------------------ | ------------------------------------------------ |
| Clean `npm ci` from the separately generated target lockfile | Passed                                           |
| `npm run typecheck`                                          | Passed after test-only fixture adaptations below |
| `npm run lint`                                               | Passed                                           |
| `npm run format` / `npm run format:check`                    | Passed                                           |
| `npm run test:unit`                                          | 28 passed across 4 files                         |
| `npm run test:compat`                                        | 23 passed, no skips; 70.79 seconds               |
| `npm run test:browser`                                       | 4 passed, no skips; 37.6 seconds                 |
| `npm pack --dry-run --ignore-scripts`                        | Passed; 30 distributable files                   |

The unchanged compatibility assertions exercise coordinator discovery, MCP/native tools, Local/Worktree creation, parent links and completion notifications, retries, attachments and scoped delivery, archival with both worker choices, and safe optional Local workspace cleanup. The packed-source case loads the distributed source without development `node_modules`. Browser coverage includes subscription snapshot/failure handling, desktop (1440 × 1000) and compact (390 × 844) flows, file input, task launch, navigation and archive recovery against the real stock daemon and bundled 0.16.0 UI.

The stock protocol's `assertPluginCompatibility` checks the manifest range against the supplied runtime version and its stable core. Both daemon and connected browser app accepted the actual `>=0.15.0 <0.17.0` manifest throughout these runs. There was no prerelease range exception, manifest bypass or patched host.

### Harness adaptations and infrastructure

Changes were confined to the separate 0.16 target installation:

- Set all four direct Paseo development dependencies to exact 0.16.0 and generated the target lockfile using npm 10.9.9.
- Set fixture `daemonVersion`, driver `appVersion`, package version assertion and descriptive test text to the actual 0.16.0 installation.
- Removed the obsolete `listFeatures` test-adapter method, which is absent from the 0.16 `AgentClient` type.
- Added `background: false` and `metadata: {}` to the synthetic session-open request required by the 0.16 hook type. Initial type checking failed on these fixture differences; the adapted target passed. No assertions were weakened or skipped.
- Playwright's pinned Chromium download (revision 1254 / Chrome for Testing 158.0.8127.18) failed with HTTP 403, `Domain forbidden`. The browser suite passed using installed **Chromium 156.0.8078.79**, selected with temporary target-only `launchOptions.executablePath: "/usr/bin/chromium"`. This is an infrastructure fallback, not evidence for the unavailable pinned browser build.

The final review checkout keeps its original package.json, package-lock.json and default 0.15.4 fixture unchanged. Its clean `npm ci`, type checking, linting, formatting and package dry run also passed. No shared runtime changes introduced a reason to rerun the historical 0.15.4 integration/browser suite.

### Isolation and retained evidence

All new daemons used the stock fixture's loopback address and OS-assigned ports, temporary homes, projects, managed worktrees, attachments and fake-provider history beneath `/workspace/work/paseo-release/tmp`. Daemon suites ran sequentially. Fixture cleanup closed daemons and removed their temporary resources. No normal Paseo daemon/app was changed, no global Paseo packages were installed, no permissions were granted and no real provider credentials or paid models were used. No release or registry submission was performed during validation.

- Review branch: `compat/paseo-0.16-release` at `/workspace/work/paseo-release/review`.
- Separate 0.16 target checkout: `/workspace/work/paseo-release/target`.
- Command logs: `/workspace/work/paseo-release/logs`.
- Target lockfile: `/workspace/work/paseo-release/target/package-lock.json`; complete temporary harness patch: `/workspace/work/paseo-release/evidence/target-harness.patch`.
- Six screenshots: `/workspace/work/paseo-release/target/artifacts/{desktop,compact}{-form,-archive,}.png`. The desktop and compact form screenshots were visually inspected; they show the stock app hosting the task form. Screenshots cover forms, recent tasks and archive dialogs.
- Upstream release metadata: `/workspace/work/paseo-release/upstream-release.json`.

These paths describe this managed Linux sandbox, not the user's personal Linux machine. Adapter/browser tests do not establish real-model behavior or native iOS/Android compatibility. Those limitations and the prior 0.15.4 results remain below.

Baseline: unmodified published Paseo 0.15.4 packages, Node 22.20.0, Linux x86_64. No changes were made to the Paseo repository or the normal daemon.

Release 0.1.4 preflight on 2026-11-15: all 26 unit/compatibility tests and both Chromium browser tests passed on Node 22.20.0. Type checking, linting, formatting and the package dry run also passed. The distributable contains the manifest, runtime entries and modules, overview and declared screenshot.

Release 0.1.5 preflight on 2026-11-15: a clean `npm ci` with CI-pinned Node 22.23.5 / npm 10.9.9 was followed by all 51 unit/compatibility tests (28 unit and 23 compatibility) and all four Chromium browser tests passing on Linux x86_64. Type checking, linting, formatting and the package dry run passed. The distributable contains 30 files, including the new task-refresh and session-hook modules, overview and declared screenshot; the stock host loaded the packed source without development dependencies. The Paseo baseline remains 0.15.4 and no real-provider smoke was run for this release. Earlier release and audit results below are historical evidence.

Audit improvements and review follow-up verified on 2026-11-15 with Node 24.22.2, Linux x86_64: 28 unit tests, 23 compatibility tests and all four Chromium browser tests passed. Type checking, linting and formatting passed. The Node 22.20.0 baseline and release evidence above remain historical results; this audit run did not use the CI-pinned Node 22 runtime. The results below describe the current automated coverage. No real-provider smoke was run for these changes.

Minor review follow-up on 2026-11-15, also with Node 24.22.2: all 28 unit tests and four browser tests passed again, with explicit task-query freshness for subscription retries. The focused attachment-rejection compatibility case passed (22 cases skipped), including a raw launch RPC that bypasses client parsing and verifies server rejection of a 20 MiB + 1 byte task total. Type checking, linting and formatting also passed.

- `npm run test:unit`: 28 tests passed across all four client/server test files; the unit command excludes the compatibility suite. Covers tolerant session-open attachment labels (including oversized task text and unknown fields), non-throwing parent lookup, history exclusion and warning redaction; trailing task-list debounce with a two-second maximum wait during sustained updates, initial/reconnect snapshots and cleanup; fresh launch identities after success or a confirmed definite failure; target validation, Worktree selection before targets, non-Git gating, required inputs, duplicate submission, frozen pending input and identical retry after a lost response, attachment reference retention and blocked submission during uploads/errors.
- `npm run test:compat`: 23 tests passed. Real isolated stock daemon, plugin subprocess/compiler, and SDK transport; typed test provider adapter. Exercises MCP and native tool catalogs, scoped discovery, Local/Worktree creation, parent links, concurrent completion envelopes, idempotent coordinator creation, stale targets and disabled host tools. Archive coverage includes same-workspace and cross-project workers, nested subagents, keeping workers, rejecting unrelated agents, repeated requests and retry after a partial worker failure. Optional workspace cleanup is checked both on and off with both worker choices; it archives empty task Local workspaces while preserving shared workspaces, unrelated empty workspaces, live terminals, Local files and dirty managed worktrees. Thrown and payload-level cleanup failures are reported separately from successful task archival and can be retried through the RPC. Attachment checks cover browser-style upload, host-file import, durable file integrity, coordinator image input, shared worker-path instructions, automatic attachment-tool delivery to both project workers without prompt-carried metadata, ordinary-agent exclusion, idempotent retry and invalid/missing/oversized file rejection before agent creation. Additional audit cases verify invalid-label coordinators and their children can open, a project rename does not change an unchanged launch retry, and an over-budget host import creates no stored attachment directory. A provider startup failure is explicitly reported as definite through the public creation progress callback: its empty context workspace is archived and the unchanged form input then succeeds with a new identity. Replaying the old identity after a lost failure reply returns the reset instruction even though the daemon reuses its archived workspace record. SDK-boundary fault injection verifies that lost coordinator responses with completed progress, missing progress or an unknown outcome keep the context workspace and creation identity. Failed-launch cleanup also keeps workspaces containing archived agents. A packed copy without development node_modules is also compiled and loaded by the stock host.
- `npm run test:browser`: 4 tests passed. The stock package's real web UI and Chromium, with a real isolated daemon. Two regression cases hold the agent subscription request, create a task before it settles and verify exactly one initial task read after the snapshot or an injected observation failure. Agent update events are withheld so they cannot mask the initial-read gap. The two full flows cover desktop and compact browser layouts with 19 registered projects: bounded/searchable selection, selected-only filtering, empty-form Refresh without a features request, standard combobox selection without application dialogs, visible isolation, expandable agent options with retained settings, launch policy failure/retry, coordinator navigation and task listing. Archive tests exercise confirmation cancellation, a real daemon validation error injected through the test transport, visible retry and both worker choices. The workspace cleanup switch starts off, resets after cancellation, survives a failed archive attempt, removes empty Local workspaces and preserves kept workers' workspaces. A cleanup warning injected into the real archive response remains visible after the task card disappears and can be dismissed. File picking/removal, image upload, desktop drop, narrow-layout paste, host-file failure/retry, oversized-file errors and attachment metadata on launch are checked through the real UI and daemon. Screenshots are saved in `artifacts/`.
- `npm run typecheck`, `npm run lint` and `npm run format`: passed.
- v0.1.0 real-provider baseline, without task attachments: `PASEO_SMOKE_MODE=full-access npm run test:real`: 1 test passed in 51.28 seconds with installed Codex 0.169.0 / gpt-6.1-sol. The user explicitly approved Full access for these throwaway test agents. A real coordinator launched two children, each returned PROJECT_CHECK after reading its README, and the coordinator's final assistant answer contained COORDINATOR_RESULT for both projects. Both Git working trees remained clean. The earlier Auto run stopped at a tool permission request without granting it.

These are separate forms of evidence. Test adapters validate the transport/lifecycle integration, not a language model's adherence to the coordinator prompt. The real-provider smoke validates model-driven delegation. Neither substitutes for native-device testing. The new attachment path has not been exercised with a real model; worker file use remains model-driven, and the tests verify the supplied context and SDK delivery.

Native iOS/Android, other operating systems and additional real providers have not been exercised. The manifest now supports the 0.15 and 0.16 series based on the evidence above and excludes 0.17 and newer minor series. This range was superseded on 2026-11-19 by the minimum-only `>=0.15.0` requirement described at the top.

Workspace cleanup's running setup/service guards and hidden-agent pagination have not been exercised separately. Paseo 0.15.4 has no atomic empty-workspace archive operation; creation from another client between the final occupancy check and archival remains a concurrency gap.
