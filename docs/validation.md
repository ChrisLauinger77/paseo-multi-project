# Validation

## Retaining uncertain submissions and discarding retries — 2026-12-19

This revision replaces the delivery deadline and indefinite failure cache described in the earlier runs below. Elapsed time can prevent submission. It cannot establish that an outstanding request was lost.

- Advancing the clock by 16 seconds as the marker write returned produced zero creation calls. The test checked that the marker was cleared, the app archived the empty workspace, the directory disappeared and a delayed request was rejected. The same form then started successfully with fresh agent and workspace IDs.
- The daemon test delayed an SDK request carrying eight images totaling 20 MiB, disposed the caller and reloaded the plugin. A failed validation during the delay left the workspace intact. Releasing the request delivered the full payload to the local provider. A retry recovered the one coordinator in that workspace. A separate lost-request test checked that even an expired legacy marker survived reload and prevented cleanup.
- A simulated disconnect with no acknowledgement left the error readable at 29 minutes. At 30 minutes it had expired. A burst of 129 failures evicted the oldest entry. An outstanding error receipt did not prevent the server from checking delivery.
- A form test repeated a failed **Check again** after a draft edit. Only **Discard original launch** released the draft for a fresh ID. Chromium verified that discarding kept the edited prompt and that the original coordinator could finish starting.

Node 22.24.0 with isolated stock Paseo 0.22.0 passed 36 unit tests, 63 daemon compatibility tests (154.55 seconds) and nine Chromium tests (1.2 minutes). Typecheck, lint, formatting, the 39-file package dry run and packed-source loading passed. A separate local test sent 20 MiB of image data with a 2,176-byte coordinator RPC request. The reload test delayed the SDK call locally. This run used no live relay, native device or paid provider.

## Delivery margin and failure acknowledgement — 2026-12-19

This revision supersedes the earlier background error and exception delivery behavior. A test advanced the server-side clock to one millisecond before the delivery deadline as the metadata write returned. The SDK received zero creation calls. A retry with the same identity succeeded after the clock was restored. With a submission already in flight, a separate test expired the marker and verified that cancellation returned pending without touching the workspace.

A test stopped an attached waiter, edited the draft and then rejected the underlying creation. The stopped waiter sent no receipt. Repeated reads and a duplicate creation request returned the same failure until the current form displayed it. The test checked that only one preparation, validation and submission occurred, and that replaying the old receipt left a subsequent failure intact. Unit tests cover connection loss during **Check again** with and without draft changes. The next check used the original task ID and text in both cases. The edited draft received a new ID only after success.

The isolated Node 22.24.0 and Paseo 0.22.0 run passed 35 unit tests, 61 daemon compatibility tests (147.02 seconds) and eight Chromium tests (1.1 minutes). Typecheck, lint, formatting, the 39-file package dry run and packed-source loading passed. A separate local provider check delivered eight images totaling 20 MiB with a 2,176-byte coordinator request. No paid provider, native device or live relay was used.

## Delivery, retries and plugin shutdown — 2026-12-19

This revision removes the dependency on the workspace notification and limits the unload wait to 750 ms. A test created the workspace with the plugin disabled, enabled it for agent creation and held the legacy directory write until after startup. Another test blocked provider startup and verified that disposal returned within 1.8 seconds even without a local hook acknowledgement. This leaves room within the tested host’s two-second soft shutdown window.

The public Paseo 0.22.0 SDK exposes no direct registration-status lookup. Recheck these observed behaviors on each supported release.

| Observed behavior                                                                                                                                                                                                     | Compatibility coverage in `tests/compat.test.ts`                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The daemon chooses the working directory by workspace ID even when the SDK snapshot supplies another path.                                                                                                            | “the daemon binds a hidden workspace by ID even without the agent hook” disables the plugin and checks the actual agent directory. The forged-directory test with the hook enabled checks that the provider never starts.                                                                         |
| An agent metadata patch queues behind registration. A command listing also waits before reporting an absent agent.                                                                                                    | “metadata writes wait for registration and stalled provider calls return pending” starts both operations independently and verifies neither completes until the provider is released. It also injects a premature structured metadata miss with an expired delivery marker.                       |
| An absent agent rejects a metadata patch with `Agent not found: <id>`. The command listing returns the same text in `error`. Replaying an archived managed directory rejects with the prefix `Directory not found: `. | “stock SDK reports missing records through metadata, commands and directory replay” checks all three responses on the isolated daemon. Separate tests exercise structured codes and names, alternate agent wording, mismatched IDs and transport errors. Unknown errors do not authorize cleanup. |

A test dropped the SDK request before delivery and rejected its promise between polls. The next wait surfaced the transport error once. Failed validation kept the workspace during the delivery window. The test backdated only the workspace marker and verified that another failed preflight then removed the empty directory and blocked a delayed request. A separate retained launch succeeded immediately with the same keys after Paseo tools were re-enabled. Form tests exercised a failed **Check again** with and without draft changes.

The isolated Node 22.24.0 and Paseo 0.22.0 run passed 35 unit tests, 59 daemon compatibility tests (155.88 seconds) and eight Chromium tests (1.0 minute). Typecheck, lint, formatting, the 39-file package dry run and packed-source loading passed. A separate local provider check delivered eight images totaling 20 MiB with a 2,176-byte coordinator request. No paid provider, native device or live relay was used.

## Coordinator results across polls and reloads — 2026-12-19

This run supersedes the earlier registration-marker behavior below. A plugin reload during provider startup exercised both outcomes. Successful registration recovered the same coordinator. After rejection the retry reported “Provider unavailable”, released the identity and verified both workspace archival and directory removal. A separate test seeded the legacy marker before reloading the plugin to simulate an interrupted launch. A pending cancellation exposed the disabled-tools error and the next check completed cleanup. The test did not kill a live daemon.

An injected cancellation during the creation hook left no marker behind. A premature missing-agent response during real provider startup did not permit archival. These tests cover the observed ordering of metadata and command-list requests on the pinned daemon. The SDK offers no dedicated registration-status query.

A delayed SDK submission held disposal open while the isolated host disabled the plugin. With server-style workspace visibility, a forged retry was rejected even with the hook closed. Cancellation retained the genuine request’s directory until registration. A separate test lost delivery before any host acknowledgement, checked the cleanup warning, restored the provider configuration and recovered the original workspace and run ID. A failure event followed by confirmed absence still permitted cleanup.

The form test stopped waiting, changed the draft and delivered a provider rejection between polls. The detached waiter performed no cleanup. **Check again** retrieved the original error and cleaned up exactly once. Chromium edited the prompt during a startup held beyond 15 seconds and opened the single original coordinator.

An isolated Node 22.24.0 installation with stock Paseo 0.22.0 passed 33 unit tests, 53 daemon compatibility tests (133.64 seconds) and eight Chromium tests (1.1 minutes). Typecheck, lint, formatting, the 39-file package dry run and packed-source loading passed. A separate local test provider received eight images totaling 20 MiB with a 2,176-byte coordinator request. The run did not use a paid provider, native device or live relay.

## Shared coordinator startup and recovery — 2026-12-19

This revision replaces the 15-second operation eviction described below. An isolated stock Paseo 0.22.0 provider stayed blocked while twenty retries joined one creation. The test counted one attachment resolution and one provider session. Separate tests verified that retries skipped preflight while the provider was unavailable and that unloading during attachment validation prevented the later call to `agents.create`.

A direct SDK write waited behind registration on the stock daemon. Fault injection then returned a premature `AGENT_NOT_FOUND` from another plugin instance while registration was still in progress. The workspace remained active. After a plugin reload that lost the provider failure, the app kept the directory and the original identity. Replaying the same keys once the provider recovered produced a single coordinator in the original workspace.

Archive recovery used a reloaded plugin and a newly constructed request object. Tests checked the stock missing-directory response, a structured directory code with different wording, a transport error and two workspaces carrying the same run ID. The duplicate case preserved both workspaces and reported a warning.

The Chromium test held the provider for more than 15 seconds. It stopped waiting, rejoined the same launch, verified the pending form showed no error and observed automatic navigation to the only coordinator after releasing startup.

The isolated Node 22.24.0 installation passed 32 unit tests, 49 daemon compatibility tests (130.68 seconds) and eight Chromium tests (1.1 minutes). Typecheck, lint, formatting and the 39-file package dry run passed. The separate image check delivered eight images totaling 20 MiB with a 2,176-byte coordinator request. No paid provider, native device or live relay was used.

## Bounded startup and recovery after archival — 2026-12-19

On stock Paseo 0.22.0, the isolated provider stayed blocked until the test released it. The test used a one-second wait in place of the production 15 seconds. Creation and cancellation returned pending, a second cancellation entered the same instance and disposal released that wait. An independent agent metadata write stayed unresolved while the directory existed and no coordinator was visible. Releasing the provider completed the write and recovered the original agent.

The metadata error tests injected an agent-specific error name, code and alternate plain wording. A different agent ID, timeout and connection failure all left cleanup unconfirmed. The delayed-registration test verifies that the workspace cancellation flag is removed. Another test disabled the plugin on the isolated daemon, created a coordinator with its placement metadata intact, re-enabled the plugin and reconciled cancellation. Both metadata fields were cleared. Reopening the stored coordinator without a provider session restored its discovery tool.

Two archival tests covered a lost coordinator request and a lost workspace reply. The first archived a known directory and checked the form’s transition to a fresh identity and a single agent. The second reproduced a missing directory on replay before the workspace ID reached the app. A pending registration check prevented the reset until a subsequent check confirmed absence.

The Node 22.24.0 run passed 31 unit tests, 46 daemon compatibility tests (115.85 seconds) and seven Chromium tests (48.0 seconds). Typecheck, lint, formatting and the 39-file package dry run passed. The separate 20 MiB image test delivered eight images with a 2,176-byte coordinator request. No paid provider, native device or live relay was used.

## Coordinator registration and retry after plugin reload — 2026-12-19

The current launch flow supersedes the earlier submission markers and five-minute grace period described below. Tests on stock Paseo 0.22.0 paused the test provider inside session creation, before the coordinator was visible. While startup was paused, retries with the app clock shifted an hour forward and backward preserved the workspace and the same launch ID. The test simulated clock changes without waiting five minutes.

Two tests reloaded the plugin on the running isolated daemon during that pause and failed retry validation. In both cases the new plugin wrote the cancellation flag while the directory was still present. The retry stayed pending until the provider was released. Successful registration recovered the original coordinator. Rejected startup allowed the retry to remove the empty directory. This exercises the ordering of agent creation and an empty agent metadata patch on the stock daemon. The tests did not restart the entire daemon.

Fault injection covered a failed cancellation write after a definite provider failure, a lost cancellation reply, an ambiguous rejection with no agent and cancellation between final validation and the creation hook. The provider error survived failed writes, and retry after reload cleaned up. A separate test closed the coordinator, changed its workspace cancellation flag and exercised Paseo’s `createAgentFromRecord` path. The one-time placement metadata was absent and the reopened agent retained its discovery tool.

On Node 22.24.0, 31 unit tests, 41 compatibility tests (110.48 seconds) and seven Chromium tests (46.9 seconds) passed. A focused rerun also verified reopening with a stale directory path in legacy metadata. The separate 20 MiB image test delivered all eight images with a 2,176-byte coordinator request. Typecheck, lint, formatting and the 39-file package dry run passed. No paid provider, native device or live relay was used.

## Cancellation recovery and coordinator placement — 2026-12-19

The stock 0.22.0 daemon resolves the working directory by workspace ID before calling `agent.create.before`. The placement test sent a selected repository’s path with a genuine No project ID and matching metadata. The hook rejected the mismatch before the test provider opened a coordinator session. A second test replayed the request after a confirmed startup failure and directory removal. The RPC returned a cancelled result and made no further provider attempt.

Fault injection at the SDK boundary covered both a terminal unknown outcome and a rejected call with no final event, each without a registered agent. The latter preserved the workspace during the grace period. The test advanced the deadline through the public workspace API and verified cleanup on another failed preflight. It did not wait five minutes or change the daemon clock. Dropping the acknowledgement of a successful cancellation also exercised the form’s transition from retry to a fresh launch with exactly one agent.

The isolated Node 22.24.0 installation passed 31 unit tests, 36 compatibility tests (94.06 seconds), and seven Chromium tests (44.4 seconds). The 20 MiB image check passed with a 2,176-byte coordinator request after host import. Typecheck, lint, formatting and the 39-file package dry run passed. No paid provider, native device or live relay was used.

## Coordination between retry and cleanup — 2026-12-19

On stock Paseo 0.22.0, a test held coordinator creation before agent registration while preflight and final validation failed on separate retries. The original workspace survived and the retries recovered the same agent. Other tests dropped a request before submission, failed retry validation and verified that cleanup removed the empty directory or preserved a file. Delayed requests could not start a coordinator after cancellation. A separate test submitted the coordinator between the workspace refresh and cancellation and verified that the client withdrew cancellation.

The daemon rejected a forged Local workspace with matching run metadata and a No project workspace with different host metadata. A synthetic descriptor with an unfamiliar status, a default script and additional display data passed through to creation. This checks compatibility with added fields on the pinned host. It does not certify a later Paseo release.

With Node 22.24.0, typecheck, lint, formatting and the 39-file package dry run passed. The isolated installation passed 31 unit tests, 31 compatibility tests in the full run (79.31 seconds) and the additional cancellation race in a focused run. All seven Chromium tests passed (44.4 seconds). The 20 MiB image check still delivered all eight inputs. With the full workspace descriptor, the serialized coordinator RPC request measured 2,176 bytes and its result 87 bytes. Tests used local adapters and temporary data. No paid provider, native device or live relay was used.

## No project retry, attachment and cleanup checks — 2026-12-19

The review revision uses the app SDK for workspace creation and the server SDK for coordinator creation. On stock Paseo 0.22.0, the server connection receives a null agent from a directory lookup for a No project parent. Unit tests cover both a null result and a rejected lookup, with a redacted warning if the timeline lookup also fails.

The isolated daemon tests simulate a lost response after registration and then disable required tools. Validation fails for a new launch while an unchanged retry recovers the original coordinator. The browser tests also simulate an offline provider catalog. Changing an attachment between workspace creation and coordinator submission causes the server to reject the launch. The store has no automatic retention sweep, so the test modifies the file directly in the temporary store. Verification does not lock files against subsequent external edits.

Cleanup tests cover confirmed startup failure, optional archival of the task’s own empty No project workspace, and preservation of files, active workspaces, unrelated No project directories and managed worktrees. Cleanup after successful task archival remains off by default.

In a separate payload check, the test provider received eight padded PNG inputs totaling 20 MiB. After host import, the serialized `tasks.validate` request and response measured 1,432 and 2 bytes. The `tasks.coordinator` request and response measured 1,938 and 87 bytes. These measurements cover the plugin RPC arguments and results for that task, excluding transport framing, initial import and provider traffic.

The separate Linux installation with Node 22.24.0 and Paseo 0.22.0 passed typecheck, lint, formatting, 31 unit tests and 26 compatibility tests (76.88 seconds combined), and all seven Chromium tests (48.5 seconds). The package dry run listed 39 files including `client/agents.ts`. The packed source loaded without development dependencies. Tests used deterministic providers. No paid provider, native device or live relay was used.

## Initial No project implementation on Paseo 0.22.0 (4ec9064) — 2026-12-19

This development revision requires Paseo 0.22.0 or newer for [No project workspaces](https://github.com/getpaseo/paseo/releases/tag/v0.22.0). Earlier entries below cover older plugin revisions. All four Paseo development packages are pinned to 0.22.0. A separate clean installation on Linux x86_64 used CI-pinned Node 22.24.0 and npm 10.9.9.

The first integration run exposed a difference between the two stock SDK connections. The server plugin's workspace creation response reported `Projectless workspaces require a newer client`. The app connection supports these workspaces. The initial implementation used the app SDK for creation, listing and archive operations and kept launch validation in a server RPC. The test driver advertises the same workspace capabilities as the app. No host files or packages were patched.

Typecheck, lint, formatting and the package dry run passed. The package contained 38 files, including both runtime entries, all local modules, the manifest, overview and declared assets. All seven Chromium tests passed against the bundled 0.22.0 app in 44.0 seconds. Desktop and compact flows covered task launch, navigation, a lost coordinator reply, provider defaults, task discovery, archive retry and optional Local cleanup. Project-specific options remained available in settings and were flagged when unavailable to a No project task.

All 30 unit tests and 24 stock compatibility tests passed in 62.40 seconds combined. Both tool transports verified a null coordinator project, a separate working directory and worker project IDs. MCP used Local workers and native delivery used Worktree workers. The suite also exercised retry identity, task-scoped attachment delivery, existing project-based coordinators, preservation of managed directories, optional Local cleanup and loading the packed source without development dependencies. The refreshed listing screenshot shows a coordinator under No project and its two workers in Recent tasks.

A focused rerun with the final screenshot passed the packed-source test. Both full launch and archive flows also passed with Chromium set to dark mode using a temporary Playwright configuration.

The tests used isolated loopback daemons, temporary directories and deterministic provider adapters. No normal daemon, paid provider or native mobile device was used.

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
