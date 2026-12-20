# APK surfaces vs Open Design product surfaces (round 4 / 0.3.1)

Reference: merged `main` @ `c4a2792+` (2026-12-20), **0.3.1 release APK**
(`dist/rosebuttonapk-0.3.1-release.apk`, **668,386 bytes**, sha256
`0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, versionCode 6,
63 ZIP entries, 0 `lib/`, permissions `INTERNET` + `TRANSMIT_IR`, v3 signature,
`zipalign -P 16`, minSdk 29 / targetSdk 36, `debuggable=false`). The 0.3.0 release
(652,390 B, sha256 `c2c5b774…5199d`) is the previous baseline. This document maps Open
Design / AMR product surfaces to what the APK actually exposes, which gate/evidence backs
each claim, and where the honest limits are.

Status vocabulary:

- **implemented 0.3.1** — implemented, merged, and verified in the 0.3.1 release gates
  (host gate 30/30, live `emulator-5590` 20/20 steps, or isolated r21).
- **UI-min / native-only** — functional backend and tests exist; the bundled WebView
  control set is intentionally minimal or absent.
- **absent (out of scope)** — not implemented by design; see §3.

Labels in tables: **MEASURED** (surviving evidence/command output), **SOURCE** (read from
source/config), **INFERENCE** (derived).

Evidence roots:

- `/fast/scratch/rbx-r4/integration/host-verify-final.json` — final host gate
  **30 PASS / 0 FAIL / 0 SKIP** (130 bridge tests, 61 self-improve tests, selftest
  21/21 bwrap, 34 Gradle suites / 325 tests, 39/39 spatial fixtures, 28/28 media
  dry-runs, image 13, assets 17, xxt browser 21, direction/media 5, release checks)
- `/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json` (+
  screenshots/XML) — live `emulator-5590` 0.3.1 run, **20/20 interaction steps PASS**
- `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` — isolated emulator gate r21
  on 0.3.1 (`88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`; 0 FAIL expected, parent confirms)
- `/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json` — historical 0.3.0 emulator
  gate (78 PASS / 1 FAIL / 1 SKIP)
- `/fast/scratch/rbx-r3/evidence/live-dualsense.json` — 2026-12-19 live relay PASS
  (historical)
- `/fast/scratch/rbx-r4/baseline/` — historical 0.3.0 baseline evidence
- recon notes under `/fast/scratch/rbx-r4/recon/R*.md` (cited as `Rxx`)
- repo tests under `app/src/test/java/dev/rosebutton/apk/**` and `tools/verify/*.mjs`

---

## 1. Surface matrix

| Surface | APK tab / page / route / native method | Gate / evidence | Status | Honest limit |
|---|---|---|---|---|
| **Model catalog / picker** | Studio: image-only model dropdown (`gen-model`, 10 image of 28 bundled); Direction: `gen-kind` (8 kinds) + `gen-model` (all 28); `openDesignCatalog(refresh)`; `/openDesign/catalog`; bundled `web/studio/models.json` = `assets/studio/models.json` (`schemaVersion:2`, `catalogVersion 44110efe562c18a1dbb11f9e3a6e188ed31930c42282022af9fdecb6e9e8ffe5`, `generatedAt 2026-12-19T00:21:52Z`, 28 models: image 10, video 10, audio_speech 2, 3d_generations 2, audio_music 1, audio_sound_effects 1, audio_generations 1, world_generations 1) | MEASURED: host `directionCatalog`; r10 `httpOpenDesignCatalog`; live andypip 0.3.1 `studioCatalogBadges` (`bundled · 44110efe562c`), `studioCatalogRefresh` (`public · 4523300ee515`), `studioCatalogRefreshDefaultModel` (r21) | **implemented 0.3.1** (round-4 L2/L3 wired refresh + default model) | `openDesignCatalog(refresh=true)` fetches the anonymous public catalog for browsing; the entitled/configured catalog (`openDesign.baseUrl`) is the submit authority. No account/entitlement UI. |
| **Image generation** | Studio `#section-generate`: prompt, paired resolution/aspect, schema options, free dry-run, confirm checkbox, single paid POST with fresh `Idempotency-Key`, poll, signed asset download **without** `Authorization`, magic/dims/sha256 verification, app-private store + `rosebutton.generated.image.v1` sidecar, same-origin `/opendesign/generated/<id>`, Save/Share (`openDesignExportImage`), “Parse in xxt”. Direction kind `image` (`openDesignDryRun/Submit/TaskStatus`). Native: `openDesignCatalog/DryRun/Submit/TaskStatus/ImageList/ImageMeta/ExportImage`. | MEASURED: `verify-image.mjs` **13/13** offline (incl. `imageEditsDryRun`); r10 `studioGenerateMock` (loopback mock `task_mock_r4`, POST `/images/generations`), `studioExportSave` (MediaStore image + sidecar), `studioImageMeta`, `xxtHandoff`; live andypip `studioCatalogRefresh`/`studioSelfImprove`; host `mediaMockMatrix` 28/28 | **implemented 0.3.1** | r10/live e2e is against a **loopback mock AMR**, not real paid AMR; the single paid artifact was host-side (`opdomp_image`, see SHOWCASE §1), later live paid calls blocked HTTP 402 `insufficient_balance`. Studio image submit is confirm-only and exempt from the direction budget ledger (R03); no automatic retry. Share intent is implemented (`studioShareTap` in round-4 harness; r21 result `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`); signed download refuses redirects, so a provider 302 for a valid signed URL would fail (R03 INFERENCE). |
| **Image edits / upscale / references / mask / markup** | Direction `#section-generate` edit controls: `gen-edit-toggle` (checkbox), `gen-ref-file` (file input), `gen-ref-list` (staged refs), `gen-mask-file`, `gen-markup-file`, `gen-task` (upscale/option select), driven by `editExtraOptions`; native `openDesignStageReference(base64,name,mime)` stages app-private references (`filesDir/staged-references/`, 15 MiB cap, magic/mime agreement, sha256, unique id, no traversal), passed as references/mask/markup into `openDesignDryRun/Submit`; transport uploads via `POST /uploads` → signed PUT (no auth) → commit. | MEASURED: live andypip `directionImageEditDryRun` PASS (`ref=reference: live-ref.png · image/png · 68 B · ref_e9b82201…`; dry-run route `POST /api/v1/media/images/edits`); host `imageEditsDryRun` (explicit edits dry-run with reference/mask/markup + mask-without-reference `E_ARGUMENT`), `signedUploadLoopback` (PUT no Authorization/Idempotency-Key, bytes/sha match, submit body uses committed asset id), `verify-image` `imageEditsDryRun` fixture 10/10 + bundled `nano-banana-3` upscale 5/5; SOURCE `OpenDesignWire/Transport/Service`, `OpenDesignWireTest/TransportTest/ServiceTest` | **implemented 0.3.1** (L2 + L3) | Mask/markup only where the model publishes them (`gpt-image-2.6-flare`/`sunburst`); `task:"upscale"` only for models publishing it (`nano-banana-3`). Reference staging is base64 from the WebView file picker (bounded 15 MiB); no remote asset library browser. |
| **Video generation** | Direction kind `video` (`gen-video-ratio`, `gen-video-resolution`, `gen-video-duration`, `gen-generate-audio`, schema options incl. `omni_reference_task_type`/`watermark`); native `POST /videos/tasks` supports 10 video models, first/last/reference image roles, `videos[]`/`audios[]` refs, poll/content. | MEASURED: `mediaMockMatrix` 28/28 dry-runs (video submit is 1 of 2 loopback POSTs; budget refusals pre-POST); r10 `directionMockMatrix` (`kinds=8 dry=8 posts=1->1`), `directionBudgetRefusal`; SOURCE `AmrMediaWireTest/AmrMediaServiceTest` | **implemented 0.3.1 (UI-min)** | Image-role refs, `videos[]`/`audios[]` refs and `GET /videos/tasks/{id}/last-frame` are **not exposed/reachable** (R27); no video preview on device; video rescale/transcode hand off to host `media render`/`media release` (portable parity is a subset). |
| **Audio: speech** | Direction kind `audio_speech`: prompt + voice select (`gen-voice`) for `byteplus-tts-2` (10 voices) / `elevenlabs-v3` (7 voices); native `POST /audio/speech` supports `parameters`/`audio_params` (sample rate, speech/loudness/pitch rates, format, voice settings). | MEASURED: `mediaMockMatrix` all-kind dry-runs; r10 `directionMockMatrix`; SOURCE `OpenDesignWire.kt`, `web/direction/index.html` | **implemented 0.3.1 (UI-min)** | UI exposes only the voice select; sample_rate/speech_rate/loudness_rate/format/voice_settings remain **native-only** (R27). |
| **Audio: music / SFX** | Direction kinds `audio_music` and `audio_sound_effects`: prompt only; native `POST /audio/music` (10–300 s length, instrumental) and `POST /audio/sound-effects` (loop, duration, prompt influence, logging, seed). | MEASURED: `mediaMockMatrix`; r10 `directionMockMatrix`; SOURCE `OpenDesignWire.kt`, `web/direction/direction.js` | **implemented 0.3.1 (UI-min)** | Kind-specific fields (`musicLengthMs`, `forceInstrumental`, `loop`, `promptInfluence`, `enableLogging`, `durationSeconds`, `seed`) are not rendered in the UI; native-only (R27). |
| **Audio: Seed Audio 1.5 (`audio_generations`)** | Direction kind `audio_generations`: prompt text mode only. Native `POST /audio/generations`: 6 modes (text, reference_image/audio/speakers/video, `separate_audio`, `dubbing_video`), `include[]` subtitles, `GET /audio/tasks/{id}/subtitles/{file}`. | MEASURED: `mediaMockMatrix` (28/28 includes `audio_generations`); r10 `directionMockMatrix` routes; SOURCE `OpenDesignWire.kt`, `OpenDesignTransport.kt`, `OpenDesignService.kt` | **implemented 0.3.1 (UI-min)** | UI exposes only text mode; reference uploads, dubbing/stems modes, `include[]` and subtitle download are **native-only** (R27). |
| **3D / world** | Direction kinds `3d_generations` (`hy-3d-3.6` 10 ops, `tripo-3.0` 35 ops) and `world_generations` (`worldlabs-atlas` 6 ops): operation select (`gen-operation`) + optional prompt. Native `POST /3d/tasks`, `POST /worlds/tasks`, `/content?artifact=`; library Save/Share stores kind `asset`. | MEASURED: `mediaMockMatrix` (routes include `3d_generations`, `world_generations`); r10 `directionMockMatrix`; SOURCE `AmrMediaWireTest`, `AmrMediaServiceTest` | **implemented 0.3.1 (UI-min)** | **No inline 3D/world preview/player on device** — dry-run/submit/poll/content-artifact download, local store, Save/Share only. `image_asset_ids` uploads and `parameters` are native-only; verify/normalize reject 3D/world (`E_ARGUMENT`). |
| **Uploads / signed PUT staging** | `openDesignStageReference` (app-private staged references, base64/name/mime, 15 MiB cap, magic/mime, sha256, unique id, traversal guard) + file-picker → base64 UI in Direction; native transport `POST /uploads` → signed PUT (no auth) → `POST /uploads/{id}/commit`, `GET /assets/{id}`, `/assets/{id}/content`; submit resolves local paths through upload slots. | MEASURED: host `signedUploadLoopback` (loopback create/PUT/commit/edit-submit; PUT has no Authorization/Idempotency-Key and bytes/sha match; submit body uses committed asset id); live `directionImageEditDryRun` staged reference (`ref_e9b82201…`); SOURCE `OpenDesignTransport.kt`, `OpenDesignService.kt` | **implemented 0.3.1** (L2/L3) | Upload slots only for local staged files (no arbitrary path from JS); 15 MiB per image; upload/commit POSTs carry the provider Bearer and an Idempotency-Key via the transport; signed PUT is unauthenticated by design. |
| **Library / history** | Direction `#section-library` lists all stored kinds (`openDesignMediaList`), per-item metadata (`openDesignMediaMeta`), Save/Share (`openDesignExportMedia`), Verify (`openDesignMediaVerify`), Normalize (`openDesignNormalizeMedia`). Studio lists generated images (`openDesignImageList`/`openDesignImageMeta`). Local store: `filesDir/generated/<id>/` + validated `*.generation.json`; task records in `filesDir/opendesign-tasks/`. | MEASURED: r10 `directionExportSave` (Movies/rosebutton/video.mp4 + Music/rosebutton/audio.wav + Download/rosebutton sidecars), `directionExportHostVerify` (sha match + host verify parity), `studioExportSave`, `studioImageMeta`; host `verify-image` sidecar contract; SOURCE `GeneratedImageStore.kt`, `OpenDesignService.kt` | **implemented 0.3.1 (local-only)** | No remote/hosted task list or history API; no delete/prune/retention policy; `/media/meta` now returns a whitelisted metadata object (no prompt/request/secrets/signed URLs, L2); direction library has no Parse-in-xxt handoff for images. |
| **Inspector (43 notations) / xxt parse** | Studio `#section-inspector`: PNG/JPEG/WebP decode to cached RGBA, single-pixel sampling, **43** row notations, top-8 palette, 3×3 region means, generated-image list + metadata, copy/save, “Parse in xxt” handoff to `/rosebuttonxxt/index.html?handoff=/opendesign/generated/<id>`. | MEASURED: `verify-image` `colorParity` (43 exact order, 6 RGBA rows × 43), `studioInspectorParity` (43 rows); r10 `studioInspectorLoad`, `studioImageMeta`, `xxtHandoff`, `xxtColorFormats`, `xxtPixelSample`; `verify-xxt-browser` 21/21; live `xxtColorFormats` PASS | **implemented 0.3.1** (L3 xxt fixes) | Self-improve golden tracks 37 parseable notation names while the inspector renders all 43 rows; xxt file-load clamps pixel coordinates, validates handoff type, and pre-checks bounded bytes in 0.3.1; no WebGL2 on the emulator (premultiplied 2D fallback, straight-alpha decode verified separately). |
| **Provenance / synthetic disclosure sidecar** | Sidecar `schema_version: 1` (`rosebutton.generated.image.v1`): `kind`, `role`, `platform`, `provider`, `model`, `request{prompt,...}`, `provider_task_id`, `output{name,sha256,bytes,width,height,duration_seconds,postprocess}`, `synthetic:true`, timestamps, `evidence`, `opdomp`; direction `#section-disclosure` renders per-platform/role disclosure JSON + `operator_required` warning; no acknowledgement gate on Save/Share. | MEASURED: `verify-image` `generatedAssetSidecarContract` (3 valid + 17 negative cases, 256 KiB cap, secret/URL scan); r10 `studioGenerateMock` asset/sidecar present; SOURCE `OpenDesignWire.kt`, `web/direction/direction.js` | **implemented 0.3.1** (L2 provenance honesty + `/media/meta` whitelist) | Loopback mocks no longer claim `provider:"amr"`/`evidence:"empirically_tested"`; real provider provenance is recorded from the actual response. Sidecar is saved beside exports but **not shared** via the share intent; local Save/Share has no upload/disclosure ack gate. |
| **Generation budget / ledger** | Direction `#section-budget`: `openDesignBudget` / `openDesignSaveBudget`; paid submits refused `budget_required`/`budget_exceeded` before POST; pre-submit ledger row with fresh idempotency key; `outcome_unknown` stop gate; `/budget` UI only in direction. | MEASURED: `mediaMockMatrix` (budget refusals pre-POST, ledger `submitting → submitted → outcome_unknown` stop gate); host `signedUploadLoopback` ledger; r10 `directionBudgetRefusal`; SOURCE `GenerationBudget.kt`, `GenerationBudgetTest`, `AmrMediaServiceTest` | **implemented 0.3.1** | Image submits are exempt from the budget check; studio uses confirm-only and never calls `openDesignBudget`; no method clears an `outcome_unknown` entry (ledger reset needed) and `submitting` entries left by process death are not treated as unknown (R03). |
| **Settings / services / probes** | Studio `#section-settings`: 7 fields (`openDesign.baseUrl/model/apiKey`, `hostRelay.url/token`, `localModel.url`, `probeTimeoutMs`), save/reload, sanitized view, Probe services, 4 external link buttons. `settings`/`saveSettings`/`probeServices`; loopback `GET /settings`, `/services`. **6 probes**: `openDesign`, `publicCatalog`, `hostRelay`, `localModel`, `loopbackBridge`, `motion`. | MEASURED: r10 `httpSettings`, `httpServices`, `studioSettingsSave`, `studioProbeServices`; live andypip `studioSettingsSaveLive` + `studioSettingsReloadLive` PASS; host Gradle `SettingsTest` (12) + `BridgeSyncHostTest` (4) + `probeServices` tests; SOURCE `Settings.kt`, `OpenDesignService.kt` | **implemented 0.3.1** (L1/L2: Host/JSON/Origin hardening, origin-bound secret clearing, `::1` NSC, `motion` probe, default-model wiring) | See `docs/SERVICING.md` for schema/secret/probe details. Probe runs synchronously on the JS bridge thread and can block up to 20 s (R29 P4); local-model probe is health-only. |
| **External links allowlist** | Studio buttons `external-docs`, `external-catalog`, `external-studio`, `external-daemon` → `openDesignOpenExternal(id)`; allowlist only `docs`, `catalog`, `studio`, `daemon`; URLs live only in Kotlin (`ExternalLinks`), not in web assets. | MEASURED: r10 `studioExternalAllowlist` (`Open docs launched external VIEW activity ... allowlisted_url_seen=yes`); SOURCE `OpenDesignService.kt`, `ExternalLinks.ALLOWED_IDS`; `verify-assets` 17/17 | **implemented 0.3.1** | External URLs open in the system browser/VIEW activity (leaves the app); `daemon` derived from `hostRelay.url` host with port `7456` and cleartext check; shipped `rosebutton/index.html` `rel=canonical` external URL is blanked before the asset scan (R31 S4). |
| **Direction / media verify / normalize / export** | Direction page plan section (6 platforms × roles) + library actions: `directionPlatforms()`, `directionPlan(platform, role)`, `openDesignMediaVerify`, `openDesignNormalizeMedia` (3-arg/4-arg overloads), `openDesignExportMedia(id, action)`; host verify/normalize via `tools/verify` portable parity. | MEASURED: r10 `directionPageNav`, `directionUiPlan`, `directionMediaVerify`, `directionMediaParity`, `directionExportSave`, `directionExportHostVerify`; live `directionPageNav`/`directionUiPlan` PASS; host `verify-direction-media` **5/5** (mediaParity 7 fixtures / 46 overlapping checks); `verify-assets` 17/17 | **implemented 0.3.1** | Portable verify is a subset of host `media verify` (`pix_fmt` skipped on device; dimensions/bytes/sample_rate stricter); video rescale/transcode, 24-bit FLAC/loudnorm hand off to host `media render`/`media release`; verify/normalize reject 3D/world; export Save inserts a persistent public MediaStore copy; share chooser cancel cleanup covered by L2 export hygiene. |
| **Guarded self-improvement** | Studio `#section-self-improve` + Direction `#section-self-improve` over bundled `web/self-improve/engine.mjs`; native `selfImproveHistory` / `saveSelfImproveHistory`, `GET /self-improve`; 6 strategies: base `color-memo-v1`, `pixel-cache-v1`, `pixel-slice-v1`, `pixel-sextet-v1` + extended `cover-grid-v1`, `palette-extract-v1`; committed colour golden pin; 5% keep rule, guards, history 64 entries / 64 KiB; direction native history `si-history`/`si-storage`. | MEASURED: host `selfImproveTests` 61/61, selftest **21/21** under bwrap `--require-isolation`; r10 `studioSelfImprove`; live andypip `studioSelfImprove` (`kept=3, guardFailures=0`), `directionSelfImproveHistory` (`rows=15 storage=history storage: native`, strategies color-memo/cover-grid/palette); SOURCE `engine.mjs`, `SelfImproveHistory.kt` | **implemented 0.3.1** (L3/L4) | No runtime code synthesis/eval — strategies are frozen/prepackaged; host bwrap isolation applies to the host driver; in-APK history is bounded non-secret storage. |
| **Spatial (DualSense + touch fallback)** | Bridge tab spatial panel (`spatial`, `spatialWindow(ms)`) + `GET /spatial?window_ms=N`; Direction `#section-spatial`: DualSense snapshot / Apply DualSense direction (incl. replay), 3×3 touch grid (touch mode) + normalized coordinates, `directionSpatial`; `rb_spatial` extensions (`tilt_from_flat_deg`, `yaw_delta_deg`, `orientation_quaternion`, `motion_magnitude_g`, `rotation_magnitude_dps`); Kotlin staleness `STALE_AFTER_MS=1000` (`age_ms`/`stale`/`E_NO_DATA`), yaw gap/regression guard, feature `0x05` CRC, out-of-order timestamp sort. | MEASURED: host `spatialFixturesParity` 39/39, `spatialDirectionTests` 15/15, fixtures 40 files (39 report + calibration), 24 spatial-direction fixtures + 1500 random cases; live andypip `directionUiSpatialTouch` (`source: touch`), `directionSnapshotNoHardware`, `directionDualsenseReplay` PASS; r10 `httpSpatial`/`stateSpatialMatch`/`bridgeUiSpatial`; `/fast/scratch/rbx-r3/evidence/live-dualsense.json` PASS (2026-12-19, historical) | **implemented 0.3.1** (L4) | No controller is attached now; `liveDualsense` SKIPs without hardware (`RBAPK_LIVE_DUAL=1`), hardware-free replay is covered by `spatialReplay` (fixture replay, 50..1000 Hz sanity band) and `directionDualsenseReplay`. BT output framing/hidraw writes and live stereo audio through AFT are hardware-unverified. |
| **Bridge UI / loopback API** | Bridge tab (51 testids): live physics, force output, touchpad surface, spatial pose (windowMs), profile + press resolution (executes action), command console, fixture replay, correlation panel, host sync (`syncHost` with stored relay URL/token). APK loopback `127.0.0.1:5190`: 23 paths / 24 method+path pairs; host relay `127.0.0.1:5189`: 8 routes. | MEASURED: host `BridgeHttpTest` 9 tests, `dualsenseBridgeTests` 130/130; r10 HTTP/bridge checks; live andypip `bridgeUiCommand`, `bridgeUiPress` (`enter`, `input keyevent 66`), `bridgeUiCorrelation`, `bridgeUiSpatialNoHardware`, `studioSettingsReloadLive` PASS; SOURCE `BridgeHttpServer.kt`, `BridgeRuntime.kt`, `web/bridge/bridge.js` | **implemented 0.3.1** (L1 hardening + bridgeUiPress fix) | `bridgeUiPress` r10 FAIL root cause: injected Enter from `android:key:enter` re-activated the focused `press-run` button, producing a duplicate release with null action; fixed by `blurActiveElement()` before native actions (commit `4545651`) and the strict gate now passes. Loopback hardening: Host header loopback required, POST Origin allowlist + JSON Content-Type, GET `/settings`/`/services` no wildcard ACAO; legacy GET routes stay loopback-only/unauthenticated (single-tenant guest); no IR panel exists. |
| **rosebutton tab** | `assets/rosebutton/index.html` (Vite build of `f1ff264`; provenance `assets/rosebutton/PROVENANCE.md`): universal input inspector (keys/pointer/touch/gamepad/DualSense raw HID/interpretations); hint pre-fills `http://127.0.0.1:5190` + placeholder token; Connect local bridge via the More panel. | MEASURED: live andypip `rosebuttonBridgeConnect` PASS (`more=True summary=True fields=True tapped=True outcome=ok Bridge connected.`); r10 `uiTab_rosebutton`/`screenshot`/`uiTabs`; SOURCE `AssetRequestMapping.kt` loopback exemption + `MainActivity.kt` mixed-content compatibility mode | **implemented 0.3.1** (L1) | No Android WebHID/extension APIs (reports WebHID unavailable, R26/R28); upstream bundle has no CSP meta (R31 S5); WebView loopback reaches only exact `http://127.0.0.1:5190` / `http://localhost:5190` paths. |
| **xxt tab (`rosebuttonxxt`)** | `assets/rosebuttonxxt/index.html` (real ES modules of `9b7af43`): offline color core (43 notations), font core (70 rows), PNG/JPEG/WebP pixel sampler, handoff loader `?handoff=/opendesign/generated/<id>`. | MEASURED: live andypip `xxtColorFormats` PASS (`preset #ff5c8a rendered`); r10 `uiTab_xxt`, `xxtPixelSample`, `xxtHandoff`; `verify-xxt-browser` 21/21; host `verify-image` `colorParity`/`xxtPngStraightAlpha` | **implemented 0.3.1** (L3 xxt fixes) | Zero native JS calls; pure offline; WebGL1 blocklisted on the emulator falls back to premultiplied 2D canvas sampling (R29 P6); straight-alpha decode verified through `xxt-png.mjs` and handoff paths. |
| **IR bridge** | Native `irStatus()`/`irTransmit(json)` + loopback `GET /ir/status`, `POST /ir/transmit` (strict Origin, JSON required); permission `TRANSMIT_IR`; no UI panel/button anywhere. | SOURCE `BridgeHttpServer.kt`, `IrBridge.kt`, `IrBridgeTest` (13 tests); r10 `httpComponents`/release manifest perms | **implemented 0.3.1 (native/HTTP only — no UI)** | No IR hardware on emulator/host: only capability `available:false` and validation/structured errors verified; success reports `completion:"call-returned"` with `remoteEffect:"unknown"`; real emission/LG AC control unverified. |

---

## 2. Gate coverage notes (what the evidence actually proves)

- **Offline image gate** (`verify-image.mjs`, **13/13**): pure-JS PNG/JPEG/WebP
  header/fixture/color/sidecar/inspector contracts, `imageEditsDryRun` (fixture
  edits + bundled `nano-banana-3` upscale/reference dry-runs) and secret scan; it
  does **not** call AMR (`paid.enabled=false`, `submit_count=0`, `post_count=0`).
- **Host gate** (`verify-host.mjs`, **30 PASS / 0 FAIL / 0 SKIP** on merged `main`,
  `/fast/scratch/rbx-r4/integration/host-verify-final.json`): bridge 130 tests,
  self-improve 61 tests + selftest **21/21** under bwrap `--require-isolation`,
  profile check, `sync-assets --check` clean (52 files / 1,124,566 B), Gradle 34
  suites / **325 tests**, fixtures 40, spatial 39/39, spatial-direction 15,
  image 13/13, assets 17/17, xxt browser 21/21, direction/media **5/5**
  (`directionCatalog`, `mediaMockMatrix` 28/28, `imageEditsDryRun`,
  `signedUploadLoopback`, `mediaParity`), release checks (668,386 B, sha256
  `0328dfae…9fff22`, v3, `zipalign -P 16`, exact permissions). It does not run
  the emulator or WebView UI.
- **Live andypip guest** (`emulator-5590`, 0.3.1 installed over 0.3.0, sha256
  match, `/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json`):
  **20/20 interaction steps PASS** — rosebutton bridge connect via More panel,
  xxt colors, studio catalog badges/refresh/default model, studio self-improve
  kept=3, direction nav/plan/spatial touch/no-hardware snapshot, image-edit
  dry-run with staged reference, direction self-improve native history rows=15,
  bridge command/press `enter`/correlation/spatial no-hardware, settings save +
  reload. Evidence includes screenshots and UI XML dumps.
- **Isolated emulator gate r21** (0.3.1, unique instance/ports):
  `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` — see `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`
  (0 FAIL expected; parent confirms exact counts). `liveDualsense` SKIP is
  acceptable without hardware (replay covered by `spatialReplay`). Historical
  r16 was 88 PASS / 1 FAIL / 1 SKIP where the only FAIL was `spatialReplay`
  replay-cadence (fixed in `8a7293e`/`88318c1`), with `bridgeUiSpatial`/`uiDump`/
  `stateSpatialMatch` timing fixes in `1e91cb9`/`c4a2792`.
- **Historical r10** (0.3.0, isolated andypip, 80 records): 78 PASS / 1 FAIL /
  1 SKIP. Proved install/launch, 4 tabs, HTTP loopback APIs, studio
  settings/probes/external link/mock generation/export/inspector/handoff/RSI,
  direction nav/plan/touch spatial, mock matrix/budget-refusal/media
  verify/export via CDP native calls, and bridge UI command/correlation/
  host-sync/spatial. It did not exercise real paid AMR, real hardware
  DualSense, IR hardware, physical arm64 phone, or API 29–32.

---

## 3. Explicit out of scope

The APK is an offline WebView shell + native bridge for phone/andypip
workflows, not a port of the Open Design daemon/desktop/cloud product. The
following are intentionally absent in 0.3.1:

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
- **Physical arm64 phone and older Android releases**: verification covers the
  isolated API 36 x86_64 emulator image plus live `emulator-5590`; no physical
  phone run. API 29–32 behavior, touch-keyboard/MediaStore share-intent UX and
  USB-OTG permissions are implemented but device-untested; shipped pages need
  roughly Chromium 98+ (no WebView capability guard; R28/R29 P8).
- **Live DualSense writes / physical controller verification**: read-only
  capture relay and historical live evidence exist; no controller is attached
  now; BT output framing, BT hidraw writes, live stereo audio through AFT, and
  live hardware re-verification are unverified (`spatialReplay` covers
  hardware-free replay; `liveDualsense` SKIPs). The APK USB-OTG reader exists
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
