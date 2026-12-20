# Axes map — Round 2 (eurekabutwwkd) — rosebuttonapk scope only

> **Historical document (superseded):** This axes map describes round-2 / 0.2.0 scope and is
> kept for history. Current round-4 identity is 0.3.1 (versionCode 6); see `README.md`,
> `CONTRACT.md`, `docs/CONTRACT-ROUND3.md` and `docs/SHOWCASE-ROUND4.md` for the current state.
> Scratch paths under `/fast/scratch/rosebuttonapk/` referenced below have been removed; surviving
> evidence lives under `/fast/scratch/rbx-r3/evidence/` and `/fast/scratch/rbx-r4/`.

Scope boundary: **only `/home/vgpnk/Projects/rosebuttonapk` is modified**. Sibling checkouts
(`rosebutton`, `rosebuttonxxt`, `rosebutton-agent`, `opdomp`, `opengame`, `andypip/rom`) are
read-only references or external services; global OMP/service configs are not modified.

Goal: extend the existing rosebuttonapk baseline so the APK itself can exercise and expose
(1) OpenDesign image generation + rosebuttonxxt image/pixel parsing, (2) guarded recursive
self-improvement over parsing capabilities, (3) DualSense spatial parsing/introduction using
rosebutton tooling, (4) the model deployment wiring / servicing configuration surfaces, and
(5) a minimal signed sideloadable release APK verified on the andypip vanilla ROM and ready to
install on a phone.

## eurekabutwwkd gates (in order)

1. **Become one with the data first.** Inspect real APK, assets, opdomp/OpenDesign wire docs,
   rosebutton/rosebutton-agent spatial code and fixtures, and existing bridge UI before planning.
2. **Skeleton we trust.** One deterministic path per axis, with fixed fixtures and explicit
   outputs; no hidden network/model calls in tests.
3. **Overfit one case.** One generated image -> one pixel/colour report; one spatial fixture ->
   exact `rb_spatial`-equivalent output; one self-improvement iteration keep + one guard fail;
   one release APK installed on andypip.
4. **Regularize least-disruptively.** Add surfaces one at a time; keep all prior 82 JS + 44
   Kotlin + verify/emulator gates green after each slice.
5. **Tune only after correctness.** Optimize PNG/decoder/image handling only after parity and
   guard tests pass; measure before/after.
6. **Knowledge permanent, code disposable.** Record axes/evidence under `docs/` and
   `/fast/scratch/rosebuttonapk/`.

## Axes (inference-mapped; recon wave will refine)

| # | Axis | Inferred requirement | First minimal gate |
|---:|---|---|---|
| A1 | **OpenDesign image generation surface** | In-APK surface: model discovery/list, prompt + legal params (model/aspect/resolution/quality), free dry-run validation, paid generation submit/poll/download with provenance, save/share, without leaking credentials; supports a host/host-daemon relay and direct AMR/OpenDesign Media API with user-supplied runtime config | One dry-run request plus one verified generated image artifact with sidecar/PNG signature; release/emulator surface reachable |
| A2 | **Image parsing via rosebutton/rosebuttonxxt** | Parse generated/locally-loaded images in the APK: pixel sampling, all rosebuttonxxt colour notations, palette/region stats, PNG compatibility (existing xxt core), decode fallback for WebP/JPEG via WebView canvas | Generated image centre pixel matches independent PNG decode and rosebuttonxxt colour output within tolerance |
| A3 | **Recursive self-improvement substrate** | Guarded bounded loop over parser capabilities using rosebutton & rosebuttonxxt fixtures: deterministic baseline, candidate evaluation, semantic golden/hash guards, fail-closed tamper/adversarial cases, keep/revert history, metrics; host driver + in-APK UI/runner (no unsafe self-modification) | One baseline -> improved candidate kept, one bad candidate rejected by guard, adversarial selftest fails closed, summary persisted |
| A4 | **DualSense spatial parsing** | Port rosebutton-agent `rb_spatial` semantics exactly (pose pitch/roll, tilt words/back-hemisphere, nav priority, 8-way sticks/deadzone, d-pad, touch raw/norm/3×3 grid/zone, multi-touch) into bridge core/JS/HTTP/JS-interface + APK Spatial surface; enrich reasonable orientation/spatial axes from calibrated IMU (heading/quaternion/rotation rates) and spatial profile/actions; use existing rosebutton decode/calibration | All 39 spatial fixtures match measured `rb_spatial` outputs byte-for-byte/field-for-field; `/spatial` + `RosebuttonNative.spatial()` + UI screenshot |
| A5 | **Model deployment wiring & servicing configuration** | Surface and verify the deployment wiring that enables these capabilities: configurable endpoints (OpenDesign/AMR, host bridge, local model), service health/status, profile/service config templates, safe settings storage, no secret echo; servicing configs documented in repo | Settings survive reload; health probes report each configured service; no secret appears in logs/HTTP/asset output |
| A6 | **Minimal sideloadable release APK** | Signed release build (release minify/resources, zipalign/apksigner verified), minimal packaged assets, installable on phone (universal no native libs, correct manifest/network config), versioned dist artifact + checksum + signing docs | `assembleRelease` signed, `apksigner verify` passes, release APK installs and launches on andypip vanilla instance |
| A7 | **Compatibility & optimizations** | WebView 133/phone compatibility (file upload/save/share, cleartext loopback restrictions, edge-to-edge, memory/canvas limits), fast PNG decode, no dead/debug assets, no reliance on WebHID or server-only APIs; measured wins | Asset/size audit, before/after benchmark, emulator checks on all surfaces |
| A8 | **Verification & honest evidence** | Host tests, emulator checks on final release APK, spatial fixtures, image gen/parse, self-improvement guard tests, UI interactions, logs/screenshots; explicitly report hardware/credential/cost limits | `verify-host`, `verify-assets`, `verify-emulator` + new release/surface gates all pass with evidence files |

## Recon wave (28 m_flash lanes, 2026-12-16/17) — refined facts

- **Spatial parity**: all 39 fixtures (`fixtures/*.hex`, excluding `calibration.hex`) match
  rosebutton-agent `rb_spatial`; golden JSON captured at
  `/fast/scratch/rosebuttonapk/recon2/ReconSpatialSpec.fixtures.json` (all 50 reports, 200 ms,
  text <=268 chars). Existing `Physics.clampWindow` overflows huge inputs (`toInt()`); Kotlin
  `BridgeRuntime` does not skip BT simple/audio frames and overwrites `lastInput`; Android
  `DualSenseUsb` GET_REPORT feature uses `0x0500` instead of `0x0305` (and SET_REPORT `0x0200`
  vs `0x0202`). Live probe found connected USB DualSense at `/dev/hidraw12` (054c:0ce6), 250 Hz,
  rest pitch -10.12/roll -0.07/flat face up, calibration == fixtures/calibration.hex.
- **Live hardware correlation (parent-measured 2026-12-16)**: `measure correlate --device auto`
  (left 140, right 90, 2 cycles 250 ms on/350 ms off, pre/post 400 ms) → source=live, 501 samples
  over 2000 ms, `accel_variance_g2` r=0.8675 at lag 100 ms (pulse mean 0.023947 vs baseline
  0.016763), accel magnitude r=-0.104, gyro magnitude r=0.422. Evidence:
  `/fast/scratch/rosebuttonapk/evidence/round2/dualsense-live/live-correlate.json`.
- **Image generation verified live (parent-measured 2026-12-17)**: one paid `opdomp_image`
  call (gpt-image-2.6-flare, 1:1@1K, quality low, output_format png, complexity low) → 1024x1024
  PNG 828,365 bytes, task `mit_yk9cax90thvd4fei58hfsnru`, sidecar valid/no secrets, centre pixel
  `#f60203` (`rgba(246,2,3,255)`, nearest name red, Δmax=13 vs #ff0000), 186 distinct colours;
  independent rosebuttonxxt PNG decode + 43-notation color core verified. Artifact/evidence:
  `/fast/scratch/rosebuttonapk/evidence/round2/image-verify/`. Dry-run cost ~$0.0087.
- **OpenDesign surfaces/wire**: native root `https://amr-link.open-design.ai/api/v1/media`
  (Bearer key), public catalog `https://amr-api.open-design.ai/api/v1/public/media/catalog`
  (anonymous, live 26 models / 11 image; opdomp fixture snapshot 24/10; public ≠ entitlement),
  `GET /models?expand=schema&include_audio=false`, free dry-run is local schema validation,
  `POST /images/generations` returns 202 task_id, poll task, download signed URL without
  Authorization, `Idempotency-Key` per paid POST, no auto-replay. Daemon 127.0.0.1:7456 currently
  reachable (0.27.4); local model llama.cpp 127.0.0.1:8080 health ok; rosebutton-bridge 5180
  401 without token. Minimal implementable surfaces: 4th `studio` tab (OpenDesign image studio +
  image inspector + self-improvement + settings/services) and Spatial section in bridge page;
  remote daemon/Studio pages only via allowlisted external browser intents.
- **rosebuttonxxt image parsing**: bundled 43-notation color core + `lib/pixel.js` (PNG only);
  WebView canvas fallback (`createImageBitmap`/OffscreenCanvas) needed for JPEG/WebP; cache RGBA
  once; palette/3x3 stats must run in RGBA domain (formatAll ~210 µs/px); deterministic sample.png
  200x200 center `[40,40,40,255]` = `#282828`.
- **Self-improvement**: frozen declarative candidate variants (no eval/dynamic code) with
  golden semantic guards + adversarial fail-closed tests; color memoization prototype measured
  ~37–40% improvement on 400 mixed colors while preserving 43-row/parse-error guards; host runner
  adds isolated candidate evaluation and selftest. Background jobs/emulators must stay untouched.
- **Phone/sideload gaps**: manifest currently allows global cleartext + predictive back breaks
  `onBackPressed` on targetSdk 36; add network_security_config (loopback/10.0.2.2 only), back
  invocation fix, cutout insets, MediaStore save/export + system share, generated image same-origin
  route; no public loopback secret/paid endpoints; release needs keystore outside repo, version
  0.2.0, apksigner/zipalign checks, and artifact under `dist/`.
- **TV/demo safety**: live demo emulator is PID 443071 / scrcpy 443539 on port 5590/adb 5037;
  our isolated test instance is `rosebuttonapk-tv` on port 5582/private adb 15042 with state at
  `/fast/scratch/tvport-rosebuttonapk/state`, window moved to tvport workspace `tv` via
  address/pid-specific dispatch; `tvport key hdmi` was issued at operator request. Do not stop
  or reconfigure the demo instance or TV input.

## Explicitly out of scope

- Editing sibling repos (`rosebutton`, `rosebuttonxxt`, `rosebutton-agent`, `opdomp`, `opengame`,
  `andypip/rom`) or global OMP/system service configuration.
- System-level Android sensor/audio/vibrator HAL injection (bridge stays app-level).
- Claiming live DualSense hardware readings when no controller is attached.
- Committing API keys/tokens or depending on paid generation in deterministic tests. Paid
  verification is limited to explicit authorized checks with small cost and recorded artifacts.

## Final verification (measured 2026-12-17)

- Host: bridge tests 94/94, self-improve tests 32/32, adversarial selftest 17/17, profile tests
  20/20, Gradle unit tests 120/120 (15 suites), `verify-host` PASS 19/19 with signed release,
  `verify-assets` PASS 12/12, `verify-image` offline 8/8, sync-assets clean (58 files,
  2,454,955 bytes).
- Signed release APK: `dist/rosebuttonapk-0.2.0-release.apk` 1,996,226 bytes, sha256
  `a752a091494af8e9eb1d95308a4bd9355af17d5596d5815c2d9c88cced2bf111`, package
  `dev.rosebutton.apk` 0.2.0 (2), minSdk 29 / targetSdk 36, v3 signature + zipalign verified.
- Release emulator gate (`verify-emulator.sh`, isolated ports 5730/15730, `RBAPK_LIVE_DUAL=1`):
  PASS 50/50, including studio page markers/scroll, live read-only DualSense relay (250 reports
  at 250.1 Hz, `/spatial` matches reference), no crashes, secret scan clean, ports released.
- APK Studio image e2e (debug WebView CDP + loopback mock AMR, `apk-image-e2e.json`): settings
  encrypted save, service probe, live catalog refresh (11 models), free dry-run, confirmed
  submit/poll/download without auth on signed asset, same-origin generated preview 1024x1024,
  sidecar sha256 equal to real generated `red-square.png`, xxt handoff sampled `#f50203`.
- APK Studio self-improvement e2e (`apk-self-improve-e2e.json`): adversarial selftest passed,
  run kept 2/2 guarded strategies (color 8.700→2.200 ms 3.955x, pixel 9.200→0.300 ms), native
  history persistence verified.
- Host self-improvement driver: kept=2, guardFailures=0; color 5.792→1.705 ms (3.396x), pixel
  5.699→0.243 ms.
- Live USB DualSense correlation (`dualsense-live/live-correlate.json`): source=live, 501 IMU
  samples; `accel_variance_g2` r=0.8675 at 100 ms lag (pulse mean 0.02395 vs baseline 0.01676);
  gyro magnitude r=0.422 at 90 ms; audio.via=none.
- TV/demo instance: isolated `rosebuttonapk-tv` (port 5582/adb 15042) remains on tvport
  workspace `tv`; demo PID 443071/443539 on 5590/5037 untouched; HDMI input left on PC after
  `tvport key hdmi`.
