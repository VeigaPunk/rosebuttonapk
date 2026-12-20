# APK surfaces vs Open Design product surfaces (round 4)

Reference base: `main` @ `7dfeac8` (0.3.0 release APK, 652,390 B, sha256
`c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`).
This document maps Open Design / AMR product surfaces to what the APK actually
exposes, which gate/evidence backs each claim, and where the honest limits are.

Status vocabulary:

- **base 0.3.0** — implemented and present in the 0.3.0 release APK.
- **round-4 pending merge** — contract intent from
  `/fast/scratch/rbx-r4/ROUND4-CONTRACT.md` (L1–L6); not in 0.3.0 and not yet
  verified in the 0.3.1 release gate.
- **native-only** — Kotlin wire/transport/service + unit tests exist, but no
  bundled WebView control reaches it in 0.3.0.
- **absent (out of scope)** — not implemented by design; see §3.

Labels in tables: **MEASURED** (surviving evidence/command output),
**SOURCE** (read from source/config), **INFERENCE** (derived), **round-4
pending** (contract only).

Evidence roots:

- `/fast/scratch/rbx-r4/baseline/host-verify.json` — 26/26 host checks, 107
  bridge tests, 48 self-improve tests, selftest 20/20, 32 Gradle suites / 252
  tests, 39/39 spatial fixtures, 28/28 media dry-runs, release checks
- `/fast/scratch/rbx-r4/baseline/image-verify.json` — 12/12 offline image
  checks
- `/fast/scratch/rbx-r4/baseline/direction-media-verify.json` — 3/3
  direction-media checks
- `/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json` — last 0.3.0
  emulator gate (78 PASS / 1 FAIL / 1 SKIP)
- `/fast/scratch/rbx-r3/evidence/live-dualsense.json` — 2026-12-19 live relay
  (historical)
- `/fast/scratch/rbx-r4/evidence/live-andypip/` — L6 live guest inspection
  artifacts (0.3.0 side-loaded)
- recon notes under `/fast/scratch/rbx-r4/recon/R*.md` (cited as `Rxx`)
- repo tests under `app/src/test/java/dev/rosebutton/apk/**` and
  `tools/verify/*.mjs`

---

## 1. Surface matrix

| Surface | APK tab / page / route / native method | Gate / evidence | Status | Honest limit |
|---|---|---|---|---|
| **Model catalog / picker** | Studio: image-only model dropdown (`gen-model`, 10 image of 28 bundled); Direction: `gen-kind` (8 kinds) + `gen-model` (all 28); `openDesignCatalog(refresh)`; `/openDesign/catalog`; bundled `web/studio/models.json` = `assets/studio/models.json` (sha256 `d6c576f8…`, `schemaVersion:2`, `catalogVersion 44110efe562c18a1dbb11f9e3a6e188ed31930c42282022af9fdecb6e9e8ffe5`, `generatedAt 2026-12-19T00:21:52Z`, 28 models: image 10, video 10, audio_speech 2, 3d_generations 2, audio_music 1, audio_sound_effects 1, audio_generations 1, world_generations 1) | MEASURED: baseline `host-verify.json` `directionCatalog`; r10 `httpOpenDesignCatalog` (`source=bundled version=44110efe… models=28 flare=present`); SOURCE `OpenDesignModels.kt`, `web/studio/studio.js:345` filter, `web/direction/direction.js` | **base 0.3.0 (UI-min)**; refresh/entitlement/default-model fixes **round-4 pending merge (L2/L3)** | `openDesignCatalog(refresh=true)` in 0.3.0 fetches the anonymous public catalog and replaces validation catalog; `openDesign.model` is stored/displayed but never consumed (R27/R32); round-4 L2 makes entitled catalog the submit authority and wires the default model. No account/entitlement UI. |
| **Image generation** | Studio section `#section-generate` (1024×1024 etc.): prompt, paired resolution/aspect, schema options, free dry-run, confirm checkbox, single paid POST with fresh `Idempotency-Key`, poll, signed asset download **without** `Authorization`, magic/dims/sha256 verification, app-private store + `rosebutton.generated.image.v1` sidecar, same-origin `/opendesign/generated/<id>`, Save/Share (`openDesignExportImage`), “Parse in xxt”. Direction has kind `image` minimal form (`openDesignDryRun/Submit/TaskStatus`). Native: `openDesignCatalog/DryRun/Submit/TaskStatus/ImageList/ImageMeta/ExportImage`. | MEASURED: `image-verify.json` 12/12 offline (fixturesPresent, pngDecodeGolden, pngNegativeCases, sampleDecodeGolden, colorParity 43, xxtPngStraightAlpha, syntheticGeneratedContract, mockAmr, jpegWebpHeaderContracts, generatedAssetSidecarContract, studioInspectorParity, secretScan); r10 `studioGenerateMock` (mock task `task_mock_r4`, POST `/images/generations`), `studioExportSave` (MediaStore image + sidecar), `studioImageMeta` (sha `e0fc267db5f0…`, 200×200, sidecar present), `xxtHandoff`; source `OpenDesignWire/Transport/Service`, `OpenDesignWireTest/OpenDesignTransportTest/OpenDesignServiceTest` | **base 0.3.0 (UI-full in studio, UI-min in direction)**; watermark/gif-svg/n pricing fixes **round-4 pending merge (L2/L3)** | r10 e2e is against a **loopback mock AMR**, not real paid AMR; paid artifact was produced host-side by `opdomp_image` (see SHOWCASE §1), later live paid calls blocked HTTP 402 `insufficient_balance` (SOURCE README). Studio image submit is confirm-only and exempt from the direction budget ledger (R03); no automatic retry. Share intent is implemented but not executed by gates (R05 asserts only the `Share` text); signed download refuses redirects, so a provider 302 for a valid signed URL would fail (R03 INFERENCE). |
| **Image edits / upscale / references / mask / markup** | Native-only in 0.3.0: `POST /images/edits`, reference/upload slots (up to 10/14/16 refs depending on model), `mask_asset_id`/`markup_asset_id` for `gpt-image-2.6-flare`/`sunburst`, `task:"upscale"` for `nano-banana-3`; `OpenDesignWire`/`OpenDesignTransport`/`OpenDesignService`. | SOURCE + MEASURED unit coverage: `OpenDesignWireTest.kt:205-330`, `OpenDesignTransportTest`, dry-run request coverage in `tools/verify/HostMediaHarness.kt`; R02 measured dry-run `POST /api/v1/media/images/edits` with uploads | **native-only in base 0.3.0**; **round-4 pending merge (L2/L3)**: `openDesignStageReference` (app-private staged dir, 15 MiB cap, magic/mime, sha256, unique id, no traversal) + direction UI controls `gen-edit-toggle`, `gen-ref-file`, `gen-ref-list`, `gen-mask-file`, `gen-task` driven by `editExtraOptions` | 0.3.0 UIs hide `references`/`images`/`mask_asset_id`/`markup_asset_id` (`direction.js` `RESERVED_OPTION_KEYS`) and never read `editExtraOptions`; HTML file chooser returns `content://` URIs, while the base transport upload slots require absolute filesystem paths (R27). Round-4 staging closes the path gap; mask/markup only where the model publishes it, upscale only for models publishing `task:["upscale"]` (only `nano-banana-3`, R32). |
| **Video generation** | Direction kind `video` (`gen-video-ratio`, `gen-video-resolution`, `gen-video-duration`, `gen-generate-audio`, schema options incl. `omni_reference_task_type`/`watermark`); native `POST /videos/tasks` supports 10 video models, first/last/reference image roles, `videos[]`/`audios[]` refs, poll/content. | MEASURED: `mediaMockMatrix` 28/28 dry-runs (video submit is 1 of 2 loopback POSTs; budget refusals pre-POST); r10 `directionMockMatrix` (`kinds=8 dry=8 posts=1->1`), `directionBudgetRefusal`; SOURCE `AmrMediaWireTest/AmrMediaServiceTest` | **base 0.3.0 (UI-min)** | Image-role refs, `videos[]`/`audios[]` refs and `GET /videos/tasks/{id}/last-frame` are **not exposed/reachable** (last-frame has 0 implementation hits in `app`/`web`/`tools`, R27); no video preview on device; video rescale/transcode hand off to host `media render`/`media release` (RM parity is a portable subset). |
| **Audio: speech** | Direction kind `audio_speech`: prompt + voice select (`gen-voice`) for `byteplus-tts-2` (10 voices) / `elevenlabs-v3` (7 voices); native `POST /audio/speech` supports `parameters`/`audio_params` (sample rate, speech/loudness/pitch rates, format, voice settings). | MEASURED: `mediaMockMatrix` all-kind dry-runs; r10 `directionMockMatrix`; SOURCE `OpenDesignWire.kt:839-951`, `web/direction/index.html:93-97` | **base 0.3.0 (UI-min)** | Base UI exposes only the voice select; sample_rate/speech_rate/loudness_rate/format/voice_settings remain **native-only** (R27); no full parameter form in 0.3.0 or in the round-4 contract. |
| **Audio: music / SFX** | Direction kinds `audio_music` and `audio_sound_effects`: prompt only; native `POST /audio/music` (10–300 s length, instrumental) and `POST /audio/sound-effects` (loop, duration, prompt influence, logging, seed). | MEASURED: `mediaMockMatrix`; r10 `directionMockMatrix`; SOURCE `OpenDesignWire.kt`, `web/direction/direction.js:933-935` | **base 0.3.0 (UI-min)** | Kind-specific fields (`musicLengthMs`, `forceInstrumental`, `loop`, `promptInfluence`, `enableLogging`, `durationSeconds`, `seed`) are not rendered in the base UI (`showOptions` false for audio); native-only (R27). |
| **Audio: Seed Audio 1.5 (`audio_generations`)** | Direction kind `audio_generations`: prompt text mode only. Native `POST /audio/generations`: 6 modes (text, reference_image/audio/speakers/video, `separate_audio`, `dubbing_video`), `include[]` subtitles, `GET /audio/tasks/{id}/subtitles/{file}`. | MEASURED: `mediaMockMatrix` (28/28 includes `audio_generations`); r10 `directionMockMatrix` routes include `audio_generations`; SOURCE `OpenDesignWire.kt:953-1119`, `OpenDesignTransport.kt:1465-1490`, `OpenDesignService.kt:1380-1407` | **base 0.3.0 (UI-min)** | Base UI exposes only text mode; reference uploads, dubbing/stems modes, `include[]` and subtitle download (`subtitles` stored under task dir, never rendered/downloaded in direction `renderTask`) are **native-only** (R27). Not in round-4 contract. |
| **3D / world** | Direction kinds `3d_generations` (`hy-3d-3.6` 10 ops, `tripo-3.0` 35 ops) and `world_generations` (`worldlabs-atlas` 6 ops): operation select (`gen-operation`) + optional prompt. Native `POST /3d/tasks`, `POST /worlds/tasks`, `/content?artifact=`; library Save/Share stores kind `asset`. | MEASURED: `mediaMockMatrix` (routes include `3d_generations`, `world_generations`); r10 `directionMockMatrix`; SOURCE `AmrMediaWireTest`, `AmrMediaServiceTest:393-490` | **base 0.3.0 (UI-min)** | **No inline 3D/world preview/player on device** — the APK only performs dry-run/submit/poll/content-artifact download, stores the artifact in the local library, and lets the user Save/Share it (no preview in `direction.js:1560`). `image_asset_ids` uploads and `parameters` are native-only. `openDesignMediaVerify`/`Normalize` reject 3D/world assets (`mediaRole null` → `E_ARGUMENT`). |
| **Uploads / signed PUT staging** | Native-only transport: `POST /uploads` → signed PUT (no auth) → `POST /uploads/{id}/commit`, `GET /assets/{id}`, `/assets/{id}/content`; submit resolves local path strings through upload slots. | SOURCE `OpenDesignTransport.kt:1309-1465,1187-1210`; MEASURED `HostMediaHarness`/`OpenDesignTransportTest`; R27 | **native-only in base 0.3.0**; **round-4 pending merge (L2):** `openDesignStageReference` creates app-private staged references from base64/name/mime; **L3** adds file-picker → base64 staging UI | Base 0.3.0 has **no JS bridge method** for uploads and no UI to send references; staging is not yet in the base APK. 15 MiB cap, magic/mime validation and traversal guards are round-4 contract items pending merge. |
| **Library / history** | Direction `#section-library` lists all stored kinds (`openDesignMediaList`), per-item metadata (`openDesignMediaMeta`), Save/Share (`openDesignExportMedia`), Verify (`openDesignMediaVerify`), Normalize (`openDesignNormalizeMedia`). Studio lists generated images (`openDesignImageList`/`openDesignImageMeta`). Local store: `filesDir/generated/<id>/` + validated `*.generation.json`; task records in `filesDir/opendesign-tasks/`. | MEASURED: r10 `directionExportSave` (Movies/rosebutton/video.mp4 + Music/rosebutton/audio.wav + Download/rosebutton sidecars), `directionExportHostVerify` (sha match + host verify parity), `studioExportSave`, `studioImageMeta`; SOURCE `GeneratedImageStore.kt`, `OpenDesignService.kt:497-563` | **base 0.3.0 (local-only)** | No remote/hosted task list or history API (AMR has no list endpoint); no delete/prune/retention policy; verify/normalize buttons are enabled for 3D/world but backend rejects; direction library has no Parse-in-xxt handoff for images; base `/media/meta` returns the full sidecar including prompt/request (R31 S2; L2 whitelists pending). |
| **Inspector (43 notations) / xxt parse** | Studio `#section-inspector`: PNG/JPEG/WebP decode to cached RGBA, single-pixel sampling, **43** row notations, top-8 palette, 3×3 region means, generated-image list + metadata, copy/save, “Parse in xxt” handoff to `/rosebuttonxxt/index.html?handoff=/opendesign/generated/<id>` (xxt samples with its color/pixel core). | MEASURED: `image-verify.json` `colorParity` (registry 43 exact order, 6 RGBA rows × 43), `studioInspectorParity` (43 rows), `studio_inspector.rows=43`; r10 `studioInspectorLoad` (r4fixture 200×200 palette present), `studioImageMeta`, `xxtHandoff`, `xxtColorFormats`, `xxtPixelSample`; SOURCE `web/studio/inspector.js`, `web/xxt-android.js:841-906` | **base 0.3.0 (UI-full in studio)**; xxt clamp/error/format fixes **round-4 pending merge (L3)** | Self-improve golden tracks 37 parseable notation names (`EXPECTED_NOTATIONS`) while the inspector renders all 43 rows; `xxt` file-load path does not clamp pixel coordinates in 0.3.0 (R04) and handoff format is hardcoded; strict PNG decode error is swallowed in studio inspector fallback (L3 fixes). |
| **Provenance / synthetic disclosure sidecar** | Sidecar `schema_version: 1` (README labels the image sidecar `rosebutton.generated.image.v1`): `kind`, `role`, `platform`, `provider`, `model`, `request{prompt,...}`, `provider_task_id`, `output{name,sha256,bytes,width,height,duration_seconds,postprocess}`, `synthetic:true`, timestamps, `evidence`, `opdomp`; direction `#section-disclosure` renders per-platform/role disclosure JSON + `operator_required` warning; no acknowledgement gate on Save/Share. | MEASURED: `image-verify.json` `generatedAssetSidecarContract` (3 valid + 17 negative cases, 256 KiB cap, secret/URL scan); r10 `studioGenerateMock` asset/sidecar present; SOURCE `OpenDesignWire.kt:1662-1806`, `web/direction/direction.js:1819-1866` | **base 0.3.0 (partial)**; provenance honesty + `/media/meta` whitelist **round-4 pending merge (L2)** | 0.3.0 hardcodes `provider:"amr"` and `evidence:"empirically_tested"` even for loopback mock runs (R03/R27), and `/media/meta` returns the full sidecar (prompt/request) to unauthenticated loopback readers (R31 S2); L2 changes provenance honesty and whitelists metadata. Sidecar is saved beside exports but is **not shared** via the share intent (R05); local Save/Share has no upload/disclosure ack gate. |
| **Generation budget / ledger** | Direction `#section-budget`: `openDesignBudget` / `openDesignSaveBudget`; paid submits refused `budget_required`/`budget_exceeded` before POST; pre-submit ledger row with fresh idempotency key; `outcome_unknown` stop gate; `/budget` UI only in direction. | MEASURED: `mediaMockMatrix` (budget refusals pre-POST, ledger `submitting → submitted → outcome_unknown` stop gate); r10 `directionBudgetRefusal` (`budget_required+budget_exceeded refused pre-submit; ledger entries unchanged=1; loopback POSTs unchanged=1`); SOURCE `GenerationBudget.kt`, `GenerationBudgetTest`, `AmrMediaServiceTest` | **base 0.3.0 (UI-full in direction)** | Image submits are exempt from the budget check (`GenerationBudget.checkSubmit` returns for `IMAGE`); studio uses confirm-only and never calls `openDesignBudget`. No method clears an `outcome_unknown` entry (app/ledger reset needed) and ledger `submitting` entries left by process death are not treated as unknown (R03). |
| **Settings / services / probes** | Studio `#section-settings`: 7 fields (`openDesign.baseUrl/model/apiKey`, `hostRelay.url/token`, `localModel.url`, `probeTimeoutMs`), save/reload, sanitized current view, Probe services button, 4 external link buttons. `settings`/`saveSettings`/`probeServices`; loopback `GET /settings`, `/services`. 5 probes: `openDesign`, `publicCatalog`, `hostRelay`, `localModel`, `loopbackBridge`. | MEASURED: r10 `httpSettings` (`schema=rosebutton.settings.v1 model=gpt-image-2.6-flare hasApiKey=false hasToken=false localModelUrl="" probeTimeoutMs=2000`), `httpServices` (`services=openDesign,publicCatalog,hostRelay,localModel,loopbackBridge checked_at=2026-12-19T03:23:36Z`), `studioSettingsSave` (`hostRelay.url=http://10.0.2.2:41373 hasToken=true openDesign.baseUrl=http://127.0.0.1:44391 hasApiKey=true`), `studioProbeServices` (`entries=2 *:/health:match/200=1 *:/models:match/200=1`); SOURCE `SettingsTest` (12 tests), `BridgeSyncHostTest` (4 tests), `OpenDesignServiceTest` probes budget/sanitize tests | **base 0.3.0 (UI-full local)**; Host/JSON/Origin hardening, origin-bound secret clearing, `::1` NSC, `motion` probe **round-4 pending merge (L1/L2)** | See `docs/SERVICING.md` for full schema/secret/probe details. Base 0.3.0 keeps stored secrets across origin changes (R18 F1); legacy routes have wildcard CORS and no Host/Origin/Content-Type check (R31 S1); `openDesign.model` unused in base; probe runs synchronously on the JS bridge thread and can block up to 20 s (R29 P4). |
| **External links allowlist** | Studio buttons `external-docs`, `external-catalog`, `external-studio`, `external-daemon` → `openDesignOpenExternal(id)`; allowlist only `docs`, `catalog`, `studio`, `daemon`; URLs live only in Kotlin (`ExternalLinks`), not in web assets. | MEASURED: r10 `studioExternalAllowlist` (`Open docs launched external VIEW activity ... allowlisted_url_seen=yes`); SOURCE `OpenDesignService.kt:178-206`, `ExternalLinks.ALLOWED_IDS`; `verify-assets` 17/17 | **base 0.3.0 (UI-full)** | External URLs open in the system browser/VIEW activity (leaves the app); `daemon` derived from `hostRelay.url` host with port `7456` and cleartext check; shipped `rosebutton/index.html` still has a `rel=canonical` external URL that the asset gate blanks before scanning (R31 S4). |
| **Direction / media verify / normalize / export** | Direction page plan section (6 platforms × roles) + library actions: `directionPlatforms()`, `directionPlan(platform, role)`, `openDesignMediaVerify`, `openDesignNormalizeMedia` (3-arg/4-arg overloads), `openDesignExportMedia(id, action)`; host verify/normalize via `tools/verify` portable parity. | MEASURED: r10 `directionPageNav`, `directionUiPlan` (`pornhub cover plan 640×360 source clip_frame; role-clip plan 1920×1080 provider magi-2`), `directionMediaVerify` (`clipV ok=true checks=13 audioV ok=true checks=12 exports saved`), `directionMediaParity` (clip overlap=6, audio overlap=4, stream/container/codec/channels), `directionExportSave`, `directionExportHostVerify`; baseline `mediaParity` 7 real fixtures / 46 overlapping checks | **base 0.3.0 (UI-full)** | Portable verify is a subset of host `media verify` (`pix_fmt` skipped on device; dimensions/bytes/sample_rate stricter); video rescale/transcode, 24-bit FLAC/loudnorm hand off to host `media render`/`media release`; verify/normalize reject 3D/world; export Save inserts a persistent public MediaStore copy (share chooser failure/cancel is not cleaned up in base, R05; L2 export hygiene pending merge). |
| **Guarded self-improvement** | Studio `#section-self-improve` + Direction `#section-self-improve` over bundled `web/self-improve/engine.mjs`; native `selfImproveHistory` / `saveSelfImproveHistory`, `GET /self-improve`; 4 base strategies `color-memo-v1`, `pixel-cache-v1`, `pixel-slice-v1`, `pixel-sextet-v1` + 2 extended `cover-grid-v1`, `palette-extract-v1`; 5% keep rule, guards, history 64 entries / 64 KiB. | MEASURED: baseline `host-verify.json` `selfImproveTests` 48/48, selftest 20/20; r10 `studioSelfImprove` (`kept=2, rejected=0, guardFailures=0 history=native table=present; native history entries=2`), `httpSelfImprove`; SOURCE `web/self-improve/engine.mjs`, `SelfImproveHistory.kt`, `SelfImproveHistoryTest` | **base 0.3.0**; 6-strategy reachability, direction native history persistence (`si-history`/`si-storage`), golden pin, engine hardening **round-4 pending merge (L3/L4)** | Studio UI clamps rounds 1..3 and evaluates only 2 strategies in practice (color+pixel); direction evaluates 3/6 (color+cover+palette) and does not persist history via native in 0.3.0; no runtime code synthesis/eval — strategies are frozen/prepackaged; host bwrap isolation applies only to the host driver with `--require-isolation`. |
| **Spatial (DualSense + touch fallback)** | Bridge tab spatial panel (`spatial`, `spatialWindow(ms)`) + `GET /spatial?window_ms=N`; Direction `#section-spatial`: DualSense snapshot / Apply DualSense direction, 3×3 touch grid (touch mode) + normalized coordinates, `directionSpatial`; `rb_spatial` extensions (`tilt_from_flat_deg`, `yaw_delta_deg`, `orientation_quaternion`, `motion_magnitude_g`, `rotation_magnitude_dps`). | MEASURED: baseline `host-verify.json` `spatialFixturesParity` 39/39, `spatialDirectionTests` 10/10, `fixturesFormat` 40 files (39 report fixtures + calibration), `dualsenseBridgeTests` 107/107; r10 `httpSpatial`/`stateSpatialMatch`, `bridgeUiSpatial` (`window_ms=350 flat face up rate/reports present`), `directionUiSpatial` (`3×3 touch cell tap -> native directionSpatial source=touch focal/crop rendered`); `/fast/scratch/rbx-r3/evidence/live-dualsense.json` PASS (2026-12-19) | **base 0.3.0**; yaw gap/staleness/CRC/out-of-order guards and pole corroboration **round-4 pending merge (L4)** | Live DualSense evidence is historical: r10 `liveDualsense` is SKIP (`disabled (set RBAPK_LIVE_DUAL=1 ...)`), no controller attached at recon; BT output framing/hidraw writes and live stereo audio through AFT are hardware-unverified; base direction JS entries send an empty snapshot object, which can bypass live back-fill (`E_ARGUMENT`/empty snapshot behavior, R15/L3 pending). |
| **Bridge UI / loopback API** | Bridge tab (51 testids): live physics, force output, touchpad surface, spatial pose (windowMs), profile + press resolution (executes action), command console, fixture replay, correlation panel, host sync (`syncHost` with stored relay URL/token). APK loopback `127.0.0.1:5190`: 23 paths / 24 method+path pairs; host relay `127.0.0.1:5189`: 8 routes. | MEASURED: r10 `httpHealth`, `httpComponents`, `httpStateInitial`, `httpProfile`, `postFrame`, `postFixtureWindow`, `postCommand`, `statePhysicsForce`, `postCalibration`, `pressDown`, `postPress`, `httpSpatial`, `stateSpatialMatch`, `bridgeUiSpatial`, `bridgeUiCommand`, `bridgeUiCorrelation`, `bridgeUiHostSyncUnauth/Token/Mismatch`; baseline `BridgeHttpTest` 9 tests, `dualsenseBridgeTests` 107/107; SOURCE `BridgeHttpServer.kt`, `BridgeRuntime.kt` | **base 0.3.0**; WebView loopback exemption, Host/JSON/Origin POST hardening, CORS tightening **round-4 pending merge (L1)** | `bridgeUiPress` is the only r10 FAIL (`arm=0 release=0 action=0 validator=ENOENT ... press-release.xml`; harness release-selection/click never produced the artifact), while HTTP `pressDown`/`postPress` and unit press resolution PASS; base WebView intercept blocks `http://127.0.0.1:5190` from the rosebutton tab, so the tab's bridge hint is non-functional in 0.3.0; loopback is unauthenticated by contract; no IR panel exists (IR is HTTP/native only). |
| **rosebutton tab** | `assets/rosebutton/index.html` (Vite build of `f1ff264`; provenance `assets/rosebutton/PROVENANCE.md`): universal input inspector (keys/pointer/touch/gamepad/DualSense raw HID/interpretations); hint pre-fills `http://127.0.0.1:5190` + placeholder token. | SOURCE/MEASURED asset crawl (R26: all 5 pages load same-origin assets, 45/52 reachable); r10 `uiTab_rosebutton`, `screenshot`, `uiTabs` | **base 0.3.0**; loopback reachability **round-4 pending merge (L1)** | No Android WebHID/extension APIs (reports WebHID unavailable, R26/R28); upstream bundle has no CSP meta (R31 S5); loopback fetch is 403 in 0.3.0 (R20/R26). |
| **xxt tab (`rosebuttonxxt`)** | `assets/rosebuttonxxt/index.html` (real ES modules of `9b7af43`): offline color core (43 notations), font core (70 rows), PNG/JPEG/WebP pixel sampler, handoff loader `?handoff=/opendesign/generated/<id>`. | MEASURED: r10 `uiTab_xxt`, `xxtColorFormats`, `xxtPixelSample` (`rgba(230, 40, 90,255) #e6285a`), `xxtHandoff` (`source=f01b502f… rgba(40,40,40,255) #282828`); `verify-image` `colorParity`/`xxtPngStraightAlpha`; `verify-xxt-browser` 21/21 (historical standalone) | **base 0.3.0**; coordinate clamp/format-honesty fixes **round-4 pending merge (L3)** | Zero native JS calls (`xxt-android.js` has no `RosebuttonNative` reference, R26); pure offline; WebGL1 blocklisted on the emulator falls back to premultiplied 2D canvas sampling (R29 P6); no straight-alpha path on that emulator. |
| **IR bridge** | Native `irStatus()`/`irTransmit(json)` + loopback `GET /ir/status`, `POST /ir/transmit` (strict Origin, JSON required); permission `TRANSMIT_IR`; no UI panel/button anywhere. | SOURCE `BridgeHttpServer.kt:397-480`, `IrBridge.kt`, `IrBridgeTest`; r10 `httpComponents`/release manifest perms | **base 0.3.0 (native/HTTP only — no UI)** | No IR hardware on emulator/host: only capability `available:false` and validation/structured errors verified; success reports `completion:"call-returned"` with `remoteEffect:"unknown"`; real emission/LG AC control unverified (README honest limits). |

---

## 2. Gate coverage notes (what the evidence actually proves)

- **Offline image gate** (`verify-image.mjs`, 12/12): pure-JS PNG/JPEG/WebP
  header/fixture/color/sidecar/inspector contracts and secret scan; it does
  **not** call AMR (`paid.enabled=false`, `submit_count=0`, `post_count=0`).
- **Host gate** (`verify-host.mjs`, 26/26 baseline): bridge 107 tests,
  self-improve 48 tests + 20/20 selftest, profile check, sync/assets, Gradle
  252 tests, image 12/12, direction/media 3/3, spatial parity 39/39,
  spatial-direction 10/10, release APK checks. It does not run the emulator or
  WebView UI.
- **Emulator gate r10** (0.3.0, isolated andypip, 80 checks): 78 PASS / 1 FAIL /
  1 SKIP. It proved install/launch, 4 tabs, HTTP loopback APIs, studio
  settings/probes/external link/mock generation/export/inspector/handoff/RSI,
  direction nav/plan/touch spatial, and the direction mock matrix /
  budget-refusal / media verify / export via **CDP native calls** (not form
  taps), plus bridge UI command/correlation/host-sync/spatial. It did not
  exercise real paid AMR, real hardware DualSense, IR hardware, physical
  arm64 phone, or API 29–32.
- **Round-4 gate** (0.3.1): pending L1–L6 merge and final L6 build/verification.
  Contract adds checks for the rosebutton tab loopback bridge, direction
  image edit dry-run/staged reference, RSI direction history persistence,
  harness self-test wiring and `liveDualsense` replay, plus release identity
  0.3.1 (versionCode 6). L5 branch measured before merge: `verify-image` 13/13,
  `verify-assets` 17/17, `verify-xxt-browser` 21/21, `verify-direction-media`
  5/5 (incl. `imageEditsDryRun`, `signedUploadLoopback`), host gate 30 checks
  (incl. `assetsVerify`, `xxtBrowserVerify`; selftest `--require-isolation`),
  profile parity tests 20/20 + 11/11 and Gradle ProfileTest 17/17 /
  ForceCommandTest 9/9; asset resync pending after L3.

---

## 3. Explicit out of scope

The APK is an offline WebView shell + native bridge for phone/andypip
workflows, not a port of the Open Design daemon/desktop/cloud product. The
following are intentionally absent in 0.3.0 and not claimed by round 4:

- **Open Design daemon / desktop / CLI surfaces**: projects, files, folders,
  project media, tabs/events, versions; runs/conversations/messages/SSE/steer/
  critique/Figma import; live artifacts, previews, preview-scope; design
  systems (bundled/import), brands extraction, `/clip`; templates, design
  templates, prompt templates, skills, plugins, community/marketplace;
  headless exports (`html|zip|mp4`) and desktop-renderer `pdf|pptx|image`;
  deploy/collab; daemon service settings (app-config, Vela status, Orbit,
  media config, connectors/MCP, memory, marketplaces, automations/routines);
  Electron/Tauri desktop app, Vela CLI and the 115-registration host gateway
  `/v1/od/*` in `opdapk`. Reasons: Node+SQLite daemon/host gateway not in APK;
  WebView CSP is `connect-src 'none'` and navigation is locked to
  `https://appassets.androidplatform.net/`, so remote previews cannot be
  framed (R26/R27).
- **Hosted `apps.open-design.ai` cloud product** (landing/Create/Tasks/
  Explore/Library, Studios Game/Motion/Design, image/video pickers, account/
  login): no public API contract; APK exposes same AMR model ids through the
  native transport and external allowlist links only (R27). No hosted task/
  library sync (AMR has no list/history endpoint).
- **Local 3D/world preview**: no inline 3D/world viewer/player, no scene
  editing. The APK does dry-run, submit, poll, artifact download, app-private
  asset store and Save/Share only; 3D/world parameters and image refs are
  native-only and verify/normalize reject these kinds.
- **Real paid provider calls in default gates**: all default host/image/
  direction/emulator gates are offline or loopback-mock; `--live-free` and
  `--paid --confirm-spend` are opt-in and unrun; the release APK embeds no API
  key; later live paid calls were blocked HTTP 402 `insufficient_balance`
  (SOURCE README). The single paid image artifact was produced host-side with
  `opdomp_image` (see SHOWCASE §1).
- **Physical arm64 phone and older Android releases**: no device run here;
  emulator verification is isolated API 36 x86_64 only; API 29–32 behavior,
  touch-keyboard/MediaStore share-intent UX and USB-OTG permissions are
  implemented but device-untested; shipped pages need roughly Chromium 98+
  (no WebView capability guard; R28/R29 P8).
- **Live DualSense writes / physical controller verification**: read-only
  capture relay and historical live evidence exist; no controller is attached;
  BT output framing, BT hidraw writes, live stereo audio through AFT, and
  live hardware re-verification are unverified. The APK USB-OTG reader exists
  but was not exercised on a phone.
- **IR hardware verification**: no `consumerir` hardware on emulator/host;
  only validation, honest `available:false`, and structured failures are
  tested; no UI exists.
- **Browser extension surfaces**: Android WebView has no WebHID/extension
  APIs; `rosebutton` reports WebHID unavailable; `chrome.*` extension APIs are
  stripped from the xxt page (pure core modules only).
- **Unsupported AMR media capabilities**: `GET /videos/tasks/{id}/last-frame`
  (0 implementation hits), audio Seed Audio mode/reference/subtitle UI,
  audio/3D parameter forms, remote subtitle surfacing, sync/delete/prune for
  the local library, SAF destination picker for exports (Save target is
  MediaStore), sidecar sharing, and an acknowledgement gate on local
  Save/Share.
- **System integration**: injecting system sensor/audio/vibrator HALs or
  replacing the ROM/WebView is out of scope; the bridge and Studio are
  app-level surfaces (WebView UI, loopback HTTP, JS interface, MediaStore).
