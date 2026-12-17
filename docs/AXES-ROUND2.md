# Axes map — Round 2 (eurekabutwwkd) — rosebuttonapk scope only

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

## Explicitly out of scope

- Editing sibling repos (`rosebutton`, `rosebuttonxxt`, `rosebutton-agent`, `opdomp`, `opengame`,
  `andypip/rom`) or global OMP/system service configuration.
- System-level Android sensor/audio/vibrator HAL injection (bridge stays app-level).
- Claiming live DualSense hardware readings when no controller is attached.
- Committing API keys/tokens or depending on paid generation in deterministic tests. Paid
  verification is limited to explicit authorized checks with small cost and recorded artifacts.
