# Verification harness (`tools/verify/`)

Zero-dependency verification scripts for the integrated `rosebuttonapk` repository
(Android APK baseline + host DualSense bridge + round-2 surfaces). Scripts are read-only with
respect to repository sources: round-4 default outputs go under `/fast/scratch/rbx-r4/evidence/`
and scratch files under `/fast/scratch/rbx-r4/tmp/` (each script's `--evidence` / env overrides
remain; surviving round-3 evidence is under `/fast/scratch/rbx-r3/evidence/`).
Round-4 release identity is 0.3.1 (`versionCode 6`, `dist/rosebuttonapk-0.3.1-release.apk`,
**668,386 bytes**, sha256 `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`,
budget ≤ 700,000 B, 63 ZIP entries, 0 `lib/`, delta +145,117 B / +27.733% vs 0.2.2 523,269 B;
built reproducibly from merged `main`); 0.3.0 (`versionCode 5`, 652,390 B) is the previous
release. Final host gate on merged `main`: **30 PASS / 0 FAIL / 0 SKIP**
(`/fast/scratch/rbx-r4/integration/host-verify-final.json`).

Run from the repository root after integration:

```sh
node tools/verify/verify-host.mjs        # host gates (30 checks): bridge/self-improve tests+selftest, profile, sync-assets, gradle/APK, fixtures/spatial CLI, image/assets/xxt-browser/direction-media, release APK
node tools/verify/verify-assets.mjs      # offline WebView assets + static server check (17 checks, missing assets FAIL)
node tools/verify/verify-direction-media.mjs  # direction catalog / mock AMR matrix / media parity (+ round-4 edit/signed-upload)
tools/verify/verify-emulator.sh          # isolated andypip vanilla ROM end-to-end verification
node tools/verify/verify-image.mjs       # offline image/fixture/colour/mock-AMR gate (also run by verify-host)
node tools/verify/verify-live-dualsense.mjs --bridge-port 5190   # optional read-only live DualSense relay (hardware-gated)
```

All scripts exit `0` on PASS (SKIP allowed) and non-zero on any FAIL. Optional slices
that are not present yet are reported as `SKIP` rather than `FAIL`; the scripts stay
safe on the base checkout (base 3-tab debug APK) and enable stricter checks as round-2
files/endpoints appear.

Prerequisites on this host:

- Node 24 via fnm (`~/.local/share/fnm/aliases/default/bin/node`); all `.mjs` scripts
  use only Node built-ins.
- Android SDK at `/home/vgpnk/Android/Sdk` with `build-tools/*/{aapt2,apksigner,zipalign}`
  (prefers 36.0.0).
- `andypip-rom` at `/home/vgpnk/Projects/andypip/rom/bin/andypip-rom` with the built
  vanilla ROM image (for the emulator script), plus `curl`, `ss`, `timeout`.
- The emulator script resolves a working Node >= 18 itself, preferring the fnm alias.

## `verify-host.mjs`

```sh
node tools/verify/verify-host.mjs [--root <repo-root>] [--evidence <json-path>]
[REQUIRE_RELEASE=1] [RBAPK_RELEASE_APK=<path>]
```

Default root is resolved from the script location (`tools/verify/../..`), default
evidence is `/fast/scratch/rbx-r4/evidence/host-verify.json`. Gradle/self-improve
scratch defaults under `/fast/scratch/rbx-r4/tmp/` and honors `RBAPK_TMP` when set.

Checks (in order):

| id | what it runs | missing slice |
|---|---|---|
| `dualsenseBridgeTests` | `node --test --test-reporter=tap tools/dualsense-bridge/test/*.test.mjs`; requires TAP summary with tests > 0, pass > 0, fail = 0, cancelled = 0 | `SKIP` if `tools/dualsense-bridge` absent; `FAIL` if present without tests |
| `selfImproveTests` | `node --test --test-reporter=tap tools/selfimprove/test/*.test.mjs`; same TAP requirements | `SKIP` if `tools/selfimprove` is absent; `FAIL` if the slice exists without `test/*.test.mjs` |
| `selfImproveSelftest` | `node tools/selfimprove/run.mjs --selftest --require-isolation --out <scratch>/selfimprove-out` (cwd scratch, timeout 180 s); `--require-isolation` makes run.mjs exit 3 if bwrap is unavailable/fails its probe; requires exit 0, parseable JSON summary with `ok:true`, `schema` starting `rosebutton.selfimprove.`, >= 10 all-pass checks including adversarial ids matching golden/tamper/throw/timeout/nonfinite/metric/adversarial; records `isolation_enforced: true` (and checks any reported `isolation` field equals `bwrap`) | `SKIP` if `tools/selfimprove/run.mjs` absent |
| `profileCheck` | `node tools/profile-check.mjs profiles/android.toml --json` (must exit 0 and emit JSON with `ok !== false`) | `SKIP` if checker absent |
| `syncAssetsCheck` | `node tools/sync-assets.mjs --check` (requires python3 + fontTools for the deterministic font subset, and rosebutton's node_modules with vite/typescript/rolldown for the fresh build + JS minify) | `SKIP` if script absent |
| `gradleBuild` | `ANDROID_HOME=/home/vgpnk/Android/Sdk TMPDIR=/fast/scratch/rbx-r4/tmp/verify/gradle ./gradlew :app:testDebugUnitTest :app:assembleDebug --console=plain` (timeout 900 s) | `FAIL` if `gradlew` missing |
| `androidUnitTests` | parses `app/build/test-results/testDebugUnitTest/TEST-*.xml`; requires executed tests (`tests - skipped`) > 0 and 0 failures/errors; if round-2 production files exist, also requires `SpatialTest` (`Spatial.kt`), `OpenDesign*Test` (`OpenDesignModels.kt`) and `Settings*Test` (`Settings.kt`) suites | `FAIL` if gradle failed, no results, or required suites missing |
| `apkExists` | `app/build/outputs/apk/debug/app-debug.apk` exists and non-empty | `FAIL` |
| `apkBadging` | `aapt2 dump badging` requires package `dev.rosebutton.apk`, `minSdkVersion:'29'`, `targetSdkVersion:'36'` | `FAIL` |
| `apkLaunchableActivity` | badging launchable-activity is `dev.rosebutton.apk.MainActivity` | `FAIL` |
| `fixturesFormat` | `fixtures/` has >= 40 `.hex` files: 50-line 64-byte USB `0x01` report fixtures + one 41-byte feature `0x05` `calibration.hex` | `FAIL` |
| `fixtureParityCli` | host bridge CLI `parse-input @fixtures/<name> --calibration @fixtures/calibration.hex --json` (requires `ok:true`, `count:50`, input + full physics) for `rest`, `touch-two`, `cross-pressed`, `left-stick-up`, `r2-half`, `nose-up-60`, `pitch-roll-30-45`; plus single-hex `parse-input <rest line1> --calibration @fixtures/calibration.hex --json` (`ok:true`, `count:1`) | `SKIP` if bridge CLI absent |
| `spatialFixturesParity` | when `fixtures/spatial/expected.json` exists: runs bridge CLI `spatial --input @fixtures/<name>.hex --calibration @fixtures/calibration.hex --json` for all 39 report fixtures and compares `text` exactly + snapshot fields with tolerance 1e-9 (extra top-level `extensions` allowed; unexpected fields rejected); also asserts 39 fixtures/golden entries match 1:1 | `SKIP` if `fixtures/spatial/expected.json` absent on base; `FAIL` if `tools/dualsense-bridge/src/spatial.mjs` exists without golden, or golden exists but CLI missing |
| `commandGrammarCli` | bridge CLI `command "rumble 200 120 100" --json` (48 B USB / 78 B BT frames, flags, interpretation, args/duration) and `command "rumble 999 0 100" --json` (exit 1, JSON `{ok:false, code:"E_RANGE", message}`) | `SKIP` if bridge CLI absent |
| `imageVerify` | `node tools/verify/verify-image.mjs --root <root> --evidence <evidence-dir>/image-verify.json` (offline mode, zero paid calls, 13 checks incl. `imageEditsDryRun`); requires exit 0 and evidence `ok:true` with `counts.fail === 0`, `counts.skip === 0`, `counts.pass >= 13`, and `checks` contains `imageEditsDryRun` PASS | `SKIP` if `tools/verify/verify-image.mjs` absent; `FAIL` otherwise |
| `releaseApkExists` | `dist/rosebuttonapk-0.3.1-release.apk` (or `RBAPK_RELEASE_APK`) exists and non-empty; records bytes + SHA-256 | `SKIP` when absent unless `REQUIRE_RELEASE=1` or an explicit `RBAPK_RELEASE_APK` was given (then `FAIL`) |
| `releaseApkSignature` | `apksigner verify --verbose --print-certs --min-sdk-version 29 <apk>`; exit 0, v2 or v3 scheme verified true, signer DN present and not `Android Debug`, records public DN + cert SHA-256 | `SKIP` when no release APK; `FAIL` if release present but tool/signature fails |
| `releaseApkZipalign` | `zipalign -c -P 16 -v 4 <apk>` exit 0 | `SKIP` when no release APK |
| `releaseApkBadging` | `aapt2 dump badging` on release APK: package `dev.rosebutton.apk`, minSdk 29, targetSdk 36, launchable `MainActivity`, no `application-debuggable`, versionCode 6 / versionName 0.3.1, permissions `INTERNET` + `TRANSMIT_IR` (previous 0.3.0: versionCode 5 / 0.3.0) | `SKIP` when no release APK |
| `assetsVerify` | `node tools/verify/verify-assets.mjs --root <root> --evidence <evidence-dir>/assets-verify.json`; requires exit 0 and evidence `ok:true`, `counts.fail === 0`, `counts.pass > 0` (**17/17** checks; missing assets are **FAIL**, not SKIP/exit 0; required pages include `direction`) | `SKIP` if script absent |
| `xxtBrowserVerify` | `node tools/verify/verify-xxt-browser.mjs --root <root> --evidence <evidence-dir>/xxt-browser-verify.json`; requires exit 0 and evidence `ok:true`, `counts.fail === 0`, `counts.pass > 0` (**21/21** checks); `SKIP` only when Chromium is absent (exit 2 preflight) | `SKIP` if script absent |
| `directionCatalog` / `mediaMockMatrix` / `imageEditsDryRun` / `signedUploadLoopback` / `mediaParity` | direction/media gate via `verify-direction-media.mjs` (5 checks: catalog, mock AMR matrix 28/28 dry-runs, explicit `/images/edits` dry-run, signed-PUT upload loopback, host/portable media parity) | `SKIP` if script absent |

Evidence JSON (`rosebutton.verify.host.v2`, additive over v1) contains `ok`, `counts`,
every check's `status`/`detail` (with command, exit code, duration and clipped output on
failure), `artifacts` (`image_verify`, `assets_verify`, `xxt_browser_verify`,
`direction_media_verify`, `release_apk`) and a human `summary` array.
The human summary is also printed to stdout (`verify-host.mjs` runs **30 checks** in the
full offline configuration: the 26 original ids plus `assetsVerify`, `xxtBrowserVerify`,
`imageEditsDryRun`, and `signedUploadLoopback`). Release checks never print keystore
passwords; only the public certificate DN/digest are recorded.

## `verify-image.mjs`

```sh
node tools/verify/verify-image.mjs [--root <dir>] [--evidence <path>] [--fixtures <dir>]
                                   [--live-free] [--paid] [--confirm-spend] [--out-dir <dir>]
```

Default mode is **offline**: zero network (except a loopback `127.0.0.1:0` mock AMR
server), zero paid calls, zero file writes outside the evidence JSON. Default evidence
is `/fast/scratch/rbx-r4/evidence/image-verify.json`, fixtures are
`fixtures/image/` (`golden.json`, `catalog-flare.json`, `apple.png`, `small-rgba.png`,
`small-palette-trns.png`, `small-rgb16.png`, `interlaced.png`; provenance in
`fixtures/image/README.md`).

Offline checks:

- `fixturesPresent`: fixture sha256/bytes match `fixtures/image/golden.json`;
- `pngDecodeGolden` / `sampleDecodeGolden`: an independent in-script strict PNG decoder
  (signature, chunk CRC, IHDR/PLTE/tRNS/IDAT ordering, inflate, filters 0-4, bit depths
  1-16, 16-bit high byte, unknown ancillary chunks CRC-checked, rejects interlaced)
  decodes all fixtures and `app/src/main/assets/rosebuttonxxt/sample.png` and matches
  every golden RGBA point exactly (0 tolerance);
- `pngNegativeCases`: rejects synthetic bad CRC, truncated IDAT, trailing bytes,
  missing PLTE, bad filter, zero width, interlaced and oversized PNGs;
- `colorParity`: imports the bundled
  `app/src/main/assets/rosebuttonxxt/src/color/index.js`; checks 43 registry ids exact
  order, `fromRgba8`/`formatAll` selected rows exact text for golden pixels (including
  alpha `0.502`, alpha 0 palette entry), and `parseColor` cases (hex/named/oklch/empty/
  invalid);
- `xxtPngStraightAlpha`: imports the bundled
  `app/src/main/assets/rosebuttonxxt/xxt-png.mjs` decoder and checks exact straight-alpha
  RGBA on golden PNG fixtures (including `[68,85,102,128]` and `[0,0,255,0]`) plus
  `sample.png`; interlaced PNGs return `null` for the canvas fallback, and negative cases
  reject bad CRC, truncation, oversize (`PNG_TOO_LARGE`, including interlaced), invalid
  interlace and `tRNS` before `PLTE`;
- `syntheticGeneratedContract`: decodes an in-memory 1024×1024 synthetic red PNG,
  checks center exact and the semantic tolerance helper (generated red center delta
  6 <= 32 passes; `#00ff00` delta 255 fails);
- `mockAmr`: loads `fixtures/image/catalog-flare.json` (pinned bytes/sha256; single
  `gpt-image-2.6-flare` entry with 15 aspect/resolution pairs, quality/output_format
  enums, pricing low `$0.008704`), validates the dry-run request/body contract and
  illegal pair / size-vs-output / unpublished option rejection with a local validator,
  serves the catalog via a loopback mock server and asserts GET only, POST count 0,
  sentinel token never echoed. This is a fixture/contract check of the mock wire; the
  production Kotlin `OpenDesign*`/`Settings*` wire and transport code is exercised by
  the required `OpenDesign*Test`/`Settings*Test` JUnit suites in `androidUnitTests`;
- `jpegWebpHeaderContracts`: header/dimension parsing for generated JPEG/WebP assets
  matches the Kotlin transport contract (including truncated/malformed negatives);
- `generatedAssetSidecarContract`: sidecar provenance schema/fields round-trip and
  reject missing or mismatched sha256/bytes/dimensions;
- `studioInspectorParity`: studio inspector pure contracts are exact against the
  bundled color core (palette top-K, alpha stats, region means including empty cells,
  sample RGBA, analyze RGBA, 43-notation rows, sniff/MIME, header dimensions);
- `secretScan`: evidence must not contain the sentinel token, `Bearer ...`, or
  `sk-...` keys.

The offline gate currently runs **13 checks** (including `imageEditsDryRun`: explicit
`/images/edits` fixture + bundled upscale/reference dry-runs; `verify-host` requires
pass >= 13, fail === 0, skip === 0, and `imageEditsDryRun` PASS); `--live-free` adds
one more check (SKIP when credentials are unset; 14 checks total).

Optional modes (never part of the default gate):

- `--live-free`: SKIP unless both `RBAPK_IMAGE_API_BASE` and `RBAPK_IMAGE_API_KEY` are
  set; when set, performs only a GET catalog request (no POST, no files), never prints
  the key.
- `--paid --confirm-spend`: guarded opt-in, only active when `RBAPK_PAID_IMAGE=1` and
  credentials are configured. Without `--confirm-spend` the command exits 2; with
  confirm but without the env flag/credentials it records SKIP and exits 0. When fully
  enabled it submits exactly one `gpt-image-2.6-flare` low/1:1/1K red prompt POST (no
  retry), polls the task, downloads the asset without Authorization, verifies it with
  the independent PNG decoder, checks center within ±32 per channel of `#ff0000`,
  archives image + sidecar (no signed URL query strings/secrets) under a fresh
  `--out-dir`, and records `submit_count`, `post_count` and pricing in evidence.

## `verify-live-dualsense.mjs` (optional)

```sh
node tools/verify/verify-live-dualsense.mjs [--root <dir>] [--bridge-port 5190]
     [--hidraw <path>] [--capture-ms 1000] [--calibration <file>] [--evidence <path>]
     [--replay-hex <file>]
```

Read-only live DualSense relay into an already-run isolated APK emulator bridge
(usually invoked by `verify-emulator.sh` only when `RBAPK_LIVE_DUAL=1`):

- opens hidraw with `O_RDONLY | O_NONBLOCK` and only reads 64-byte USB `0x01` reports;
  **never writes hidraw, never calls `/command`, never reads feature reports**;
- discovers a Sony/DualSense device via `/sys/class/hidraw/hidraw*/device/uevent`
  (`054c:0ce6` / DualSense), or uses `--hidraw`/`RBAPK_HIDRAW`; SKIPs cleanly (exit 0)
  when no device is present, FAILs if a device exists but is unreadable;
- posts `fixtures/calibration.hex` (or `--calibration`) to `/calibration`, forwards
  captured lines to `/frame`, then GETs `/state` and `/spatial`; validates `/spatial`
  shape/text format, computes an independent reference spatial snapshot from
  `/state.input` (normalized sticks, deadzone 0.2, 8-way sectors, dpad/nav priority,
  touch norm/cell/zone) and compares within 1e-9 (pose vs `/state.physics` within 2°),
  checks physics count >= 2 and rate 200-300 Hz; evidence never records serial/MAC.

## `verify-emulator.sh`

```sh
tools/verify/verify-emulator.sh [--apk <path>] [--port <n>] [--adb-port <n>]
     [--bridge-port <n>] [--relay-port <n>] [--state-dir <dir>] [--instance <name>]
     [--evidence-dir <dir>] [--label <name>] [--no-live] [--debug] [--help]
```

Environment overrides: `ANDYPIP_STATE`, `ANDYPIP_INSTANCE`, `ANDYPIP_PORT`,
`ANDYPIP_ADB_PORT`, `APK_PATH`, `EVIDENCE_DIR`, `VERIFY_BRIDGE_PORT`,
`VERIFY_RELAY_PORT`, `ANDYPIP_DATA_IMAGE=<path>` (pass `-data <path>` to `andypip-rom run`
for a pre-created sparse userdata image on disk-constrained hosts; allocation stays tiny
and the emulator no longer needs the 6+ GB data-partition headroom),
`REQUIRE_RELEASE=1`, `RBAPK_LIVE_DUAL=1`.

Isolation defaults: emulator `5730/5731`, private adb server `15730`, host forward
`5190` -> guest `5190`, reserved relay port `5189` (validated for distinctness and
forbidden-set membership, not bound by this script), state
`/fast/scratch/rbx-r4/tmp/verify-andypip-state`, instance
`rosebuttonapk-verify`. Forbidden ports (live demo `5590/5037`, parent instance
`5582/5583/15042`, AVD `5554/5555`, plus `5037`) are rejected before boot; emulator
port must be even; all host ports must be distinct and free (fail-closed `ss`
preflight). The script never touches the shared adb server on `5037` or stops any
instance other than its own.

Default APK selection: `--apk`/`APK_PATH` if given, else
`app/build/outputs/apk/release/app-release.apk` when present, else
`app/build/outputs/apk/debug/app-debug.apk` (`--debug` forces the debug path).
`--label <name>` suffixes evidence filenames; when `--label` is omitted a release APK
defaults to the `-release` suffix so it never overwrites an unsuffixed debug/round-1
evidence set. Before installing, any prior `dev.rosebutton.apk` in the isolated
instance is uninstalled (signature-change safety) and the install is verified via
`dumpsys package`; uninstall failures are reported as `FAIL`.

The script clears stale evidence outputs at startup (own files only), writes a failure
placeholder until the run completes, then:

1. boots headless with `andypip-rom run` (420 s timeout), confirms
   `sys.boot_completed=1`, wakes the screen (`input keyevent KEYCODE_WAKEUP`,
   `wm dismiss-keyguard`), verifies `dumpsys power` reports Awake, and clears logcat
   (`logcat -b all -c`, recorded as `logcatClear`);
2. installs the APK (`andypip-rom install`), starts
   `am start -W -n dev.rosebutton.apk/.MainActivity`, waits up to 30 s for the
   activity to appear resumed in `dumpsys activity activities`, and checks installed
   package metadata via `dumpsys package` (`apkMetadata`: version name/code,
   debuggable flag; release 0.3.1/non-debuggable required when the APK path is a release
   build or `REQUIRE_RELEASE=1`);
3. forwards `tcp:5190` via the private adb (`andypip-rom adb forward tcp:5190 tcp:5190`)
   and waits for `GET /health` on `127.0.0.1:5190`;
4. probes `GET /health` (accepts the APK shape `{ok, bridge:"rosebutton", version,
   port, profile, hardware:{usb,loopback}}` as well as the host-bridge shape),
   `/components` (all six components; contract keeps exactly the existing 6 ids),
   `/state` (schema, touchpad, profile, components), `/profile` (profile `android`,
   buttons 21, 21 mappings, cross mapped with non-empty `action_raw`);
5. POSTs line 1 of `fixtures/rest.hex` to `/frame`, then the remaining 49 reports so
   the physics window is populated, and POSTs `rumble 200 120 100` to `/command`;
6. immediately GETs `/state` and validates schema, input, physics (count >= 2,
   ~250 Hz, still, flat-face-up tilt, `|accel_g|`, derived axes), force (motors
   200/120, valid flags, triggers, lightbar, player LEDs, audio, history, frame
   parity with the command response), touchpad, components and profile — before
   any later probes can mutate output state;
7. POSTs `fixtures/calibration.hex` to `/calibration`, then `POST /press` for
   `cross` press (`duration_ms:0`, arms the `_long` timer; `action` may be null)
   followed by release (`duration_ms:50`), requiring a non-null resolved action
   (`action.raw/type/kind`, `android_command` for `android:key` mappings);
8. **Round-2 surface detection is base-safe**: after `/health`, the script probes the
   five round-2 GET routes (`/spatial`, `/settings`, `/services`,
   `/openDesign/catalog`, `/self-improve`). If all return 404/501 the APK is
   classified as base 3-tab and all round-2 checks are reported `SKIP`; any non-404
   among them marks `round2` (mixed/partial surfaces are classified round-2 and the
   missing/invalid routes then `FAIL` instead of being skipped), where the following
   must be present and valid:
   - `httpSpatial`: `GET /spatial` -> `{ok:true,text,spatial}` with 200 ms window,
     `flat face up` pose after the rest window, stick/nav/dpad/touch fields, and text
     line `space <Hz>, <N> reports | pose pitch ... roll ... deg | tilt ... | nav ...`
     matching the snapshot pose; `stateSpatialMatch` GETs `/state` and requires its
     `spatial` field to match `/spatial.spatial` within 1e-9 (`extensions` optional);
   - `httpSettings`: `GET /settings` -> `rosebutton.settings.v1` sanitized fields
     (`openDesign.model = gpt-image-2.6-flare`, `hostRelay`, `localModel`,
     `probeTimeoutMs` in 500..5000, booleans `hasApiKey`/`hasToken`, no raw secret
     fields/values);
   - `httpServices`: `GET /services` (25 s timeout) -> `{ok:true,checked_at,services}`
     with per-service `{configured,ok,...}` and no secrets/Bearer tokens;
   - `httpOpenDesignCatalog`: `GET /openDesign/catalog` -> bundled catalog with
     `defaultModel = gpt-image-2.6-flare` and the flare model present;
   - `httpSelfImprove`: `GET /self-improve` -> `{ok:true,...}` (404 is a `FAIL` in
     round-2 mode);
   - `imageRouteGuard` / `imageRouteTraversal`: loopback
     `GET /opendesign/generated/test-id` and a traversal path must return 403/404
     and never PNG bytes or `/etc/passwd`;
9. captures `adb exec-out screencap -p` to `emulator-bridge.png` and validates it with
   a built-in Node PNG decoder (signature, IHDR/IEND, inflate, filters, dimensions,
   mean brightness > 0.001 so a screen-off all-black frame fails);
10. captures `uiautomator dump` to `emulator-ui.xml` (up to 5 attempts) and validates
    the hierarchy, package `dev.rosebutton.apk`, and tab labels: 3 tabs
    (`rosebutton`, `rosebuttonxxt` or short `xxt`, `bridge`) on base; 4 tabs adding
    `studio` on round-2 (labels may shorten `xxt`, not drop a tab). Surface
    classification is reconciled with the UI: a 4-tab/studio UI with all round-2
    probes 404 fails as inconsistent, and a 3-tab UI with any non-404 probe fails the
    round-2 studio requirement;
11. on round-2: taps each tab from its UI bounds (`uiTab_rosebutton`, `uiTab_xxt`,
    `uiTab_bridge`, `uiTab_studio`), captures `emulator-tab-<tab>.png`, validates each
    screenshot, then checks `studioPage` (studio UI dump `emulator-ui-studio.xml` and
    `emulator-studio.png` must differ from the bridge/rosebutton screenshots, proving
    the studio page actually switched and rendered) and `studioScroll` (swipes inside
    the studio WebView and requires `emulator-studio-scroll.png` to differ from the
    pre-scroll studio screenshot, proving the scrollable studio page responds);
12. checks the app process, reads `logcat -b crash -d` and app logcat (`--pid=<pid>`,
    falling back to full `logcat -d`), fails if either buffer is unreadable, and fails
    on `FATAL EXCEPTION`, `ANR`, or crash-buffer entries for `dev.rosebutton.apk`;
    on round-2 also runs `noSecretLeak` scanning HTTP response JSON, logcat, UI XMLs
    for `sk-...` keys, `Bearer ...` tokens, secret-valued JSON fields, and signed URL
    query parameters;
13. round-4 harness checks (`verify-emulator-round4.sh`, sourced near the end of the run):
    `harnessSelfTest` (offline mutation self-test of the harness validators),
    `preflightRomOut` (rom-out selection with `ANDYPIP_OUT` fallback), `webviewCdp`
    (WebView devtools attach), `rosebuttonBridgeConnect` (rosebutton tab More panel →
    Connect local bridge → `ok Bridge connected.`), `directionImageEditDryRun` (staged
    reference via `openDesignStageReference` + edits dry-run `POST
    /api/v1/media/images/edits`), `directionSelfImproveHistory` (direction RSI run +
    native `si-history`/`si-storage` rows), `directionDualsenseReplay` (DualSense replay
    in direction spatial), `studioShareTap` (Share action after mock generation),
    `studioCatalogRefreshDefaultModel` (refresh + default model), plus `spatialReplay`
    (fixture replay into the APK bridge; 50..1000 Hz sanity band, enabled unless
    `--no-live`/`RBAPK_LIVE_DUAL=0`);
14. optional `liveDualsense` (SKIP by default; enabled only with `RBAPK_LIVE_DUAL=1`
    and not `--no-live`): runs `verify-live-dualsense.mjs` against the forwarded
    bridge; read-only hidraw capture; SKIPs cleanly if no device; evidence in
    `emulator-live-dualsense.json` (SKIP is expected/acceptable without hardware; replay
    is covered by `spatialReplay`);
15. removes the adb forward, stops the instance (`andypip-rom stop`, 150 s timeout)
    in a trap, reaps a leftover isolated private adb server/forward if the emulator
    died early (only the configured `ADB_PORT`, never 5037), and verifies the ports
    are released, `andypip-rom status` reports `state stopped`, and no emulator/qemu
    process remains for the instance directory.

Outputs under `/fast/scratch/rbx-r4/evidence/` (or `--evidence-dir`; suffixed with `-<label>` when
`--label` is used):

- `emulator-verify.json` (`rosebutton.verify.emulator.v2`: `ok`, `counts`, `checks`,
  `ports` incl. `relay`, `apk_sha256`/`apk_bytes`/`apk_kind`, `round2_mode`,
  `artifacts`, cleanup flags `cleanup.forward_removed` (`true`/`false`/`not-added`)
  and `cleanup.instance_stopped`)
- `emulator-verify.log` (full stdout/stderr transcript)
- `emulator-bridge.png` (guest screenshot)
- `emulator-ui.xml` (uiautomator hierarchy)
- `emulator-logcat.txt` (crash buffer + app logcat)
- round-2 extras when present: `emulator-studio.png`, `emulator-studio-scroll.png`,
  `emulator-ui-studio.xml`, `emulator-tab-{rosebutton,xxt,bridge,studio}.png`,
  optional `emulator-live-dualsense.json`

`--evidence-dir` redirects all outputs; evidence JSON/log or a minimal failure JSON is
written by the trap on any early exit, and temporary files under
`.../tmp/verify/emulator-run.*` are removed.

Defaults use `/fast/scratch/rbx-r4/evidence` and `/fast/scratch/rbx-r4/tmp/verify`. Final
isolated round-4 run: `verify-emulator.sh --label r21` on the 0.3.1 APK —
`88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (see `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`; 0 FAIL
expected, parent confirms exact counts). Prior r16 was 88 PASS / 1 FAIL / 1 SKIP where the
only FAIL was `spatialReplay` replay-cadence (fixed in `8a7293e`/`88318c1`), with
`bridgeUiSpatial`/`uiDump`/`stateSpatialMatch` timing fixes in `1e91cb9`/`c4a2792`.
`bridgeUiPress` r10 root cause: injected Enter from `android:key:enter` re-activated the
focused `press-run` button and produced a duplicate release with null action; fixed by
`blurActiveElement()` before native actions in `web/bridge/bridge.js` (commit `4545651`),
gate stays strict and now passes. Live andypip `emulator-5590` on 0.3.1:
**20/20 interaction steps PASS**
(`/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json`).

## `verify-direction-media.mjs`

```sh
node tools/verify/verify-direction-media.mjs [--evidence <json-path>]
```

Runs the direction/media gate (**5 checks**): `directionCatalog` (6-platform target catalog
vs live/synced ytchan, `sync --check`), `mediaMockMatrix` (mock AMR full dry-run matrix 28
models / 8 kinds, budget refusal, pre-submit ledger / `outcome_unknown` stop gate, zero
external POSTs), `imageEditsDryRun` (explicit `POST /api/v1/media/images/edits` dry-run for
`gpt-image-2.6-flare` with reference/mask/markup local upload slots; mask without reference
rejected `E_ARGUMENT`), `signedUploadLoopback` (loopback create -> signed PUT with no
Authorization/Idempotency-Key -> commit -> edit submit; PUT bytes/sha256 match and the submit
body replaces `$upload:` with the committed asset id), and `mediaParity` (device portable
`media verify` vs host `media verify` on real fixtures, overlapping checks; SKIP when
ytchan/ffmpeg absent). Default evidence is
`/fast/scratch/rbx-r4/evidence/direction-media-verify.json`; measured 5/5 PASS.

## `verify-assets.mjs`

```sh
node tools/verify/verify-assets.mjs [--root <dir>] [--assets-dir <dir>] [--evidence <json-path>]
```

Default assets directory is
`<root>/app/src/main/assets`; default evidence is
`/fast/scratch/rbx-r4/evidence/assets-verify.json`. Missing assets now record **`FAIL`**
(previously SKIP/exit 0). The gate runs **17 checks** (17/17 baseline). Checks:

- required pages `rosebutton/index.html`, `rosebuttonxxt/index.html`,
  `bridge/index.html`, `studio/index.html`, and `direction/index.html` (required `direction`
  page) exist and are non-empty;
- referenced local scripts/imports/stylesheets/images/icons/manifests/fonts resolve
  (HTML `src`/`href`/`srcset`, CSS `url()`/`@import`, JS static/dynamic imports);
- the xxt page imports at least one non-empty `rosebuttonxxt/src/**` JS module;
- no external URLs in HTML/JS/MJS/CSS/JSON/webmanifest/SVG after stripping
  comments and non-loading metadata (`<link rel=canonical>`, `<meta>`); checks
  absolute `http(s)://`, protocol-relative `//host/...`, and bracketed IPv6 hosts
  (allowed: `appassets.androidplatform.net`, `127.0.0.1`, `localhost`, `10.0.2.2`,
  `[::1]`, `www.w3.org`);
- every `.js`/`.mjs` file passes `node --check` (with `node --input-type=module
  --check` fallback);
- `bridge/index.html` or a referenced local script mentions `RosebuttonNative`;
- the server MIME table matches an independent contract MIME map (html/js/css/png/
  svg/woff2/json/webmanifest);
- an in-process static server on `127.0.0.1:<ephemeral>` serves the required pages
  and all referenced local assets with HTTP 200 and the expected MIME type, and
  blocks path-traversal probes.

Evidence JSON schema is versioned by that script.

## `verify-xxt-browser.mjs`

```sh
node tools/sync-assets.mjs
node tools/verify/verify-xxt-browser.mjs [--root <dir>] [--evidence <json-path>]
                                         [--chromium <path>] [--timeout <ms>]
```

Optional headless-Chromium check of the synced `rosebuttonxxt` Android page
(`app/src/main/assets/rosebuttonxxt/index.html` + `xxt-android.js`). Requires a
Chromium/Chrome binary (`--chromium`, `CHROMIUM_PATH`, or auto-detected under
`/usr/bin`), Node 24, and zero npm packages; run `node tools/sync-assets.mjs` first so
the synced copy matches `web/xxt-android.js`. It serves the asset tree on loopback with
a mock same-origin `/opendesign/generated/<id>` route mapped to
`fixtures/image/{small-rgba,small-palette-trns}.png` and drives the page over CDP:

- bundled `sample.png` default pixel (100,100) exact;
- file input on `small-rgba.png` (including `[119,136,153,0]` alpha 0),
  `small-palette-trns.png` (`[0,0,255,0]`, `[0,255,0,128]`) and 16-bit `small-rgb16.png`;
 - `?handoff=/opendesign/generated/{rgba,trns}` straight-alpha sampling (fails on the
  2D-canvas premultiplied result `[68,86,102,128]` / `[0,0,255,0] -> [0,0,0,0]`);
- studio page inspector sampling (`studioSamplePixel`, file inputs and generated
  image handoff under `studio/index.html` with straight-alpha RGBA parity);
- invalid/traversal handoff ids fall back to `sample.png`; no page exceptions.
  The gate currently runs **21 checks** (round 5 expanded it from 14). Round-4 baseline
  evidence remains `/fast/scratch/rbx-r3/probe/R05ApkVerifyHarness/out/xxt-browser-verify.json`.

Default evidence is `/fast/scratch/rbx-r4/evidence/xxt-browser-verify.json`
(schema `rosebutton.verify.xxt-browser.v1`); temporary Chromium profiles are created
under `$RBAPK_TMP` (default `/fast/scratch/rbx-r4/tmp`) and removed on exit. Surviving r3
21/21 evidence: `/fast/scratch/rbx-r3/probe/R05ApkVerifyHarness/out/xxt-browser-verify.json`.
Exit codes: `0` PASS, `1` FAIL (including caught runtime failures), `2` CLI usage or
missing Chromium/assets preflight error. `verify-host.mjs` invokes it under the
`xxtBrowserVerify` check id (21/21 PASS measured; the full host gate is 30 checks).

## Notes

- No npm dependencies are used; `node:test`, `node:http`, `node:zlib`,
  `node:child_process`, `node:crypto` and global `fetch` are built in.
- The scripts never edit source files. Gradle writes its normal `app/build` and
  `.gradle` outputs; everything else is written only to the evidence/scratch paths
  above.
- `verify-direction-media.mjs` runs five checks (`directionCatalog`, `mediaMockMatrix`,
  `imageEditsDryRun`, `signedUploadLoopback`, `mediaParity`); measured 5/5 PASS. Historical
  baseline 3/3 evidence: `/fast/scratch/rbx-r4/baseline/direction-media-verify.json`.
- `verify-xxt-browser.mjs` required non-pass evidence: surviving r3 21/21 at
  `/fast/scratch/rbx-r3/probe/R05ApkVerifyHarness/out/xxt-browser-verify.json`; final
  merged-main evidence is in `/fast/scratch/rbx-r4/integration/host-verify-final.json`
  (`xxtBrowserVerify` 21/21).
- Final round-4 evidence: `/fast/scratch/rbx-r4/integration/host-verify-final.json`
  (host gate 30/30), `/fast/scratch/rbx-r4/evidence/live-andypip-031/` (live 0.3.1
  20/20), `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` (isolated r21,
  `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`).
- `verify-live-dualsense.mjs` also supports `--replay-hex <file>` for
  hardware-free testing of the relay/reference comparison against a fixture file; it
  also validates `/state.spatial` against `/spatial.spatial` within 1e-9.
- `fixtures/image/**` is verification-only (not packaged into the APK), copied with
  provenance from read-only sibling fixtures; `catalog-flare.json` is a single-model
  extract of the public OpenDesign catalog fixture with no credentials.
- Generated-image serving (`https://appassets.androidplatform.net/opendesign/generated/<id>`)
  is a WebView `interceptRequest` route, not a loopback HTTP route; emulator
  `imageRouteGuard` checks that the loopback bridge never exposes generated bytes or
  traversal paths, while the WebView route allowlist is covered by Android unit tests
  (`AssetMappingTest`/`BridgeHttpTest`). Optional live/paid/mock-AMR image checks stay
  opt-in (`verify-image.mjs --live-free` or `--paid --confirm-spend` +
  `RBAPK_PAID_IMAGE=1`); default gates perform zero external network and zero paid
  calls.
- Paid image generation and live DualSense access are strictly opt-in
  (`--paid --confirm-spend` + `RBAPK_PAID_IMAGE=1` + credentials; `RBAPK_LIVE_DUAL=1`
  + attached device) and never run in default host/emulator gates. Live DualSense
  verification is read-only: it never writes hidraw output or sends `/command` to a
  live controller.
- `verify-assets.mjs` accepts dynamic `import(...)` specifiers wrapped in `'`, `"`, or
  backtick template literals (rolldown minifies `import("../self-improve/engine.mjs")` to
  backticks); `self-improve/engine.mjs` stays a required direction import.
- `verify-emulator.sh` writes a small temporary validation helper under
  `/fast/scratch/rbx-r4/tmp/verify/emulator-run.*/` (or `RBAPK_TMP`) and removes it on exit.
