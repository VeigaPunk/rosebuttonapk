# Axes map — eurekabutwwkd

Mapped from the user goal + a 24-lane m_flash recon/probe wave (2026-12-16) using the
eurekabutwwkd discipline: inspect real artifacts first, trust one minimal case before
generalizing, give every step a verification gate. Evidence lives in
`/fast/scratch/rosebuttonapk/recon/*.md` (paths below).

## Goal restated

Build an Android APK baseline in this repo that packages the **rosebutton** (input inspector +
DualSense bridge) and **rosebuttonxxt** (fonts & colors) implementations, and ships the
**rosebutton dualsense integration bridge**: a host tool + in-APK native bridge that supplies
the components absent from the andypip vanilla ROM/emulator front (motion axes, force/rumble,
stereo audio, touchpad surface, command parsing, omegag-referenced Android shortcut profile),
parses physics and force-driven interpretations, and measures rumble↔motion/stereo correlation
with AFT (`aft`).

## Axes (mapped from inference, refined by recon)

| # | Axis | Inferred requirement | Recon evidence | Owner slice | Verification gate |
|---:|---|---|---|---|---|
| A1 | **APK packaging & offline WebView surfaces** | One installable APK (`dev.rosebutton.apk`) bundling built rosebutton web app and rosebuttonxxt implementation, running offline on API 29–36 | Dist loads clean in mobile 360x640@1.5 touch viewport with 0 console errors; WebHID/bridge absence degrades gracefully; committed dist is stale (Dec 9) vs source (Dec 16) -> rebuild fresh (`ProbeWebviewCompat.md`, `RosebuttonWeb.md`, `RosebuttonXXT.md`); AGP 9.5.2 + Gradle 9.6.1 builds offline in ~12 s (`ProbeGradleAndroid.md`) | `web-assets` + `android-app` | `./gradlew :app:assembleDebug`, emulator install/launch, 3 tabs load |
| A2 | **DualSense HID input & calibration parity** | USB 0x01 64B, BT 0x31 78B (CRC 0xA1), BT simple 0x01 10B, feature 0x05 calibration; byte-exact parity with rosebutton | Protocol tables and rosebutton decoder/CRC evidence (`DualSenseProtocol.md`, `RosebuttonHid.md`); 40 fixtures + golden expectations (`RosebuttonAgent.md`, `TestVectorsFixtures.md`) | `bridge-tool` (JS) + `android-app` (Kotlin) | Fixture goldens in `node --test` and `:app:testDebugUnitTest` (rest pitch -9.9/roll -0.3, rate 249.665 Hz, pitch-roll-30-45, touch-two, calibration) |
| A3 | **Physics-derived motion axes** | Window stats, calibrated accel/gyro, still, pitch/roll/tilt, derived axes (vertical/lateral/fore-aft, rates, energies) | Exact formulas in rosebutton-agent `measure.ts` and fixture table (`RosebuttonAgent.md`); omegag gyro axis mapping (`OmegaTouchpadMath.md`) | `android-app` + `bridge-tool` | Unit tests on fixtures + synthetic windows; `physics` JSON in state/API |
| A4 | **Force-driven interpretations** | Parse/encode output report 0x02 (USB 48B, BT 78B + CRC 0xA2): rumble motors/valid flags v1/v2, trigger modes 0x21/0x25/0x26/0x01/0x02, lightbar, player LEDs, haptic power, audio path/volumes/preamp, stop-all; interpret outputs | Output block/valid-flag/trigger table + conflicts (`DualSenseProtocol.md`); rosebutton is read-only today so output encoder is new | `bridge-tool` + `android-app` | Unit tests: frame bytes/CRC/round-trip, valid-flag accumulation, strict command errors, interpretation records |
| A5 | **Bridge components for andypip vanilla ROM** | Supply what ROM lacks (`hw.accelerometer=no`, `hw.gyroscope=no`, `hw.audioInput/Output=no`, sensor/mic features off, `-no-audio`, no USB passthrough/BT stack): motion, force, audio/stereo, touchpad, commands, profile — via native loopback HTTP + JS interface + host relay | Exact absent lists + emulator flags (`AndypipVanilla.md`); private adb server 15037 / instance env / adb forward-reverse / 10.0.2.2 / owner-app `su` (`AndypipBridge.md`, `ProbeAndypipRom.md`); host-to-guest transport documented in `CONTRACT.md §4` | `android-app` + `web-assets` | Emulator `GET /health`, `/components`, `/state`, `POST /frame`, `POST /command`, screenshot |
| A6 | **Correlation measurement (rumble vs motion & stereo)** | Send rumble schedule; observe motion axes + stereo audio; windowed envelopes, pulse/baseline means, Pearson r, lag scan, derived-axes cross-correlation; deterministic synthetic fallback | Design + schema (`CorrelationMath.md`, `AudioStereoDerivation.md`); AFT real behavior (`ProbeAftAudio.md`) | `bridge-tool` (authoritative) + Kotlin simulate | `node --test` synthetic (driven r high, off axis low) + stereo WAV via `aft extract`; Kotlin simulate parity |
| A7 | **AFT audio pipeline** | Use `aft` CLI properly: `aft extract` media then strict stereo PCM parse (WAV/RIFF or ffmpeg f32le 48k 2ch); document `aft start --no-move`/`status`/`stop` virtual mic path | Measured: `aft 0.1.0`; extract can re-encode to `.opus` even with rc=0; `aft start/stop` headless works (`AFT_NOTIFY=0`); `aft_mic` capture ~0.25–0.3 s offset and -5.06 dB; no DualSense sink/source while disconnected (`ProbeAftAudio.md`) | `bridge-tool` + `profiles-docs` (docs) | Tests invoke real `aft extract` on generated stereo WAV/opus/m4a and correlate L/R; error mapping |
| A8 | **Touchpad surface & pointer math** | DualSense touchpad 2 slots (1920x1080), click, pointer motion using omegag Linux algorithm (speed EMA, 0.35–1.6× gain, 300–4000 u/s, fractional carry, first-frame/click suppression) + dashboard surface visualizer | Exact formulas/constants/tests from omegag (`OmegaTouchpadMath.md`) | `android-app` + `web-assets` | Unit tests for touchpad math; `/state.touchpad`; dashboard shows contacts |
| A9 | **Shortcut profile mapping (omegag reference)** | omegag-style TOML profile: 21 controls + `_long`, profiles P1–P5, launchers, lightbar/rumble on switch, touchpad/stick_mouse/scroll/gyro tables; Android action grammar (`android:key/keycode/text/tap/swipe/am`, `bridge:`, `rumble:`, `profile:`, `launcher:`, `text:`, `line:`, `mouse:`, `repeat:`, `seq:`, `macro:`, `mic:toggle`) with strict validation and safe execution (`su -c input ...` on andypip, returned command otherwise) | omegag config/mapper/Linux IO/grammar details + tests (`OmegaConfig.md`, `OmegaMapper.md`, `OmegaLinuxIO.md`, `OmegaTouchpadMath.md`, `ShortcutTesting.md`, `OmegaAndroidProfile.md`) | `profiles-docs` (data+checker+docs) + `android-app` + `bridge-tool` (JS parser) | `node tools/profile-check.mjs profiles/android.toml --json`, profile unit tests JS+Kotlin, `/profile` + `/press` on emulator |
| A10 | **Android UI & API surface** | MainActivity tabs (rosebutton, rosebuttonxxt, bridge) + WebView asset server (`https://appassets.androidplatform.net/`), `RosebuttonNative` JS interface, loopback HTTP API 127.0.0.1:5190, optional USB host DualSense path, live host sync | Architecture constraints (`AndroidArchitecture.md`), packaging template (`ProjectPackaging.md`), emulator UI drive recipe (`EmulatorSurfaceProbe.md`) | `android-app` + `web-assets` | Build, emulator ResumedActivity, HTTP probes, screenshot evidence |
| A11 | **Verification & honest evidence** | Reproducible checks at every layer; distinguish measured vs inferred; no DualSense currently attached -> hardware limits explicit | Host hardware probe: paired BT `BC:C7:46:34:C5:66` `Connected: no`, connect fails `Host is down`; no Sony hidraw/usb/evdev (`ProbeHostDualSense.md`). Emulator probe (`ProbeAndypipRom.md`). Toolchain (`ProbeGradleAndroid.md`) | `verify-harness` + parent | `tools/verify/verify-host.mjs`, `verify-emulator.sh`, evidence under `/fast/scratch/rosebuttonapk/evidence/` |

## Empirical facts baked into the design

- **andypip vanilla ROM**: API 36 AOSP `default;x86_64` r02, 1024 MB/2 cores, 540x960@240, headless
  `-no-window -no-audio`, sensors/audio/camera/telephony/Bluetooth features off (`AndypipVanilla.md`,
  `ProbeAndypipRom.md`). Owner app uids have prompt-free `su`; private adb server per instance;
  `input` → `cmd input`; touchscreen exists; host guest has no USB/Bluetooth controller path, so
  live DualSense data arrives via host tool + loopback HTTP (`adb forward` / `10.0.2.2`).
- **Host DualSense**: paired over Bluetooth but not connected; connect fails `Host is down (112)`;
  no Sony 054c:0ce6/0df2 hidraw/evdev/USB node. Live rumble measurement cannot execute on this
  host; fixture replay + deterministic simulation + exact live procedure are the tested path
  (`ProbeHostDualSense.md`).
- **Audio/AFT**: no DualSense audio sink/source on host; AFT 0.1.0 works headless; `aft extract`
  copies or re-encodes (extension may become `.opus`); `aft_mic` path preserves stereo/phase but
  has ~0.25–0.3 s start offset and -5.06 dB attenuation; use ffmpeg pulse input, not parec
  (`ProbeAftAudio.md`).
- **Toolchain**: Gradle 9.6.1 wrapper + AGP 9.5.2 built-in Kotlin 2.2.10 + JDK 21 + SDK 36;
  fully cached for `--offline`; ~12 s debug build (`ProbeGradleAndroid.md`).
- **omegag**: Linux reads evdev nodes (not raw HID), grabs touchpad, injects via uinput; config
  schema/keys/long-press/repeat/macro/touchpad math captured exactly (`Omega*.md`). Android profile
  keeps omegag's table/control/key names and semantics, adds `android:*` actions and renders
  commands through `su -c input ...` or returns them for host execution.
- **rosebutton**: committed dist is stale vs source; rebuild fresh dist into the APK. rosebutton
  decoder is read-only; output encoding is new in this repo. rosebuttonxxt color/font/pixel/render
  modules are pure ESM and run in Chromium/WebView; use them directly in the Android xxt page.
  Fresh Vite build measured 270 ms / 60 modules; `file://` fails for ES modules/fonts so assets
  must be served from `https://appassets.androidplatform.net/` (or local HTTP).
- **Emulator probe (measured 2026-12-16)**: `andypip-rom` API 36 boots in 26.6 s on a private
  instance; features absent: accelerometer, gyroscope, microphone, gamepad, usb.host, bluetooth;
  `android.hardware.audio.output` is PRESENT as a feature but `/proc/asound/cards` has no
  soundcards and `dumpsys sensorservice` reports no sensors; WebView 133.0.6943.137 installed;
  `su -c id` -> uid 0 via Magisk; `su -c 'input keyevent KEYCODE_HOME'` rc 0; both `10.0.2.2:<port>`
  and `adb reverse tcp:<guest> tcp:<host>` reach a host loopback listener; input devices are
  touch + keyboard only (`ProbeAndypipRom.md`).

## Minimal cases to prove before generalizing (eurekabutwwkd)

1. **One fixture**: `fixtures/rest.hex` + `calibration.hex` -> decoded fields, calibrated gyro/accel,
   window stats, pitch/roll/tilt in both JS and Kotlin, byte-identical at tolerance 1e-9.
2. **One output frame**: `rumble 0 96 60` -> USB 48 B and BT 78 B frames with valid flags + CRC.
3. **One correlation**: synthetic rumble pulse drives known accel variance + stereo L/R envelope
   -> r ≈ 1 on driven components, r ≈ 0 on undriven; then the same path with a real stereo WAV
   through `aft extract`.
4. **One profile control**: `cross = "android:key:enter"` -> `android_command: input keyevent 66`;
   short/long press behavior on a `_long` control; touchpad click/motion suppression.
5. **One emulator run**: install APK on isolated andypip vanilla instance -> MainActivity resumed,
   WebView tabs load, loopback API answers `/health` `/state` `/components` `/profile`, frame +
   command round-trip works.

## Open unknowns (to report honestly, not hide)

- Live DualSense rumble↔IMU/audio correlation numbers cannot be measured without attached
  hardware; BT output framing conflict (`seq/tag/0x10` vs DS4Windows `0x02`) is unverified on
  hardware.
- Android WebView on the andypip guest (Chromium version) vs desktop Chromium 155: API support is
  inferred until the emulator page probe runs.
- System-level sensor/audio/vibrator HAL injection (vs app-level bridge API/JS interface/HTTP) is
  out of scope for the baseline; documented as the next step.
- AFT live capture of the DualSense sink is implemented/documented but cannot be exercised until
  the controller is connected.
