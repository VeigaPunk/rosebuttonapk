# Verification harness (`tools/verify/`)

Zero-dependency verification scripts for the integrated `rosebuttonapk` repository
(Android APK baseline + host DualSense bridge). All three scripts are read-only with
respect to repository sources: outputs go under `/fast/scratch/rosebuttonapk/evidence/`
and scratch files under `/fast/scratch/rosebuttonapk/tmp/verify*/`.

Run them from the repository root after integration:

```sh
node tools/verify/verify-host.mjs        # host gates: bridge tests, profile check, sync-assets, gradle, APK, fixtures
node tools/verify/verify-assets.mjs      # optional: offline WebView assets + static server check
tools/verify/verify-emulator.sh          # isolated andypip vanilla ROM end-to-end verification
```

All scripts exit `0` on PASS (SKIP allowed) and non-zero on any FAIL. Optional slices
that are not present yet are reported as `SKIP` rather than `FAIL`.

Prerequisites on this host:

- Node 24 via fnm (`~/.local/share/fnm/aliases/default/bin/node`); both `.mjs` scripts
  use only Node built-ins.
- Android SDK at `/home/vgpnk/Android/Sdk` with `build-tools/*/aapt2` (for badging).
- `andypip-rom` at `/home/vgpnk/Projects/andypip/rom/bin/andypip-rom` with the built
  vanilla ROM image (for the emulator script), plus `curl`, `ss`, `timeout`.
- The emulator script resolves a working Node >= 18 itself, preferring the fnm alias.

## `verify-host.mjs`

```sh
node tools/verify/verify-host.mjs [--root <repo-root>] [--evidence <json-path>]
```

Default root is resolved from the script location (`tools/verify/../..`), default
evidence is `/fast/scratch/rosebuttonapk/evidence/host-verify.json`.

Checks (in order):

| id | what it runs | missing slice |
|---|---|---|
| `dualsenseBridgeTests` | `node --test --test-reporter=tap tools/dualsense-bridge/test/*.test.mjs`; requires TAP summary with tests > 0, pass > 0, fail = 0, cancelled = 0 | `SKIP` if `tools/dualsense-bridge` absent; `FAIL` if present without tests |
| `profileCheck` | `node tools/profile-check.mjs profiles/android.toml --json` (must exit 0 and emit JSON with `ok !== false`) | `SKIP` if checker absent |
| `syncAssetsCheck` | `node tools/sync-assets.mjs --check` | `SKIP` if script absent |
| `gradleBuild` | `ANDROID_HOME=/home/vgpnk/Android/Sdk TMPDIR=/fast/scratch/rosebuttonapk/tmp/verify/gradle ./gradlew :app:testDebugUnitTest :app:assembleDebug --console=plain` (timeout 900 s) | `FAIL` if `gradlew` missing |
| `androidUnitTests` | parses `app/build/test-results/testDebugUnitTest/TEST-*.xml`; requires executed tests (`tests - skipped`) > 0 and 0 failures/errors | `FAIL` if gradle failed or no results |
| `apkExists` | `app/build/outputs/apk/debug/app-debug.apk` exists and non-empty | `FAIL` |
| `apkBadging` | `aapt2 dump badging` requires package `dev.rosebutton.apk`, `minSdkVersion:'29'`, `targetSdkVersion:'36'` | `FAIL` |
| `apkLaunchableActivity` | badging launchable-activity is `dev.rosebutton.apk.MainActivity` | `FAIL` |
| `fixturesFormat` | `fixtures/` has >= 40 `.hex` files: 50-line 64-byte USB `0x01` report fixtures + one 41-byte feature `0x05` `calibration.hex` | `FAIL` |
| `fixtureParityCli` | host bridge CLI `parse-input @fixtures/<name> --calibration @fixtures/calibration.hex --json` (requires `ok:true`, `count:50`, input + full physics) for `rest`, `touch-two`, `cross-pressed`, `left-stick-up`, `r2-half`, `nose-up-60`, `pitch-roll-30-45`; plus single-hex `parse-input <rest line1> --calibration @fixtures/calibration.hex --json` (`ok:true`, `count:1`) | `SKIP` if bridge CLI absent |
| `commandGrammarCli` | bridge CLI `command "rumble 200 120 100" --json` (48 B USB / 78 B BT frames, flags, interpretation, args/duration) and `command "rumble 999 0 100" --json` (exit 1, JSON `{ok:false, code:"E_RANGE", message}`) | `SKIP` if bridge CLI absent |

Evidence JSON (`rosebutton.verify.host.v1`) contains `ok`, `counts`, every check's
`status`/`detail` (with command, exit code, duration and clipped output on failure),
and a human `summary` array. The human summary is also printed to stdout.

## `verify-emulator.sh`

```sh
tools/verify/verify-emulator.sh [--apk <path>] [--help]
```

Default APK is `app/build/outputs/apk/debug/app-debug.apk`. All `andypip-rom`
invocations run with an isolated environment (never the default instance or the
shared adb server on 5037):

```sh
ANDYPIP_STATE=/fast/scratch/rosebuttonapk/tmp/verify-andypip-state
ANDYPIP_INSTANCE=rosebuttonapk-verify
ANDYPIP_PORT=5730
ANDYPIP_ADB_PORT=15730
```

The script clears stale evidence outputs at startup (leaving a failure placeholder
until the run completes), preflights host ports `5730`, `5731` (guest adb), `15730`
(private adb server) and `5190` (APK bridge forward) via `ss` (fail-closed if the
probe fails), and fails before booting if any is listening. It then:

1. boots headless with `andypip-rom run` (420 s timeout), confirms
   `sys.boot_completed=1`, wakes the screen (`input keyevent KEYCODE_WAKEUP`,
   `wm dismiss-keyguard`), verifies `dumpsys power` reports Awake, and clears logcat
   (`logcat -b all -c`, recorded as `logcatClear`);
2. installs the APK (`andypip-rom install`), starts
   `am start -W -n dev.rosebutton.apk/.MainActivity`, and waits up to 30 s for the
   activity to appear as resumed in `dumpsys activity activities`;
3. forwards `tcp:5190` via the private adb (`andypip-rom adb forward tcp:5190 tcp:5190`)
   and waits for `GET /health` on `127.0.0.1:5190`;
4. probes `GET /health` (accepts the APK shape `{ok, bridge:"rosebutton", version,
   port, profile, hardware:{usb,loopback}}` as well as the host-bridge shape),
   `/components` (all six components), `/state` (schema, touchpad, profile,
   components), `/profile` (profile `android`, buttons 21, 21 mappings, cross mapped
   with non-empty `action_raw`);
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
8. captures `adb exec-out screencap -p` to
   `/fast/scratch/rosebuttonapk/evidence/emulator-bridge.png` and validates it with
   a built-in Node PNG decoder (signature, IHDR/IEND, inflate, filters, dimensions,
   mean brightness > 0.001 so a screen-off all-black frame fails);
9. captures `uiautomator dump` to
   `/fast/scratch/rosebuttonapk/evidence/emulator-ui.xml` (up to 5 attempts) and
   requires the hierarchy, package `dev.rosebutton.apk`, and the three tab labels
   `rosebutton`, `rosebuttonxxt`, `bridge`;
10. checks the app process, reads `logcat -b crash -d` and app logcat
    (`--pid=<pid>`, falling back to full `logcat -d`), fails if either buffer is
    unreadable, and fails on `FATAL EXCEPTION`, `ANR`, or crash-buffer entries for
    `dev.rosebutton.apk`;
11. removes the adb forward, stops the instance (`andypip-rom stop`, 150 s timeout)
    in a trap, reaps a leftover isolated private adb server/forward if the emulator
    died early (only `ANDYPIP_ADB_PORT=15730`, never 5037), and verifies the ports
    are released, `andypip-rom status` reports `state stopped`, and no emulator/qemu
    process remains for the instance directory.

Outputs under `/fast/scratch/rosebuttonapk/evidence/`:

- `emulator-verify.json` (`rosebutton.verify.emulator.v1`: `ok`, `counts`, `checks`,
  ports, artifacts, cleanup flags `cleanup.forward_removed` (`true`/`false`/
  `not-added`) and `cleanup.instance_stopped`)
- `emulator-verify.log` (full stdout/stderr transcript)
- `emulator-bridge.png` (guest screenshot)
- `emulator-ui.xml` (uiautomator hierarchy)
- `emulator-logcat.txt` (crash buffer + app logcat)

The trap removes the forward and stops the instance on any early exit, writes
evidence JSON/log (or a minimal failure JSON if the helper cannot write), and cleans
up its temporary directory.

## `verify-assets.mjs`

```sh
node tools/verify/verify-assets.mjs [--root <dir>] [--assets-dir <dir>] [--evidence <json-path>]
```

Default assets directory is `<root>/app/src/main/assets`; default evidence is
`/fast/scratch/rosebuttonapk/evidence/assets-verify.json`. If the assets directory
does not exist the script records `SKIP` and exits `0`. When it exists it checks:

- required pages `rosebutton/index.html`, `rosebuttonxxt/index.html`,
  `bridge/index.html` exist and are non-empty;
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

Evidence JSON uses schema `rosebutton.verify.assets.v1`.

## Notes

- No npm dependencies are used; `node:test`, `node:http`, `node:zlib`,
  `node:child_process` and global `fetch` are built in.
- The scripts never edit source files. Gradle writes its normal `app/build` and
  `.gradle` outputs; everything else is written only to the evidence/scratch paths
  above.
- `verify-emulator.sh` writes a small temporary validation helper under
  `/fast/scratch/rosebuttonapk/tmp/verify/emulator-run.*/` and removes it on exit.
