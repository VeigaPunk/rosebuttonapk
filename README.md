# rosebuttonapk

**[Download the APK (0.4.0)](https://github.com/VeigaPunk/rosebuttonapk/raw/downloads/rosebuttonapk-0.4.0-release.apk)** · Android 10 or newer · [checksum and install steps](https://github.com/VeigaPunk/rosebuttonapk/tree/downloads)

Android baseline for the **rosebutton** and **rosebuttonxxt** implementations, plus the
**rosebutton dualsense integration bridge**: a host-side Node tool and an in-APK native bridge
that parse DualSense reports, interpret physics and force-driven outputs, supply the components
absent from the **andypip vanilla ROM**, and expose the OpenDesign/AMR image-generation,
spatial, settings and guarded self-improvement surfaces to the phone.

The signed release APK (`dev.rosebutton.apk` 0.3.1, `minSdk 29`, `targetSdk/compileSdk 36`)
packages all web implementations offline in one WebView shell and exposes a native bridge to
them and to other guest tools over a loopback HTTP API.

## Release artifact

| Artifact | Path / identity |
|---|---|
| Signed release APK (round 4) | `dist/rosebuttonapk-0.3.1-release.apk` - **668,386 bytes** (budget ≤ 700,000 B), sha256 `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`; 63 ZIP entries, 0 `lib/` entries; delta **+145,117 B (+27.733%)** vs 0.2.2 523,269 B; built reproducibly from `main` (same sha256 as the L6 build) |
| Package / version (round 4) | `dev.rosebutton.apk`, versionName `0.3.1`, versionCode `6`, minSdk 29, targetSdk 36, `debuggable=false`; APK Signature Scheme v3, `zipalign -P 16` |
| Signed release APK (previous, 0.3.0) | `dist/rosebuttonapk-0.3.0-release.apk` - **652,390 bytes** (budget ≤ 700,000 B), sha256 `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`; versionCode `5`, 63 ZIP entries, no native `lib/` entries |
| Permissions | exactly `android.permission.INTERNET` + `android.permission.TRANSMIT_IR` |
| Signing from 0.4.0 | cert sha256 `c0d0e8fafc390d87aaeb906e417e19eb57aa40eaea2b9063530252ccd233a742`; uninstall 0.3.1 or older first |
| Signing up to 0.3.1 | APK Signature Scheme v3, `CN=rosebutton, O=rosebutton, C=US`, cert sha256 `c5be5a1932bd7a2e12b6f0f2a53addb7fda8e99ad826cd20a983435a4903059d`; key lives outside the repo in `~/.config/rosebuttonapk/` |
| Release metadata | `dist/rosebuttonapk-0.3.1-release.json`, `dist/rosebuttonapk-0.3.1-release.sha256` (0.3.0 metadata historical at `dist/rosebuttonapk-0.3.0-release.{json,sha256}`) |
| 0.2.2 baseline (corrected) | `dist/rosebuttonapk-0.2.2-release.apk` - **523,269 bytes**, sha256 `134907751c10a5d66bc6528a3812f291198da2b7363494660eb00b463fb24f14`; 47 assets / 958,021 B; 0.3.0 delta **+129,121 B (+24.676%)**, 0.3.1 delta **+145,117 B (+27.733%)** |
| Debug APK (dev) | `app/build/outputs/apk/debug/app-debug.apk` |

Sideload on a phone or emulator: `adb install -r dist/rosebuttonapk-0.3.1-release.apk` (verified on live emulator-5590 with 20/20 interaction steps PASS; previous release is `dist/rosebuttonapk-0.3.0-release.apk`). The
release artifact is produced and verified by `tools/package-release.mjs`; signing setup and
rotation are documented in `docs/RELEASE.md`. Keystores and passwords are never committed or
printed.

## What is in the APK

| Tab | Implementation | What it does |
|---|---|---|
| `rosebutton` | fresh Vite build of `/home/vgpnk/Projects/rosebutton` (`f1ff264`; provenance `app/src/main/assets/rosebutton/PROVENANCE.md`) | universal input inspector (keys, pointer, touch, gamepad, DualSense/raw HID, bridge, interpretations) served from `https://appassets.androidplatform.net/rosebutton/`; the in-APK page gets a small native hint pre-filling the loopback host bridge (`127.0.0.1:5190`) |
| `xxt` (`rosebuttonxxt`) | real `/home/vgpnk/Projects/rosebuttonxxt` ES modules (`9b7af43`; provenance `app/src/main/assets/rosebuttonxxt/PROVENANCE.md`) | color core (43 notations), font core (70 rows), PNG/JPEG/WebP pixel sampler, and panel renderers without any `chrome.*` API; can receive a generated image via `?handoff=/opendesign/generated/<id>` |
| `bridge` | native Kotlin bridge dashboard | live physics, force output frames, touchpad surface, spatial pose snapshot (windowMs), shortcut profile (saved across restarts, one-tap restore) + press resolution (executes the resolved action), command console with one-tap samples that a USB controller plays back, fixture replay, correlation panel, host sync (stored relay URL/token) |
| `studio` | OpenDesign generation, image inspector, self-improvement, settings & services | native-brokered AMR image generation, 43-notation pixel inspector with generated-image metadata, guarded self-improvement over frozen rosebuttonxxt strategies, write-only encrypted settings with credential-origin binding, free service probes (incl. `motion`), catalog refresh/default model; same-origin **Direction** link opens the direction sub-page |
| `direction` (sub-page) | `web/direction/**` served at `/direction/index.html` (not a 5th tab) | 6-platform ytchan target planner, all-kind AMR generation (8 kinds, 28 entitled models), image edits/upscale with staged references + mask/markup (`gen-edit-toggle`, `gen-ref-file`, `gen-ref-list`, `gen-mask-file`, `gen-markup-file`, `gen-task`), budget/ledger, media library/verify/normalize/export, synthetic-media disclosure, DualSense/touch spatial direction (incl. replay), guarded self-improvement with native history persistence (`si-history`, `si-storage`) |

Native pieces:

- **Pure Kotlin bridge core** (`app/src/main/java/dev/rosebutton/apk/bridge/`, no Android imports):
  - DualSense input decoding (USB `0x01` 64 B, BT `0x31` 78 B + CRC, BT simple `0x01` 10 B,
    feature `0x05` calibration), calibrated physics (`WindowStats`, pitch/roll/tilt, derived
    axes), force output encoding/interpretation (USB `0x02` 48 B, BT `0x31` 78 B + CRC, valid
    flags, rumble, adaptive triggers, lightbar, player LEDs, haptic power, audio path/volumes),
    strict command parser, omegag-referenced profile parser + resolver (21 controls + `_long`,
    long press, repeat, macros, touchpad/stick/scroll/gyro pointer math), correlation math.
  - **Spatial**: `SpatialComputer` implements the exact `rb_spatial` snapshot/text for all 39
    committed DualSense fixtures (stale-window/simple-report guards included; round-4 adds
    wall-clock staleness `STALE_AFTER_MS = 1000` with `age_ms`/`stale`/`E_NO_DATA`, the
    `yaw_delta_deg` gap/regression guard, feature `0x05` CRC validation, decoded-field
    alignment and out-of-order timestamp sorting). Additive `extensions` carry
    `yaw_delta_deg` and `orientation_quaternion` without changing the text line. Exposed as
    `/spatial` (`?window_ms=N`), `/state.spatial`, and `RosebuttonNative.spatial()/spatialWindow(ms)`;
    the bridge UI's `windowMs` field drives `spatialWindow(ms)`. `directionSpatial` supports
    DualSense snapshots and the 3×3 touch fallback; spatial-direction parity now has 24
    fixtures (18 golden + 6 round-4 geometry/trim cases) plus 1500 random cases.
  - **OpenDesign/AMR**: `OpenDesignModels`, `OpenDesignWire`, `OpenDesignTransport`,
    `OpenDesignService`, `GenerationBudget`, `GeneratedImageStore` implement schema-driven
    catalog parsing (bundled all-kind snapshot: 28 models across 8 kinds, plus live refresh),
    free dry-run validation for all 8 kinds, confirmed single-attempt submit with fresh
    `Idempotency-Key`, budget/ledger pre-submit gate (`openDesign.budgetUsd`, `budget_required` /
    `budget_exceeded` / `outcome_unknown` stop gate), bounded polling, HTTPS/loopback download
    policy with `Authorization` stripped on signed asset URLs, per-kind magic/dimension/SHA-256
    verification (`image|video|audio|asset`), app-private generated media store with sidecar
    provenance, and same-origin `/opendesign/generated/<id>` serving with Range support.
  - **Direction/media**: `DirectionPlan` projects the ytchan `platforms/*.json` catalog
    (`rosebutton.direction.platforms.v1`, 6 platforms; spotify `clip=null`, pornhub
    `cover.source=clip_frame`, x cover/music_cover/music_wrap distinct) and computes per-role
    provider plans; `MediaPolicy`/`MediaVerify`/`ImageNormalize`/`VideoCompose` implement exact
    target geometry, portable verification, image scale/crop/pad + byte-cap encode, video
    track-copy/remux/frame extraction and honest `needs_host_render` handoff; `SpatialDirection`
    shares one deterministic DualSense/touch focal/crop/nav algorithm with JS (`fixtures/
    spatial-direction`, 18 byte-exact fixtures).
  - **Settings**: `SettingsStore` validates non-secret settings (base URL, model, host relay,
    local model URL, probe timeout 500–5000 ms) and encrypts the OpenDesign API key / host relay
    token with Android Keystore AES-256-GCM; secrets are write-only and never echoed into the
    page, logs or HTTP responses. Changing `openDesign.baseUrl` origin clears the stored API key
    and changing `hostRelay.url` origin clears the relay token fail-closed, returning
    `secretCleared`/`ok`; tokens are sent only to the configured origin.
  - **Self-improvement**: `SelfImproveHistory` persists bounded history; the browser engine
    (`web/self-improve/engine.mjs`, synced to assets) evaluates four frozen base strategies
    (`color-memo-v1`, `pixel-cache-v1`, `pixel-slice-v1`, `pixel-sextet-v1`) plus two additive
    opt-in strategies (`cover-grid-v1`, `palette-extract-v1`) with canonical-JSON/sha256/
    fingerprint guards and reverts anything that fails or does not beat the 5% margin. The
    colour guard corpus covers 77 texts (all 37 parseable notations plus
    case/whitespace/percentage/alpha/negative/legacy edges); `listStrategies()` still returns
    the base 4 and `listStrategies({extended:true})` returns all 6. The in-APK UI resolves a
    default run to the same 4 kept rounds as the host driver.
- **Android shell**: `MainActivity` (4 tabs, hardened WebView asset server with MIME table,
  all-kind generated media route with Range, file chooser, predictive-back handling; exact
  `http://127.0.0.1:5190/...` + `http://localhost:5190/...` WebView exemption and
  `MIXED_CONTENT_COMPATIBILITY_MODE`), `RosebuttonNative` JS interface (**43
  `@JavascriptInterface` annotations / 41 unique JS names**; `openDesignTaskStatus` and
  `openDesignNormalizeMedia` have overloads; round-4 `openDesignStageReference` added),
  `BridgeRuntime`, loopback HTTP server on
  `127.0.0.1:5190` (24 method+path pairs / 23 distinct paths: 15 legacy (10 GET + 5 POST) + 4 read-only direction/media GET + 2 IR (`GET /ir/status`, `POST /ir/transmit`) + 3 protocol GET),
  optional `UsbManager` DualSense path for real USB-OTG devices, `ConsumerIrManager` IR bridge
  (manifest declares `TRANSMIT_IR` and optional `android.hardware.consumerir`
  `required="false"`; honest `available:false` degradation without IR hardware), and
  `su -c 'input …'` execution of resolved Android profile actions. Cleartext HTTP is restricted
  by `network_security_config.xml` to loopback and `10.0.2.2`; backups/data extraction are
  disabled.
- **Bundle assets** (round-4 synced tree: **52 files / 1,124,566 bytes**, `node tools/sync-assets.mjs --check` clean; round-4 `tools/sync-assets.mjs` strips trailing `sourceMappingURL` comments and behavior-safe CSS/HTML comments, then L3 web additions were synced): `assets/rosebutton/**`,
  `assets/rosebuttonxxt/**` (pruned Android-relevant source + page + sample PNG;
  unreferenced `src/lib/pixel.js` and type-only JSDoc `src/color/schema.js` excluded),
  `assets/bridge/**`, `assets/studio/**` (28-model all-kind catalog), `assets/direction/**`
  (direction page + `platforms.json` projection), `assets/self-improve/engine.mjs`, and
  `assets/profiles/android.toml`. Round-5 packaging (0.2.2 baseline: 47 files / 958,021 B;
  APK 523,269 B): the Nerd Font icon face is subset to the
  54 PUA glyphs the bundle uses (934,252 -> 5,792 B), the rosebuttonxxt
  Bold/SemiBold/Regular woff2 copies and OFL are deduped against the rosebutton build (hashed
  paths rewritten at sync time), and the inert PWA manifest/icons are stripped from the APK
  copy. Round-5 packaging: the three shared text weights are subset deterministically at sync
  time with python3 + fontTools 4.67.0 (hinting and OFL name records kept; printable ASCII,
  Latin-1, General Punctuation, Arrows, Mathematical Operators, Box Drawing, Geometric Shapes
  plus the 225 characters used in the synced bundle): Regular 61,224 -> 26,980 B, SemiBold
  62,312 -> 27,592 B, Bold 62,332 -> 27,548 B (184,868 -> 82,120 B raw); non-rosebutton
  `.js`/`.mjs` assets are minified per file with rolldown 1.4.0 (26 files, 577,010 -> 299,999 B;
  `rosebuttonxxt/src/color/index.js` stays readable for the self-improve tamper selftest and
  the Vite-built rosebutton bundle is already minified); the APK stores `classes.dex`
  compressed (`useLegacyPackaging`) and excludes the 8 unused `kotlin/*.kotlin_builtins`
  resources (0 `Lkotlin/*` classes in dex). The 0.2.2 baseline APK is 523,269 B
  (sha256 `13490775…4f14`, 47 assets / 958,021 B; corrected from the stale 498,629 B /
  884,411 B docs); the 0.3.0 signed APK is 652,390 B (sha256 `c2c5b774…5199d`, 52 assets /
  1,106,173 B, delta +129,121 B / +24.676% vs 0.2.2, budget ≤ 700,000 B); the **0.3.1 signed
  APK is 668,386 B** (sha256 `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`,
  63 ZIP entries, 0 `lib/`, 52 assets / 1,124,566 B, delta +145,117 B / +27.733% vs 0.2.2,
  budget ≤ 700,000 B, headroom 31,614 B).

## Host tool: `rosebutton-dualsense-bridge`

Standalone Node 24 ESM, zero runtime npm dependencies:

```sh
node tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs --help
```

| Command | Purpose |
|---|---|
| `parse-input <hex\|@file> [--calibration <hex\|@file>] [--json]` | decode USB/BT/simple input wires + physics window |
| `spatial --input <file\|@hex> [--calibration <file>] [--window-ms N] [--json]` | `rb_spatial` snapshot + extensions (same parity as Kotlin) |
| `parse-output <hex> [--json]` | decode an output frame (48–63 B USB or 78 B BT) into force interpretations |
| `command "<line>" [--json] [--send --device PATH]` | strict bridge command → USB/BT frames; optionally write to a Sony hidraw node |
| `profile check <toml> [--json]` | parse/validate an omegag-style Android profile |
| `serve [--port 5189] [--host 127.0.0.1] [--device auto\|PATH] [--fixture FILE] [--token-file PATH] [--profile <toml>] [--calibration …]` | loopback HTTP + SSE bridge (`/health`, `/state`, `/components`, `/command`, `/frame`, `/calibration`, `/correlation`, `/stream`) |
| `measure correlate --left N --right N --cycles N --on-ms N --off-ms N [--audio <media>] [--reports <hexfile>] [--simulate] [--device auto\|PATH] [--json]` | rumble schedule vs motion and stereo audio correlation report (`rosebutton.correlation.v1`) |
| `aft status [--json]` | AFT health/state |

Examples:

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
BIN=tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs
node "$BIN" parse-input @fixtures/rest.hex --calibration @fixtures/calibration.hex --json
node "$BIN" spatial --input @fixtures/rest.hex --json
node "$BIN" command "rumble 200 120 100" --json
node "$BIN" measure correlate --simulate --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 --json
node "$BIN" profile check profiles/android.toml --json
node "$BIN" serve --port 5189 --fixture fixtures/rest.hex --device off
```

Fixture goldens: `rest.hex` → pitch `-9.854°`, roll `-0.273°`, rate `249.665 Hz`, `still=true`,
`flat face up`; `pitch-roll-30-45.hex` → `30.002° / 44.998°` `tilted right 45 deg`;
`touch-two.hex` → slot 0 id 3 @ `100,200`, slot 1 id 7 @ `1800,1000`. `fixtures/spatial/`
holds the full 39-fixture golden table and a live 50-report capture
(`fixtures/spatial/live-50.hex` + `live-50.expected.json`).

## Components introduced for the andypip vanilla ROM

The vanilla ROM (`andypip/rom`) boots API 36 with `hw.accelerometer=no`, `hw.gyroscope=no`,
`hw.audioInput=no`, `hw.audioOutput=no`, sensor/microphone features declared unavailable,
`-no-audio`, and no host USB/Bluetooth controller passthrough (`usb.host` feature absent).
Measured on a private instance (`ProbeAndypipRom.md`): no sensors, no soundcards, WebView
133.0.6943.137, owner app uid gets prompt-free Magisk `su`, `10.0.2.2:<port>` and `adb reverse`
both reach host loopback.

| Bridge component (`/components`) | Supplies | Fills the ROM gap |
|---|---|---|
| `motion` | calibrated accelerometer + gyroscope axes, pitch/roll/tilt/still, derived axes (`vertical_g`, `lateral_g`, `fore_aft_g`, `pitch_rate_dps`, `yaw_rate_dps`, `roll_rate_dps`, `motion_energy_g2`, `angular_energy_dps2`), spatial pose + extensions | `android.hardware.sensor.accelerometer` / `gyroscope` absent; `sensorservice` has no sensors |
| `force` | rumble motors (classic v1/v2), adaptive trigger effects, haptic power, lightbar, player LEDs, audio path/volumes/preamp, mic mute/toggle, stop-all | No physical vibrator path / DualSense output surface |
| `audio` | stereo channels treated as derived motion axes (`left_rms`, `right_rms`, `mid_rms`, `side_rms`), parsed through AFT (`aft extract` + strict WAV/ffmpeg decode) | `hw.audioOutput=no`, no ALSA soundcards, `-no-audio` |
| `touchpad` | DualSense touchpad surface: two 1920×1080 contact slots, physical click, omegag pointer motion | No gamepad/touchpad device; guest only has touch + keyboard |
| `commands` | strict bridge command grammar (`rumble`, `trigger`, `lightbar`, `player-leds`, `haptic-power`, `audio`, `mic toggle` / `mute` / `unmute`, `stop-all`) | Deterministic command parsing for guest tools |
| `profile` | omegag-referenced Android shortcut profile (3 profiles, 21 controls + `_long`, touchpad/stick/scroll/gyro tables) resolved to Android `input` commands or bridge commands | Maps DualSense inputs to Android commands/inputs without omegad/ds4cc on the guest |

**Transport on the emulator**: the guest has no USB/Bluetooth passthrough, so live DualSense
data comes from the host tool over loopback — either push from the host through
`adb forward tcp:5190 tcp:5190` (`POST /frame`, `/command`, `/calibration`, `/correlation`), or
call `RosebuttonNative.syncHost("http://10.0.2.2:5189")` to pull the host bridge's `/state`.
`syncHost(url?)` falls back to the configured `hostRelay.url` when the argument is empty and
sends the stored `hostRelay.token` as `Authorization: Bearer …` only to the configured relay
origin (never to an arbitrary URL).
On a real Android device with USB OTG the APK's `UsbManager` path (`054c:0ce6`/`0df2`) can read
interrupt IN, GET_REPORT `0x05`, and write output report `0x02`. Fixture replay
(`feedFrame`/`POST /frame`) drives the same parser and UI without hardware.

## Studio: OpenDesign image generation, parsing, self-improvement and settings

The `studio` tab is native-first: its CSP is `connect-src 'none'`, and every catalog, generation,
secret, history and probe operation goes through `window.RosebuttonNative`.

### OpenDesign / AMR image generation

- **Catalog**: bundled studio catalog (`web/studio/models.json` and
  `app/src/main/assets/studio/models.json`): `schemaVersion` 2, `catalogVersion`
  `44110efe562c18a1dbb11f9e3a6e188ed31930c42282022af9fdecb6e9e8ffe5`, `generatedAt`
  `2026-12-19T00:21:52Z`, **28 entitled models across 8 kinds** (image 10, video 10,
  audio_speech 2, 3d_generations 2, audio_generations 1, audio_music 1, audio_sound_effects 1,
  world_generations 1). (`a6e3175…` / 11 image models is the
  `fixtures/opendesign/models.json` test fixture only, not a bundled asset.) Live refresh:
  anonymous `GET https://amr-api.open-design.ai/api/v1/public/media/catalog` (public catalog);
  the configured `openDesign.baseUrl` (default `https://amr-link.open-design.ai/api/v1/media`)
  is used for entitled catalog, dry-run, submit and probes. Model ids containing dots (e.g.
  `gpt-image-2.6-flare`, `seedream-5.0-flash`) are handled as opaque ids.
- **Free dry-run**: schema/pair validation (`aspect_ratio`/`resolution` exact pairs,
  `output_format` png/jpeg/webp; gif/svg rejected), estimated price display, no submission or
  network spend.
- **Paid submit**: requires the explicit confirmation checkbox; one POST with a fresh
  `Idempotency-Key`, no automatic replay; poll status with backoff; signed asset download with no
  `Authorization`; asset verified by magic/dimensions/sha256; stored app-privately with a
  `rosebutton.generated.image.v1` sidecar; served only at same-origin
  `/opendesign/generated/<id>`; Save/Share via MediaStore/share intent; "Parse in xxt" hands the
  generated image to `rosebuttonxxt` for all-43-notation sampling.
- **Settings (`GET /settings`)**: sanitized non-secret fields (`openDesign.baseUrl`,
  `openDesign.model`, `openDesign.hasApiKey`, `hostRelay.url`, `hostRelay.hasToken`,
  `localModel.url`, `probeTimeoutMs`). `saveSettings` accepts write-only secrets encrypted with
  Android Keystore AES-256-GCM; `E_SECRET_STORE` fails closed if the keystore is unavailable.
- **Service probes (`GET /services`)**: free bounded checks for OpenDesign catalog, public
  catalog (anonymous), host relay `/health` (JSON object required), local model `/health`,
  and the loopback bridge. No paid calls, no redirects into authenticated hosts, sanitized
  errors, and no secret/signed-URL echo.
- **Inspect images**: PNG/JPEG/WebP decode into cached RGBA, 43 rosebuttonxxt notation rows,
  top-8 palette, 3×3 region means, copy/save, generated-image list handoff, and a per-image
  metadata panel backed by `openDesignImageMeta(id)` (id, sha256, dimensions, bytes, sidecar).

### Guarded recursive self-improvement

`web/self-improve/engine.mjs` is a single zero-import ESM module with no dynamic eval and no
network. It evaluates frozen parser strategies against the injected rosebuttonxxt color core
and optional pixel fixtures:

- `color-memo-v1`: value-keyed parse/format memo that clones colors and all 43 rows.
- `pixel-cache-v1`: decodes the RGBA buffer once and samples bounds-checked pixels.
- `pixel-slice-v1`: validates the base64 RGBA buffer length once and lazily decodes only the
  base64 quanta covering each requested pixel, caching the four RGBA bytes per coordinate
  and returning copies (mutation-safe).
- `pixel-sextet-v1`: direct 128-entry base64 sextet table decoding of the two quanta a pixel
  touches plus a fixed 1024-slot typed-array cache (no Map / per-entry arrays), returning
  fresh copies. Default runs evaluate colour → pixel-cache → pixel-slice → pixel-sextet
  (`rounds: 4`; `rounds: 2`/`3` keep the earlier sequences for backward compatibility).

Guards compare canonical JSON (rejecting NaN/Infinity/-0/undefined/accessors/holes/cycles) and
SHA-256/fingerprint outputs, test mutation safety and input mutation, run timed interleaved
blocks, and keep a candidate only if every guard passes and it beats baseline by 5%. Failures
revert; malformed options/history/clocks fail closed. History is persisted through native
storage (`saveSelfImproveHistory`/`selfImproveHistory`).

### Spatial from the DualSense

`/spatial` returns `{ok:true,text,spatial}` (or `{ok:false,code:"E_NO_DATA",...}` before usable
IMU frames arrive). `spatial` is the exact `rb_spatial` snapshot for the current window:
`window_ms`, `transport`, `rate_hz`, `reports`, `pose` (`pitch_deg`, `roll_deg`, `tilt`), `nav`,
`sticks`, `dpad`, `touches`, plus JSON-only `extensions` (`tilt_from_flat_deg`,
`yaw_delta_deg`, `orientation_quaternion`, `motion_magnitude_g`, `rotation_magnitude_dps`).
`RosebuttonNative.spatial()` / `spatialWindow(ms)` return the same JSON envelope, whose `text`
field is the bounded one-line `rb_spatial` format (there is no `/spatial.text` route). Simple BT
reports lacking IMU are excluded from windows; a live USB capture verified 250 reports at
250.1 Hz against the host reference.

## Android bridge API

`window.RosebuttonNative` (all methods return JSON strings; canonical inventory **45
`@JavascriptInterface` annotations -> 43 unique JS names**, 43 -> 41 in 0.3.1, because `openDesignTaskStatus` and
`openDesignNormalizeMedia` have overloads and round 4 adds `openDesignStageReference`):
`status`, `state`, `components`, `command`, `feedFrame`, `calibration`, `correlation`,
`setCorrelation`, `loadProfile`, `profileText`, `resetProfile`, `profile`, `press`, `measureDemo`, `syncHost`, `spatial`,
`spatialWindow`, `settings`, `saveSettings`, `openDesignCatalog`, `openDesignDryRun`,
`openDesignSubmit`, `openDesignTaskStatus`, `openDesignImageList`, `openDesignImageMeta`,
`openDesignExportImage`, `openDesignOpenExternal`, `probeServices`, `selfImproveHistory`,
`saveSelfImproveHistory`, `irStatus`, `irTransmit`, `directionPlatforms`, `directionPlan`,
`directionSpatial`, `openDesignMediaList`, `openDesignMediaMeta`,
`openDesignExportMedia`, `openDesignMediaVerify`, `openDesignNormalizeMedia`,
`openDesignBudget`, `openDesignSaveBudget`, and round-4 `openDesignStageReference`.

Loopback HTTP on `127.0.0.1:5190` (started with the app; `INTERNET` permission):

| Method/path | Body / result |
|---|---|
| `GET /health` | app/bridge status, hardware/usb/calibration/loopback availability |
| `GET /state` | `rosebutton.bridge.v1` state: input, physics, spatial, force, touchpad, components, profile, correlation, host_state |
| `GET /components` | six introduced components with `provides`/`replaces`/`available` |
| `GET /profile` | active profile summary + mappings |
| `GET /correlation`, `POST /correlation` | latest `rosebutton.correlation.v1` report |
| `GET /spatial` | `{ok:true,text,spatial}` envelope (`rb_spatial` snapshot + extensions, or `E_NO_DATA`); `?window_ms=N` selects the window (400 `E_ARGUMENT` on invalid) |
| `GET /settings` | sanitized settings (never secrets) |
| `GET /services` | free service probe report |
| `GET /openDesign/catalog` | bundled public catalog metadata/snapshot |
| `GET /self-improve` | `{ok, history}` persisted bounded self-improvement history |
| `POST /command` | text/plain or JSON `{command}` bridge command |
| `POST /frame` | hex line or JSON `{reportId,payload(hex),vendorId?,productId?}` |
| `POST /calibration` | feature `0x05` hex (41/40 B) |
| `POST /press` | JSON `{control,event,duration_ms}` resolves the press and **executes** the resolved action (Android `input` / bridge command / profile switch) — not a dry run |
| `GET /direction/platforms` | read-only 6-platform direction target catalog |
| `GET /direction/plan?platform=&role=` | read-only direction plan projection |
| `GET /media/list` | read-only media library list |
| `GET /media/meta?id=` | read-only media metadata |
| `POST /spatial`, `/settings`, `/services`, `/openDesign/catalog`, `/self-improve`, `/direction/platforms`, `/direction/plan`, `/media/list`, `/media/meta` | `405 E_METHOD` (GET-only routes) |
| `GET /ir/status` | IR capability status `{ok,available,hasFeature,hasService,hasEmitter,carrierRanges:[{min,max}],reason}` (strict Origin); no IR hardware → `available:false` with explicit `reason`, never a throw |
| `POST /ir/transmit` | JSON `{segments:number[],carrierHz:number}` only (`application/json`, unknown fields rejected); non-empty odd-length positive-µs pattern ≤ 2,000,000 µs; unavailable/unsupported/out-of-range → structured `{ok:false,code,message}`; success is `{ok:true,completion:"call-returned",evidence:{scope:"transmit-operation",remoteEffect:"unknown",deviceStateConfirmed:false,applianceResponseObserved:false}}` (strict Origin) |

Round-4 loopback hardening (implemented in 0.3.1): every request must carry exactly one
loopback `Host` header (`127.0.0.1[:port]`, `localhost[:port]`, `[::1][:port]`; otherwise 403
`E_HOST`). State-changing POSTs (`/command`, `/frame`, `/calibration`, `/correlation`,
`/press`) require an allowlisted Origin (absent, `https://appassets.androidplatform.net`, or
loopback `http://127.0.0.1`/`localhost`; otherwise 403 `E_ORIGIN`) and JSON Content-Type
(`application/json`; otherwise 415 `E_CONTENT_TYPE`). GET `/settings` and `/services` echo
only allowlisted Origins with `Vary: Origin` (no wildcard `*`); other legacy GET routes stay
loopback-only and unauthenticated (with wildcard `ACAO` for local tooling) because there is
no bearer auth on the loopback API. Protocol routes (`/clock`, `/events`, `/tmux/dictionary`)
and IR routes use the strict Origin allowlist — no Origin, `https://appassets.androidplatform.net`,
or loopback `http://127.0.0.1`/`localhost` — echoed with `Vary: Origin`,
`Access-Control-Allow-Headers: Authorization, Content-Type`,
`Access-Control-Allow-Private-Network: true`; other Origins get 403 without ACAO; `/ir/transmit`
requires `application/json` (415 `E_CONTENT_TYPE` otherwise):

| Method/path | Body / result |
|---|---|
| `GET /clock` | `{monoUs,realtimeUs,evdevClock:"mono",monotonicSource,realtimeSource}` for the rosebutton live-model client |
| `GET /events?session=…&token=…` | SSE stream (`text/event-stream`, `retry: 2000`, `event: observation`, `id: <obsId>`, 15 s keepalive); DualSense frame diffs become `rosebutton.observation/1` `native-tap` events; invalid/missing session → 400; each subscriber has its own thread/queue |
| `GET /tmux/dictionary` | valid `TmuxRaw` shape with a non-empty comment-only `listKeys` (no fabricated bindings); page keeps its fixture dictionary |

Generated images are served by the WebView asset server under the same origin at
`/opendesign/generated/<uuid>` with ID/path validation and traversal guards; the loopback bridge
does not expose stored images. The WebView origin `https://appassets.androidplatform.net`
serves all bundled pages with explicit MIME types (including woff2 and webmanifest).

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

**Measured live (2026-12-16, USB DualSense on `/dev/hidraw12`)**: `measure correlate --device
auto --left 140 --right 90 --cycles 2 --on-ms 250 --off-ms 350` captured 501 reports / 501 IMU
samples at 250 Hz. `accel_variance_g2` correlated with rumble at **r=0.8675** (lag 100 ms, pulse
mean 0.02395 vs baseline 0.01676); `gyro_magnitude_dps` r=0.422 (lag 90 ms); pitch/roll and
magnitude correlation were weak over this short two-cycle window. `audio.via="none"` in that
run (no audio capture passed). Earlier BT-only attempts (`BC:C7:46:34:C5:66` not connected,
`Host is down (112)`) remain hardware-unverified for BT output framing. AFT (`0.1.0`) behaviors
are documented from measured runs: `aft extract` may re-encode to `.opus` even on exit 0
(stdout carries the actual path), `aft start --no-move`/`status`/`stop` work headless
(`AFT_NOTIFY=0`), and `aft_mic` capture has ~0.25–0.3 s start offset and −5.06 dB attenuation
(use normalized correlation).

## APK build, tests and release packaging

Requirements: JDK 21, Android SDK platform 36 + build-tools 36.0.0 (e.g.
`/home/vgpnk/Android/Sdk`), Node 24 from fnm for the host tool/tests. The Gradle 9.9.4 wrapper
and AGP 9.5.2 (built-in Kotlin 2.2.10) are cached on this host; offline builds work.
`gradle.properties` keeps builds conservative (768 MB heap, no daemon, one worker, in-process
Kotlin). `tools/sync-assets.mjs` additionally needs python3 with fontTools (+ brotli) and the
sibling `rosebutton` checkout's `node_modules` (vite, typescript, rolldown).

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
export ANDROID_HOME=/home/vgpnk/Android/Sdk
./gradlew :app:testDebugUnitTest :app:assembleDebug --console=plain
# Debug APK: app/build/outputs/apk/debug/app-debug.apk
```

Refresh bundled assets from the sibling checkouts (rebuilds rosebutton fresh in scratch, never
writes into `/home/vgpnk/Projects/rosebutton`):

```sh
node tools/sync-assets.mjs          # copy/rebuild into app/src/main/assets/
node tools/sync-assets.mjs --check  # fails on drift/extra files
```

Signed release packaging (`docs/RELEASE.md` has full setup, rotation and failure behavior):

```sh
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk
node tools/package-release.mjs --init-key   # one-time, writes ~/.config/rosebuttonapk/ (0700/0600)
export ROSEBUTTON_KEYSTORE_PROPERTIES="$HOME/.config/rosebuttonapk/keystore.properties"
node tools/package-release.mjs              # builds the current release (0.3.1 / versionCode 6 after L6 updates Gradle), zipalign/apksigner/aapt2/budget/permission checks, writes dist/
```

Install on an andypip vanilla ROM instance without touching the shared adb server (5037):

```sh
cd /home/vgpnk/Projects/andypip/rom
export ANDYPIP_STATE=/fast/scratch/rbx-r4/tmp/state \
       ANDYPIP_INSTANCE=rosebuttonapk ANDYPIP_PORT=5730 ANDYPIP_ADB_PORT=15730
./bin/andypip-rom run
./bin/andypip-rom adb install -r /home/vgpnk/Projects/rosebuttonapk/dist/rosebuttonapk-0.3.1-release.apk   # 0.3.0 previous: dist/rosebuttonapk-0.3.0-release.apk
./bin/andypip-rom shell am start -W -n dev.rosebutton.apk/.MainActivity
./bin/andypip-rom adb forward tcp:5190 tcp:5190
curl -s http://127.0.0.1:5190/health
./bin/andypip-rom stop
```

## Verification

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk ANDROID_HOME=/home/vgpnk/Android/Sdk
export TMPDIR=/fast/scratch/rbx-r4/tmp
# defaults: RB_ROSEBUTTON_DIR=/home/vgpnk/Projects/rosebutton (node_modules present), RBAPK_TMP=/fast/scratch/rbx-r4/tmp
export ROSEBUTTON_KEYSTORE_PROPERTIES="$HOME/.config/rosebuttonapk/keystore.properties"
node tools/sync-assets.mjs       # round-4: strips sourceMappingURL + safe CSS/HTML comments; resync after L3 web changes
node tools/package-release.mjs   # round-4 release build (0.3.1/versionCode 6); evidence root /fast/scratch/rbx-r4/
REQUIRE_RELEASE=1 node tools/verify/verify-host.mjs --evidence /fast/scratch/rbx-r4/evidence/host-verify.json
node tools/verify/verify-assets.mjs --evidence /fast/scratch/rbx-r4/evidence/assets-verify.json
node tools/verify/verify-xxt-browser.mjs --evidence /fast/scratch/rbx-r4/evidence/xxt-browser-verify.json   # r3 21/21 evidence survives at /fast/scratch/rbx-r3/probe/R05ApkVerifyHarness/out/xxt-browser-verify.json
REQUIRE_RELEASE=1 \
  bash tools/verify/verify-emulator.sh --apk dist/rosebuttonapk-0.3.1-release.apk --label r21 \
    --port 5760 --adb-port 15760 --bridge-port 5290 --relay-port 5289
# Disk-constrained hosts: export ANDYPIP_DATA_IMAGE=<sparse 2 GiB ext4 userdata image>
# (the harness passes `-data` to andypip-rom run; emulator ignores disk.dataPartition.size=2G
# and otherwise demands ~7.4 GB free on /fast).
```

Measured on merged `main` (2026-12-20, round-4 / 0.3.1 release, 668,386 B, sha256
`0328dfae…9fff22`):

| Gate | Result |
|---|---|
| Release artifact | 0.3.1 (versionCode 6), **668,386 B** (budget ≤ 700,000 B; headroom 31,614 B; delta **+145,117 B / +27.733%** vs 0.2.2 523,269 B), sha256 `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, 63 ZIP entries, 0 `lib/`, permissions `INTERNET` + `TRANSMIT_IR`, v3 signature (`v1=false v2=false v3=true`), `zipalign -P 16`, minSdk 29 / targetSdk 36, `debuggable=false`; built reproducibly from `main` (same sha256 as the L6 build) |
| `verify-host.mjs` (`REQUIRE_RELEASE=1`, merged `main`) | **30 PASS / 0 FAIL / 0 SKIP** (`/fast/scratch/rbx-r4/integration/host-verify-final.json`): bridge 130 tests, self-improve 61 tests, selftest **21/21** with bwrap isolation (`--require-isolation`), profile check ok, `sync-assets --check` clean, Gradle 34 suites / **325 tests**, fixtures 40 files / CLI 7 / spatial 39/39, image 13/13, assets 17/17, xxt browser 21/21, spatial-direction 15/15, `directionCatalog`, `mediaMockMatrix` (28/28), `imageEditsDryRun`, `signedUploadLoopback`, `mediaParity`, and all release checks |
| Live andypip guest (`emulator-5590`, 0.3.1 installed over 0.3.0) | **20/20 interaction steps PASS** (`/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json` + screenshots/XML): sha256 match, rosebutton bridge connect via More panel, xxt colors, studio catalog refresh/default model, studio self-improve kept=3, direction nav/plan/spatial touch, image-edit dry-run with staged reference, direction self-improve native history rows=15, DualSense replay/no-hardware snapshot, bridge command/press `enter`/correlation/settings reload |
| Isolated emulator gate (`verify-emulator.sh --label r21`, 0.3.1) | `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` — see `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` (0 FAIL expected; parent confirms exact counts). Prior r16 was 88 PASS / 1 FAIL / 1 SKIP where the only FAIL was `spatialReplay` replay-cadence (fixed in `8a7293e`/`88318c1`); `bridgeUiSpatial`/`uiDump`/`stateSpatialMatch` timing fixes landed in `1e91cb9`/`c4a2792`. `liveDualsense` SKIP is expected without hardware; replay is covered by `spatialReplay` |
| `bridgeUiPress` fix | Root cause: injected Enter from `android:key:enter` re-activated the focused `press-run` button, producing a duplicate release with null action; fixed in `web/bridge/bridge.js` `blurActiveElement()` before native actions (commit `4545651`). The gate stays strict and now passes (`bridgeUiPress` PASS on live andypip; r21 `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`) |
| Round-4 profile/gate slice (merged) | Profile parity across checker/host/Kotlin; `verify-image` 13, `verify-assets` 17, `verify-xxt-browser` 21, `verify-direction-media` 5, host gate 30; `sync-assets --check` clean at **52 files / 1,124,566 B** |

Measured on the merged 0.3.0 tree (2026-12-18, historical baseline, siblings ytchan
`fc168286…` and the prepared rosebutton-sync scratch toolchain) and signed 0.3.0 release APK
(652,390 B, sha256 `c2c5b774…5199d`):

| Gate | Result |
|---|---|
| `tools/dualsense-bridge` `node --test` | 107 tests, 107 pass (adds `spatial-direction` 10 tests) |
| `tools/selfimprove` `node --test` | 48 tests, 48 pass (adds cover-grid/palette-extract coverage) |
| Self-improve adversarial self-test | 20/20 checks pass (`run.mjs --selftest --out <dir>`, exit 0; round-4 `--out` is required) |
| `tools/sync-assets.mjs --check` | clean, 52 files / 1,106,173 bytes (direction page + all-kind catalog synced) |
| `./gradlew :app:testDebugUnitTest` | 252 tests, 0 failures, 0 errors, 0 skipped (32 suites) |
| `verify-host.mjs` (`REQUIRE_RELEASE=1`, signed 0.3.0 APK) | PASS **26/26** incl. signature v3, zipalign, badging, sync/assets, spatial 39/39, spatial-direction 10/10, image offline 12/12, `directionCatalog`, `mediaMockMatrix` (28 dry-runs / 8 kinds, loopback POSTs=2, pre-submit ledger), `mediaParity` (7 fixtures / 46 overlapping checks), release size 652,390 ≤ 700,000 B, 0 `lib/` entries, exact permissions (`host-release.json`) |
| `verify-direction-media.mjs` (called by host gate) | 3/3 PASS: 6-platform catalog vs live ytchan + sync `--check`; mock AMR full matrix dry-run 28 models/8 kinds + budget refusal + pre-submit ledger/outcome_unknown stop gate; portable vs host `media verify` parity 7 real fixtures/46 overlapping checks |
| `verify-assets.mjs` | PASS **17/17** (direction page CSP/native markers, offline graph, duplicate-file check, external URL scan, 30 JS syntax, 45 routes, traversal) |
| `verify-image.mjs` (offline) | 12/12 pass (PNG strict fixture/negative decode, color + straight-alpha xxt parity, synthetic tolerance, mock AMR contract, JPEG/WebP header contracts, generated asset sidecar, studio inspector parity, secret scan; optional live-free mode adds 1 SKIP/13 when credentials are set) |
| `verify-xxt-browser.mjs` (headless Chromium, synced assets) | 21/21 pass (sample default pixel, file inputs incl. straight-alpha/palette/16-bit, handoff straight-alpha paths, fallback/cleanup) |
| Round-4 L5 slice (merged into 0.3.1) | Profile parity aligned across checker/host/Kotlin (`long_press_ms` 0..600000, sparse tables/defaults, lightbar defaults, sensitivity bounds, bare keys, macro aliases, leading-zero keycodes rejected, CR/LF/NUL rejected in Kotlin, `--resolve` commands for line/launcher Enter/repeat/macro/seq): `profile-check --json` ok, profiles tests **20/20**, bridge profile tests **11/11**, Gradle ProfileTest 17/17 / ForceCommandTest 9/9. Gates: `verify-image.mjs` **13/13**, `verify-assets.mjs` **17/17**, `verify-xxt-browser.mjs` **21/21**, `verify-direction-media.mjs` **5/5** (`imageEditsDryRun`, `signedUploadLoopback`), `verify-host.mjs` **30 checks** (selftest `--require-isolation`), `sync-assets --check` clean at 52 files / 1,124,566 B. |
| Release artifact | 0.3.0 (versionCode 5), 652,390 B, sha256 `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`, 63 ZIP entries, 0 `lib/`, permissions INTERNET+TRANSMIT_IR, v3 signature, zipalign -P 16, debuggable=false; delta +129,121 B (+24.676%) vs corrected 0.2.2 baseline 523,269 B |
| `verify-emulator.sh` (0.3.0 release APK, isolated andypip, `--label r10`, `ANDYPIP_MEM=1536`, `ANDYPIP_GPU=swiftshader_indirect`) | **78 PASS / 1 FAIL / 1 SKIP** (`/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json`): install/launch, 4 tabs, HTTP/bridge/command/press/spatial/settings/catalog/self-improve, studio settings/probe/external allowlist, mock generation + MediaStore export + xxt handoff/colors/pixel, inspector/meta/self-improve, bridge spatial/command/correlation/host sync (unauth/token/mismatch), direction page nav/plan/spatial, mock AMR 8-kind dry-run matrix, budget refusal (no POST/ledger change), portable verify vs host parity, MediaStore export + host parity, app alive, no crashes/secrets. FAIL `bridgeUiPress`: measured detail `arm=0 release=0 action=0`, `press-release.xml` ENOENT (the harness release selection/click never produced the UI dump; INFERENCE root cause is legacy harness arm/release/scroll mechanics; HTTP `pressDown`/`postPress` and unit/host press resolution PASS). SKIP `liveDualsense` (no controller attached) |
| Historical baseline (0.2.2, corrected) | 523,269 B sha256 `134907751c10a5d66bc6528a3812f291198da2b7363494660eb00b463fb24f14`, 47 assets / 958,021 B; stale docs said 498,629 B / 884,411 B / `1857da3d…48e53` |
| Historical 0.2.2 host gate | 19/19 PASS; bridge 97/97, self-improve 40/40, selftest 18/18, image 12/12, Gradle 18 suites / 145 tests, spatial 39/39; `verify-assets` 13/13; `verify-xxt-browser` 21/21 |
| Historical 0.2.2 emulator gate | 65 PASS / 3 FAIL / 4 SKIP (three harness-level failures since addressed in the 0.3.0 harness) |
| Historical measured rows below (rounds 2–5) | retained as historical prose; 0.2.2 baseline numbers corrected to 523,269 B / 958,021 B where they previously repeated the stale 498,629 B / 884,411 B values |

Historical measured rows (rounds 2–5):

| Gate | Result |
|---|---|
| `tools/dualsense-bridge` `node --test` | 97 tests, 97 pass (round 5 adds zero-tick/TTL/calibration-input state tests and CLI spatial `--window-ms` filter parity) |
| `tools/selfimprove` `node --test` | 40 tests, 40 pass (round 5 adds JPEG/WebP and hardened primitive/sandbox cases) |
| Self-improve adversarial self-test | 18/18 checks pass (fails closed on tamper/clock/metric/history cases) |
| Host self-improve driver (`run.mjs --require-isolation`, bwrap) | Round-4 measured: ok, kept=4, guardFailures=0: color, pixel-cache, pixel-slice and pixel-sextet rounds kept (microsecond timings vary with host load; selftest re-run 18/18 in round 5) |
| `profiles/test/profile-check.test.mjs` | 20 pass; profile checker ok, 3 profiles, 21 buttons each, 0 warnings |
| `tools/sync-assets.mjs --check` | clean, 47 files / 958,021 bytes (corrected 0.2.2 baseline) |
| `./gradlew :app:testDebugUnitTest` | 145 tests, 0 failures (18 suites) |
| `verify-host.mjs` (`REQUIRE_RELEASE=1`, signed 0.2.2 APK) | PASS **19/19** incl. signature v3, zipalign, badging, sync/assets, spatial 39/39, image offline 12/12 (`host-release.json`) |
| `verify-assets.mjs` | PASS **13/13** (offline graph, duplicate-file check, external URL scan, 28 JS syntax, 40 routes, traversal) |
| `verify-image.mjs` (offline) | 12/12 pass (PNG strict fixture/negative decode, color + straight-alpha xxt parity, synthetic tolerance, mock AMR contract, JPEG/WebP header contracts, generated asset sidecar, studio inspector parity, secret scan; optional live-free mode adds 1 SKIP/13 when credentials are set) |
| `verify-xxt-browser.mjs` (headless Chromium, synced assets) | 21/21 pass (sample default pixel, file inputs incl. straight-alpha/palette/16-bit, handoff straight-alpha paths, fallback/cleanup) |
| `verify-emulator.sh` on release APK (`RBAPK_LIVE_DUAL=1`, round 2, prior APK) | **PASS 50/50** — install, launch, 24 HTTP/command/frame/press/spatial/settings/services/catalog/self-improve checks, 4 tabs + studio DOM markers (316 nodes) + scroll, no crashes, secret scan, live read-only DualSense relay **250 reports @ 250.1 Hz `/spatial` matches reference**, clean stop/ports |
| `verify-emulator.sh` on round-3 release APK (`--no-live`, `ANDYPIP_GPU=swiftshader_indirect`) | **PASS 49/49 + 1 SKIP** (live DualSense skipped: no controller attached) — install, launch, HTTP/command/frame/press/spatial/settings/services/catalog/self-improve, 4 tabs with screenshots + studio scroll/DOM (316 nodes), no crashes, secret scan, clean stop/ports. Host GPU was fully occupied (`nvidia-smi`: 11.5 GiB/12.2 GiB), so `-gpu host` produced all-black screenshots; `ANDYPIP_GPU=swiftshader_indirect` renders correctly |
| Spatial fixture parity | Kotlin 39/39 and host CLI 39/39 match golden text + base snapshot (tol 1e-9); extensions JSON present |
| Live DualSense rumble↔motion | `source=live`, 501 reports; `accel_variance_g2` r=0.8675 @ 100 ms lag; gyro magnitude r=0.422 @ 90 ms |
| Live DualSense spatial relay (release APK, TV instance) | 249–250 reports forwarded, 250.1–250.3 Hz, `/spatial` matches reference |
| APK studio image e2e (debug WebView CDP, loopback mock AMR) | settings saved with encrypted key (`hasApiKey=true`), `probeServices` openDesign ok, catalog refresh (`catalog: public`, 11 models), free dry-run ok ($0.008704 estimate), confirmed submit with `Idempotency-Key` + poll 2 + asset GET **without** Authorization, preview loaded same-origin `/opendesign/generated/<id>` 1024×1024, sidecar sha256 matches real `red-square.png` `af7b3064…`, xxt handoff sampled `#f50203` across 43 notations |
| APK studio self-improvement e2e (debug WebView CDP, round 2) | adversarial self-test passed; UI run kept=2 (color 8.700→2.200 ms 3.955×; pixel 9.200→0.300 ms), guardFailures=0, history persisted in native storage |
| Round-3 self-improve extension (host, merged tree) | `gen-golden --check` digest `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35` (77-text corpus); `--selftest` 17/17; `--require-isolation` kept=3; `good-memo.mjs` kept=3 (color 5.304→1.693 ms 3.13×); `bad-cache.mjs` exit 1 `E_GUARD` (color rejected, both pixel rounds kept); `verify-assets` 12/12; `verify-image` 8/8; Gradle unit tests 120/120; `verify-host REQUIRE_RELEASE=1` 19/19 |
| Round-4 merged tree (0.2.1 release APK, 829,385 B, sha256 `ad3a2854…9a5dc6a`) | assets 48 files / 1,295,942 bytes; `verify-assets` 13/13; `verify-image` 9/9; `sync-assets --check` clean; Gradle 18 suites / 136 tests; `tools/selfimprove` 39/39; `gen-golden --check` digest unchanged; `--require-isolation` 7/7 runs kept=4 (sextet/slice median ratio 0.838); `verify-host REQUIRE_RELEASE=1` 19/19 (`r4/evidence/host-verify-021d.json`); extended emulator gate on the 0.2.1 APK (`ANDYPIP_GPU=swiftshader`, isolated instance): **62 PASS / 5 FAIL / 4 SKIP** — all baseline checks pass; the five failures are the new live-UI automation checks (`studioProbeServices` intermittent, `studioGenerateMock`, `xxtColorFormats`, `bridgeUiPress`) plus `studioSelfImprove` whose timestamp validator was fixed in `2dd9bdc` after that run |
| Round-5 merged tree (0.2.2 release APK, **523,269 B**, sha256 `13490775…4f14`, merged `main` `5157ceb`) | assets 47 files / **958,021 bytes** (`sync-assets --check` clean; rosebutton `71246b1`, rosebuttonxxt `4536d54`); APK entry breakdown: `classes.dex` 153,790 B Defl (raw 318,296; post-tag fixes included), text fonts 82,120 B raw (was 184,868), kotlin builtins removed (0 entries / 0 `Lkotlin/*` classes), 58 zip entries; `verify-host REQUIRE_RELEASE=1` **19/19** (`host-release.json`; bridge 97/97, self-improve 40/40, selftest 18/18, image 12/12, Gradle 18 suites / 145 tests, spatial 39/39); `verify-assets` 13/13; `verify-xxt-browser` 21/21; emulator gate: see next row |
| Round-5 emulator gate (0.2.2 release APK, isolated andypip, `ANDYPIP_GPU=swiftshader`, no DualSense) | **65 PASS / 3 FAIL / 4 SKIP** (evidence `/fast/scratch/tower-apk-mission-20261217/evidence/emulator-rose/`): all baseline checks plus `studioSettingsSave`, `studioProbeServices`, `studioExternalAllowlist`, `xxtColorFormats`, `xxtPixelSample`, `studioInspectorLoad`, `studioImageMeta`, `studioSelfImprove`, `bridgeUiSpatial`, `bridgeUiCommand`, `bridgeUiCorrelation`, `bridgeUiHostSyncUnauth` PASS; 3 remaining harness-level FAILs: `studioGenerateMock` (confirm checkbox under the sticky topbar), `bridgeUiPress` (release select vs `press-output` android_command), `bridgeUiHostSyncToken` (cascade after a WebView history return); SKIPs `studioExportSave`/`xxtHandoff`/`bridgeUiHostSyncMismatch` cascade plus `liveDualsense` (no hardware) |
| Real paid AMR image (host `opdomp_image`) | `gpt-image-2.6-flare`, task `mit_yk9cax90thvd4fei58hfsnru`, 828,365 B, 1024×1024, sha256 `af7b30646793e1fd8c3b28a594e2b6480f7a82127dc6793b5f6be1d90e1ba8d1`, sidecar `synthetic=true`; independent PNG decode + xxt sampled `#f60203` center (512,512) / `#f50203` at (256,256) |

Old round-2/round-3/round-5 scratch evidence paths
(`/fast/scratch/tower-apk-mission-20261217/`, `/fast/scratch/tower-rosebutton-mission/`,
`/fast/scratch/rosebuttonapk/evidence/round2/`) have been **removed** and are cited historically
only. Surviving evidence lives under `/fast/scratch/rbx-r3/evidence/` (e.g.
`emulator-verify-r10.json`, `assets-verify.json`, `host-release.json`, `live-dualsense.json`,
`direction-media-verify.json`), `/fast/scratch/rbx-r3/probe/R05ApkVerifyHarness/out/`
(`xxt-browser-verify.json` 21/21), and `/fast/scratch/rbx-r4/baseline/`
(`host-verify.json`, `image-verify.json`, `direction-media-verify.json`). Round-4 evidence is
written under `/fast/scratch/rbx-r4/evidence/`.

## Honest limits

- **Live hardware**: Measured historical facts — 2026-12-16 USB `hidraw12`: 501 reports,
  rumble↔motion correlation r=0.8675 @ 100 ms (`accel_variance_g2`) and gyro r=0.422 @ 90 ms;
  2026-12-19 read-only relay: `/fast/scratch/rbx-r3/evidence/live-dualsense.json` PASS,
  250 reports captured at 250.43 Hz, `/spatial` matches reference. No Sony device is attached
  now (`lsusb` shows none), so `liveDualsense` SKIPs in the isolated emulator gates (r10/r16/r21)
  by design; hardware-free replay is covered by `spatialReplay` (fixture replay, 50..1000 Hz
  sanity band) and the live andypip `directionDualsenseReplay`/no-hardware snapshot steps. Live
  stereo audio through AFT was not captured from the controller (`audio.via="none"` in the live
  correlation); BT output framing and BT hidraw writes remain hardware-unverified.
- **APK image path**: the full Studio UI image-generation e2e (settings → dry-run → submit →
  poll → download → xxt inspect) ran against a loopback mock AMR server in the debug APK via
  WebView CDP; the 0.3.1 release APK passed **20/20 live andypip interaction steps** on
  emulator-5590 (including catalog refresh/default model, image-edit dry-run with staged
  reference, studio self-improve kept=3, direction self-improve native history rows=15, bridge
  press `enter`, settings reload) and `verify-host` **30/30** on merged `main`. The isolated
  emulator gate r21 result is `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (see
  `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`; 0 FAIL expected). Real paid AMR
  generation was verified from the host with `opdomp_image`: task `mit_yk9cax90thvd4fei58hfsnru`,
  828,365 B, 1024x1024, sha256 `af7b3064…`, `synthetic=true` (`red-square.png` is a local
  fixture, not the paid artifact). Round-3/4 live paid calls were blocked by HTTP 402
  `insufficient_balance`; no API key is embedded in the APK and no paid call was made from
  inside the release APK.
- **Emulator vs phone**: the APK is a universal no-native-lib release (minSdk 29/targetSdk 36)
  signed with v3; verification covers the isolated API 36 AOSP WebView image plus the live
  andypip `emulator-5590` guest. Real-phone touch keyboard/MediaStore share-intent flows and
  physical USB-OTG permissions are implemented but not device-tested on a physical arm64 phone.
- **Consumer IR**: the emulator and host have no `android.hardware.consumerir` hardware, so IR
  verification covers validation, no-hardware `available:false` status and structured failures
  only. `ConsumerIrManager.transmit` is synchronous and returns `void`, so a successful bridge
  call reports `completion:"call-returned"` with `remoteEffect:"unknown"` — it never claims an
  appliance responded; real IR emission and LG AC control remain hardware-unverified.
- **Self-improvement scope**: the in-APK engine evaluates six frozen, prepackaged strategy
  variants (`color-memo-v1`, `pixel-cache-v1`, `pixel-slice-v1`, `pixel-sextet-v1`, plus
  `cover-grid-v1`, `palette-extract-v1`) with hard guards, a committed colour golden pin and
  bounded history persisted natively in Studio and Direction; it does not synthesize or `eval`
  arbitrary code. The host driver supports isolated candidate files for bench work (selftest
  **21/21** under bwrap).
- **Loopback press/power**: the loopback HTTP server has no bearer auth on `127.0.0.1:5190`, but
  round-4 hardening requires a loopback `Host` header on every request, an allowlisted Origin and
  JSON `Content-Type` on state-changing POSTs (`/command`, `/frame`, `/calibration`,
  `/correlation`, `/press`), and no wildcard `ACAO` on `/settings`/`/services`. `POST /press`
  executes the resolved action (`su -c input …` on the rooted andypip guest, bridge commands,
  profile switches); legacy GET routes remain reachable from loopback (single-tenant guest).
  Cleartext is restricted to loopback/`10.0.2.2`/`::1`, the bridge does not bind non-loopback
  interfaces, and changing `openDesign.baseUrl`/`hostRelay.url` origins clears stored secrets
  fail-closed.
- **System integration**: the bridge and Studio are app-level surfaces (WebView UI, loopback
  HTTP, JS interface, MediaStore/export); injecting system sensor/audio/vibrator HALs is out of
  scope for this baseline.
- **WebView**: Android WebView has no WebHID/extension APIs; rosebutton reports WebHID
  unavailable and rosebuttonxxt runs its pure core modules in the Android page. The rosebutton
  bundled build is fresh from source `f1ff2641d68f5f124d8e02224e1519897fb41ff1` (`f1ff264`;
  the sibling checkout's `dist` was stale). `rosebuttonxxt` is synced from
  `9b7af430d2d95b9d067286dcbb93a9ded4e2919e` (`9b7af43`; tree-shaken Culori + color-core hot
  paths). Per-bundle provenance tables: `app/src/main/assets/rosebutton/PROVENANCE.md` and
  `app/src/main/assets/rosebuttonxxt/PROVENANCE.md`.
  `tools/sync-assets.mjs` requires python3 + fontTools/brotli and rosebutton's `node_modules`
  (`rolldown` is a Vite dependency; if it moves, sync fails closed with a clear message).
- **Parity coverage**: host JS `BridgeState`/CLI and the APK share zero-timestamp skipping,
  30 s raw-frame expiry, `/state.input` refresh on calibration replay and `--window-ms` sensor
  tick filtering; profile checker/host/Kotlin acceptance and `--resolve` outputs are aligned
  (20/20 + 11/11 JS tests, Kotlin ProfileTest 17/17); spatial 39/39 fixtures and
  spatial-direction 15 tests/24 fixtures + 1500 random cases match across Kotlin/JS/host.
  Residual runtime differences (forbidden `_long` ignored/unmapped by runtime vs rejected by the
  strict checker; missing `[profile_N]` tables filled by runtime vs `E_PROFILE` in checker) are
  documented in `docs/OMEGAG-PROFILE.md` §3/§9.

## References

- `CONTRACT.md` — round-1 byte layouts, command grammar, state/HTTP/JS schemas, profile grammar.
- `docs/CONTRACT-ROUND2.md` — spatial, OpenDesign, self-improvement, settings and release contracts.
- `docs/AXES-ROUND2.md`, `AXES.md` — eurekabutwwkd axes maps and recon findings.
- `docs/RELEASE.md` — signing setup, packaging, verification and rotation.
- `docs/MEASUREMENT.md` — full correlation and AFT procedure, schema, hardware steps.
- `docs/OMEGAG-PROFILE.md` — omegag correspondence, action grammar, full button tables.
- `tools/selfimprove/README.md` — self-improvement engine/driver API, guards and limits.
- `docs/CONTRACT-ROUND3.md` — round-3 implementation contract and corrected release notes.
- `docs/SERVICING.md` — servicing and maintenance contract.
- `docs/SURFACES.md` — surface inventory and behavior reference.
- `docs/SHOWCASE-ROUND4.md` — round-4 feature showcase with evidence links and honest limits.
- `tools/verify/README.md` — verification harness options, outputs, SKIP/FAIL behavior.
- `/fast/scratch/rbx-r3/evidence/` — surviving round-3 evidence (the old
  `/fast/scratch/rosebuttonapk/recon/`, `recon2/` scratch paths were removed).
- `/fast/scratch/rbx-r4/integration/host-verify-final.json`,
  `/fast/scratch/rbx-r4/evidence/live-andypip-031/`, and
  `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` — round-4 final host/live/isolated
  gate evidence.
