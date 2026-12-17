# rosebuttonapk

Android baseline for the **rosebutton** and **rosebuttonxxt** implementations, plus the
**rosebutton dualsense integration bridge**: a host-side Node tool and an in-APK native bridge
that parse DualSense reports, interpret physics and force-driven outputs, and supply the
components absent from the **andypip vanilla ROM**: motion axes, rumble/force, stereo audio,
the touchpad surface, strict command parsing, and an omegag-referenced Android shortcut profile.

The APK (`dev.rosebutton.apk`, `minSdk 29`, `targetSdk/compileSdk 36`) packages both web
implementations offline in one WebView shell and exposes a native bridge to them and to other
guest tools over a loopback HTTP API.

## What is in the APK

| Tab | Implementation | What it does |
|---|---|---|
| `rosebutton` | fresh Vite build of `/home/vgpnk/Projects/rosebutton` (`463eb60`) | universal input inspector (keys, pointer, touch, gamepad, DualSense/raw HID, bridge, interpretations) served from `https://appassets.androidplatform.net/rosebutton/` |
| `rosebuttonxxt` | real `/home/vgpnk/Projects/rosebuttonxxt` ES modules (`fc23f24`) | color core (43 notations), font core (70 rows), pixel sampler, and panel renderers running without any `chrome.*` API |
| `bridge` | native Kotlin bridge dashboard | live physics, force output frames, touchpad surface, shortcut profile/dry-run, command console, fixture replay, correlation panel, host sync |

Native pieces:

- **Pure Kotlin bridge core** (`app/src/main/java/dev/rosebutton/apk/bridge/`, no Android imports):
  DualSense input decoding (USB `0x01` 64 B, BT `0x31` 78 B + CRC, BT simple `0x01` 10 B,
  feature `0x05` calibration), calibrated physics (`WindowStats`, pitch/roll/tilt, derived
  axes), force output encoding/interpretation (USB `0x02` 48 B, BT `0x31` 78 B + CRC, valid
  flags, rumble, adaptive triggers, lightbar, player LEDs, haptic power, audio path/volumes),
  strict command parser, omegag-referenced profile parser + resolver (21 controls + `_long`,
  long press, repeat, macros, touchpad/stick/scroll/gyro pointer math), and correlation math.
- **Android shell**: `MainActivity` (tabs + hardened WebView asset server, file chooser,
  debugging enabled), `RosebuttonNative` JS interface, `BridgeRuntime`, loopback HTTP server on
  `127.0.0.1:5190`, optional `UsbManager` DualSense path for real USB-OTG devices, and
  `su -c 'input …'` execution of resolved Android profile actions.
- **Bundle assets** (synced, 63 files, 2.34 MB): `assets/rosebutton/**`, `assets/rosebuttonxxt/**`
  (extension source + Android page + sample PNG), `assets/bridge/**`, and
  `assets/profiles/android.toml`.

## Host tool: `rosebutton-dualsense-bridge`

Standalone Node 24 ESM, zero runtime npm dependencies:

```sh
node tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs --help
```

| Command | Purpose |
|---|---|
| `parse-input <hex\|@file> [--calibration <hex\|@file>] [--json]` | decode USB/BT/simple input wires + physics window |
| `parse-output <hex> [--json]` | decode an output frame (48–63 B USB or 78 B BT) into force interpretations |
| `command "<line>" [--json] [--send --device PATH]` | strict bridge command → USB/BT frames; optionally write to a Sony hidraw node |
| `profile check <toml> [--json]` | parse/validate an omegag-style Android profile |
| `serve [--port 5189] [--host 127.0.0.1] [--device auto\|PATH] [--fixture FILE] [--token-file PATH] [--calibration …]` | loopback HTTP + SSE bridge (`/health`, `/state`, `/components`, `/command`, `/frame`, `/calibration`, `/correlation`, `/stream`) |
| `measure correlate --left N --right N --cycles N --on-ms N --off-ms N [--audio <media>] [--reports <hexfile>] [--simulate] [--device auto\|PATH] [--json]` | rumble schedule vs motion and stereo audio correlation report (`rosebutton.correlation.v1`) |
| `aft status [--json]` | AFT health/state |

Examples:

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
BIN=tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs
node "$BIN" parse-input @fixtures/rest.hex --calibration @fixtures/calibration.hex --json
node "$BIN" command "rumble 200 120 100" --json
node "$BIN" measure correlate --simulate --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 --json
node "$BIN" profile check profiles/android.toml --json
node "$BIN" serve --port 5189 --fixture fixtures/rest.hex --device off
```

Fixture goldens: `rest.hex` → pitch `-9.854°`, roll `-0.273°`, rate `249.665 Hz`, `still=true`,
`flat face up`; `pitch-roll-30-45.hex` → `30.002° / 44.998°` `tilted right 45 deg`;
`touch-two.hex` → slot 0 id 3 @ `100,200`, slot 1 id 7 @ `1800,1000`.

## Components introduced for the andypip vanilla ROM

The vanilla ROM (`andypip/rom`) boots API 36 with `hw.accelerometer=no`, `hw.gyroscope=no`,
`hw.audioInput=no`, `hw.audioOutput=no`, sensor/microphone features declared unavailable,
`-no-audio`, and no host USB/Bluetooth controller passthrough (`usb.host` feature absent).
Measured on a private instance (`ProbeAndypipRom.md`): no sensors, no soundcards, WebView
133.0.6943.137, owner app uid gets prompt-free Magisk `su`, `10.0.2.2:<port>` and `adb reverse`
both reach host loopback.

| Bridge component (`/components`) | Supplies | Fills the ROM gap |
|---|---|---|
| `motion` | calibrated accelerometer + gyroscope axes, pitch/roll/tilt/still, derived axes (`vertical_g`, `lateral_g`, `fore_aft_g`, `pitch_rate_dps`, `yaw_rate_dps`, `roll_rate_dps`, `motion_energy_g2`, `angular_energy_dps2`) | `android.hardware.sensor.accelerometer` / `gyroscope` absent; `sensorservice` has no sensors |
| `force` | rumble motors (classic v1/v2), adaptive trigger effects, haptic power, lightbar, player LEDs, audio path/volumes/preamp, stop-all | No physical vibrator path / DualSense output surface |
| `audio` | stereo channels treated as derived motion axes (`left_rms`, `right_rms`, `mid_rms`, `side_rms`), parsed through AFT (`aft extract` + strict WAV/ffmpeg decode) | `hw.audioOutput=no`, no ALSA soundcards, `-no-audio` |
| `touchpad` | DualSense touchpad surface: two 1920×1080 contact slots, physical click, omegag pointer motion | No gamepad/touchpad device; guest only has touch + keyboard |
| `commands` | strict bridge command grammar (`rumble`, `trigger`, `lightbar`, `player-leds`, `haptic-power`, `audio`, `mic toggle` / `mute` / `unmute`, `stop-all`) | Deterministic command parsing for guest tools |
| `profile` | omegag-referenced Android shortcut profile (3 profiles, 21 controls + `_long`, touchpad/stick/scroll/gyro tables) resolved to Android `input` commands or bridge commands | Maps DualSense inputs to Android commands/inputs without omegad/ds4cc on the guest |

**Transport on the emulator**: the guest has no USB/Bluetooth passthrough, so live DualSense
data comes from the host tool over loopback — either push from the host through
`adb forward tcp:5190 tcp:5190` (`POST /frame`, `/command`, `/calibration`, `/correlation`), or
call `RosebuttonNative.syncHost("http://10.0.2.2:5189")` to pull the host bridge's `/state`.
On a real Android device with USB OTG the APK's `UsbManager` path (`054c:0ce6`/`0df2`) can read
interrupt IN, GET_REPORT `0x05`, and write output report `0x02`. Fixture replay
(`feedFrame`/`POST /frame`) drives the same parser and UI without hardware.

## Correlation measurement (rumble vs native DualSense measurements)

`measure correlate` schedules rumble pulses (strong motor = `left`, weak = `right`, cycles of
`on-ms`/`off-ms`), aligns a drive envelope against 50 ms windows at 20 ms hop, computes Pearson
`r` with a ±100 ms lag scan (5 ms step) and pulse/baseline means for motion components (`accel_g`,
`accel_magnitude_g`, `accel_variance_g2`, `gyro_magnitude_dps`, `pitch_deg`, `roll_deg`), and
derives stereo audio axes (`left_rms`, `right_rms`, `mid_rms`, `side_rms`) from audio decoded
through **AFT** (`aft extract <media> <out>` then strict stereo PCM parse or ffmpeg `f32le`
48 kHz 2ch). `derived_axes` correlates each audio axis against rumble and motion axes. Output
schema: `rosebutton.correlation.v1` (`docs/MEASUREMENT.md` has every field and command).

Modes:

- **`--simulate`** — deterministic synthetic motion/audio response; proves the math and schema.
- **`--reports <hexfile> [--audio <media>]`** — replay a captured report stream (with optional
  recording from the DualSense audio sink, analyzed via AFT).
- **`--device auto|PATH`** — live loop: discover a Sony hidraw node, read feature `0x05`, send
  the rumble schedule frames while sampling input reports, then correlate; optional `--audio`
  media can be correlated alongside. Without a connected controller it reports cleanly that no
  device is available.

**Measured host state (2026-12-16)**: the DualSense is Bluetooth-paired
(`BC:C7:46:34:C5:66`) but `Connected: no`; a bounded connect returns
`Host is down (112)`; no `054c:0ce6/0df2` hidraw/evdev/USB node exists. Thus live rumble numbers
cannot be measured on this host; every parser, frame encoder, correlation mode and fixture path
is tested, and `docs/MEASUREMENT.md` §6 gives the exact hardware procedure. AFT (`0.1.0`)
behaviors are documented from measured runs: `aft extract` may re-encode to `.opus` even on
exit 0 (stdout carries the actual path), `aft start --no-move`/`status`/`stop` work headless
(`AFT_NOTIFY=0`), and `aft_mic` capture has ~0.25–0.3 s start offset and −5.06 dB attenuation
(use normalized correlation).

## omegag-referenced Android shortcut profile

`profiles/android.toml` follows omegaG's config shape: `profiles = 3`, `long_press_ms = 750`,
`profile_lightbar`, `[buttons]` (P1), `[profile_1]` (P2), `[profile_2]` (P3), 21 omegag controls
plus 21 `_long` keys, `[launchers.godspeed]`, `[lightbar]`, `[rumble] on_profile_switch = true`,
`[touchpad]`, `[stick_mouse]`, `[scroll]`, `[gyro]`.

- Actions: `android:key:<name>`, `android:keycode:<n>`, `android:text:`, `android:tap:`,
  `android:swipe:`, `android:am:start -n <pkg>/<act>` / `android:am:broadcast <action>`,
  `bridge:<command>`, `rumble:<l>,<r>,<ms>`, `profile:next|prev|1..5`, `launcher:<name>`,
  `text:`, `line:`, `mouse:left|right|middle`, `hold:mouse:…`, `repeat:<android action>`,
  `seq:`, `macro:`, `mic:toggle`. No `exec:`/`sh:` or arbitrary shell.
- Long press follows omegaG: short fires on release before `long_press_ms`, long fires once at
  threshold; `hold:`/`repeat:` ignore `_long`; `_long` rejects `profile:`/`repeat:`/`hold:`.
- Profile switch updates player LEDs (`0x04, 0x0A, 0x1B, 0x1F, 0x15`), lightbar, and
  (optionally) a `0,96,60` rumble pulse. Touchpad pointer math ports omegaG's EMA speed gain
  (0.35×–1.6× over 300–4000 u/s), fractional pixel carry, first-contact and 3-frame click
  suppression; stick cursor, scroll and gyro formulas follow `docs/OMEGAG-PROFILE.md`.
- Android execution: resolved `android_command` runs via `su -c <cmd>` on the rooted andypip
  guest (owner app uid has prompt-free su); without su it is returned/logged. The APK loads
  `assets/profiles/android.toml` at start, with `DefaultProfile.kt` as fallback.

Validate/edit with `node tools/profile-check.mjs profiles/android.toml --json`; tests in
`profiles/test/profile-check.test.mjs`.

## Android bridge API

`window.RosebuttonNative` (all methods return JSON strings): `status`, `state`, `components`,
`command`, `feedFrame`, `calibration`, `correlation`, `setCorrelation`, `loadProfile`, `profile`,
`press`, `measureDemo`, `syncHost`.

Loopback HTTP on `127.0.0.1:5190` (started with the app; `INTERNET` permission):

| Method/path | Body / result |
|---|---|
| `GET /health` | app/bridge status, hardware/usb/su/loopback availability |
| `GET /state` | `rosebutton.bridge.v1` state: input, physics, force, touchpad, components, profile, correlation, host_state |
| `GET /components` | six introduced components with `provides`/`replaces`/`available` |
| `GET /profile` | active profile summary + mappings |
| `GET /correlation`, `POST /correlation` | latest `rosebutton.correlation.v1` report |
| `POST /command` | text/plain or JSON `{command}` bridge command |
| `POST /frame` | hex line or JSON `{reportId,payload(hex),vendorId?,productId?}` |
| `POST /calibration` | feature `0x05` hex (41/40 B) |
| `POST /press` | JSON `{control,event,duration_ms}` dry-run profile resolution |

## APK build and install

Requirements: JDK 21, Android SDK platform 36 + build-tools 36.0.0 (e.g.
`/home/vgpnk/Android/Sdk`), Node 24 from fnm for the host tool/tests. The Gradle 9.6.1 wrapper
and AGP 9.5.2 (built-in Kotlin 2.2.10) are fully cached on this host; offline builds work.

```sh
export ANDROID_HOME=/home/vgpnk/Android/Sdk
./gradlew :app:testDebugUnitTest :app:assembleDebug --console=plain
# APK: app/build/outputs/apk/debug/app-debug.apk (~4.9 MB)
```

Install on the andypip vanilla ROM with an isolated instance (never the shared adb 5037):

```sh
cd /home/vgpnk/Projects/andypip/rom
export ANDYPIP_STATE=/fast/scratch/rosebuttonapk/tmp/state \
       ANDYPIP_INSTANCE=rosebuttonapk ANDYPIP_PORT=5730 ANDYPIP_ADB_PORT=15730
./bin/andypip-rom run
./bin/andypip-rom install /home/vgpnk/Projects/rosebuttonapk/app/build/outputs/apk/debug/app-debug.apk
./bin/andypip-rom shell am start -W -n dev.rosebutton.apk/.MainActivity
./bin/andypip-rom adb forward tcp:5190 tcp:5190
curl -s http://127.0.0.1:5190/health
./bin/andypip-rom stop
```

Refresh bundled assets from the sibling checkouts (rebuilds rosebutton fresh in scratch, never
writes into `/home/vgpnk/Projects/rosebutton`):

```sh
node tools/sync-assets.mjs          # copy/rebuild into app/src/main/assets/
node tools/sync-assets.mjs --check  # fails on drift/extra files
```

## Verification

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
node tools/verify/verify-host.mjs        # bridge tool tests, profile check, asset sync, gradle tests, APK checks, CLI fixture parity
node tools/verify/verify-assets.mjs      # asset graph, offline scan, MIME/path checks
TMPDIR=/fast/scratch/rosebuttonapk/tmp bash tools/verify/verify-emulator.sh   # isolated andypip vanilla ROM gate
```

Measured results after integration (2026-12-16):

| Gate | Result |
|---|---|
| `tools/dualsense-bridge` `node --test` | 82 tests, 82 pass |
| `profiles/test/profile-check.test.mjs` | 20 pass |
| `tools/profile-check.mjs profiles/android.toml --json` | ok, 3 profiles, 21 buttons each, 0 warnings |
| `tools/sync-assets.mjs --check` | clean, 63 files / 2,341,833 bytes |
| `./gradlew :app:testDebugUnitTest` | 44 tests, 0 failures (6 suites) |
| `./gradlew :app:assembleDebug` | APK `dev.rosebutton.apk`, minSdk 29, targetSdk 36, launchable `MainActivity` |
| `verify-host.mjs` | PASS 11/11 |
| `verify-emulator.sh` | PASS 30/30 (install, launch/resumed, loopback HTTP, 50-frame fixture window physics, `rumble 200 120 100`, profile/press, screenshot, UI dump, no crashes, clean stop) |
| Manual tab check on the emulator | screenshots of all three tabs: `rosebutton` app, `rosebuttonxxt` page (43 color notations / 70 font rows / pixel sample), `bridge` dashboard connected to native interface (evidence under `/fast/scratch/rosebuttonapk/evidence/`: `ui-tab-*.png`, `ui-tabs-cdp.json`) |

`tools/verify/README.md` documents environment variables, outputs, and SKIP/FAIL behavior.
Evidence is written to `/fast/scratch/rosebuttonapk/evidence/` (host-verify.json,
emulator-verify.{log,json}, emulator-bridge.png, emulator-ui.xml, ui-tab-*.png).

## Honest limits

- No DualSense hardware is attached on this host (BT paired, `Connected: no`, connect fails
  `Host is down (112)`); live HID reads/writes and live rumble↔IMU/audio numbers are unverified
  on hardware. All fixtures, encoders, decoders, command/profile/correlation paths are tested;
  BT output framing conflict (`seq/tag/0x10` vs DS4Windows `0x02`) and BT feature/extra fields
  remain hardware-unverified.
- The andypip vanilla emulator has no USB/Bluetooth passthrough; live host→guest data must use
  the loopback transport above. The APK's USB host path targets real Android devices.
- The bridge API is an app-level component source (loopback HTTP + JS interface + WebView UI);
  registering system-level sensors/audio sinks/vibrator HALs is out of scope for this baseline.
- Android WebView has no WebHID/extension APIs; rosebutton's WebHID panel reports unavailable
  and rosebuttonxxt runs its pure core modules in the Android page instead of the browser
  extension background/picker APIs.
- rosebutton's committed `dist` was stale; the APK carries a fresh build from source `463eb60`
  (provenance in `app/src/main/assets/rosebutton/PROVENANCE.md`).

## References

- `CONTRACT.md` — normative byte layouts, command grammar, state/HTTP/JS schemas, profile grammar.
- `AXES.md` — eurekabutwwkd axes map from the 24-lane recon/probe wave.
- `docs/MEASUREMENT.md` — full correlation and AFT procedure, schema, hardware steps.
- `docs/OMEGAG-PROFILE.md` — omegag correspondence, action grammar, full button tables.
- `/fast/scratch/rosebuttonapk/recon/` — raw recon notes cited above (not part of the repo).
