# Round-4 showcase — rosebuttonapk

**Status at time of writing:** the verified baseline is the **0.3.0** release
(`main` @ `7dfeac8`, 652,390 B, sha256
`c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`). Round-4
code slices L1–L6 are being implemented in parallel worktrees. Every claim
below is labelled:

- **MEASURED** — present in surviving evidence files or command output cited
  in the row;
- **SOURCE** — read from repo source/config/docs;
- **INFERENCE** — derived, not directly executed;
- **round-4 (pending merge/final L6 verification)** — contract intent from
  `/fast/scratch/rbx-r4/ROUND4-CONTRACT.md`; not in 0.3.0 and not yet measured
  on a merged 0.3.1 build. The round-4 release identity is **0.3.1**
  (`versionName 0.3.1`, `versionCode 6`),
  `dist/rosebuttonapk-0.3.1-release.apk`, budget ≤ 700,000 B; **final bytes and
  sha256 are `PENDING_L6_BUILD`** and must not be guessed.

Companion docs: [`docs/SURFACES.md`](SURFACES.md) (surface → APK → gate matrix
and out-of-scope list) and [`docs/SERVICING.md`](SERVICING.md) (host relay,
local-model, settings/secrets, phone-relay recipe and day-2 operations).

Evidence roots:

- `/fast/scratch/rbx-r4/baseline/host-verify.json` — 26/26 host checks
  (107 bridge tests, 48 self-improve tests, selftest 20/20, 39/39 spatial
  fixtures, 28/28 media dry-runs, profiles, 32 Gradle suites / 252 tests,
  release APK checks)
- `/fast/scratch/rbx-r4/baseline/image-verify.json` — 12 pass / 0 fail /
  0 skip offline image checks
- `/fast/scratch/rbx-r4/baseline/direction-media-verify.json` — 3/3 checks
- `/fast/scratch/rbx-r4/baseline/selfimprove/selftest.json` — 20/20 checks
- `/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json` — last 0.3.0
  isolated emulator gate (80 records: 78 PASS / 1 FAIL / 1 SKIP)
- `/fast/scratch/rbx-r3/evidence/live-dualsense.json` — 2026-12-19 read-only
  live relay PASS (historical; no controller now)
- `/fast/scratch/rbx-r4/evidence/live-andypip/` — L6 wave-1 live-guest
  inspection artifacts (0.3.0 side-loaded on live emulator-5590)
- recon notes `/fast/scratch/rbx-r4/recon/R*.md` (cited as `Rxx`)

---

## 0. Evidence table

| Feature | Surface | Evidence file | Measured result | Limitation |
|---|---|---|---|---|
| **1. Image generation (OpenDesign/AMR)** | Studio `#section-generate` / Direction kind `image`; `openDesignCatalog/DryRun/Submit/TaskStatus/ImageList/ImageMeta/ExportImage`; same-origin `/opendesign/generated/<id>`; xxt handoff | `baseline/image-verify.json`; `baseline/host-verify.json`; `emulator-verify-r10.json`; paid sidecar `/fast/scratch/rbx-r3/probe/R09YtchanMetadataDisclosure/red-square.png.generation.json` | **MEASURED:** catalog 28 models / 8 kinds (`catalogVersion 44110efe…`, 10 image); offline image gate 12/12; 28/28 dry-runs; r10 `studioGenerateMock`, `studioExportSave`, `studioImageMeta`, `studioInspectorLoad`, `xxtHandoff` PASS; paid artifact 2026-12-17 task `mit_yk9cax90thvd4fei58hfsnru`, 828,365 B, sha256 `af7b3064…`, `#f60203` center | r10 uses a **loopback mock AMR**, not paid AMR; paid artifact was host-side `opdomp_image`; later paid calls blocked HTTP 402 `insufficient_balance`; image edits/refs UI is round-4 pending; image submit exempt from budget ledger |
| **2. Guarded recursive self-improvement** | Studio `#section-self-improve`, Direction `#section-self-improve`; `web/self-improve/engine.mjs`; `selfImproveHistory`/`saveSelfImproveHistory`; `GET /self-improve`; host `tools/selfimprove/run.mjs` | `baseline/host-verify.json`; `baseline/selfimprove/selftest.json`; `emulator-verify-r10.json`; `tools/selfimprove/fixtures/color-golden.json`; R07 | **MEASURED:** 4 base + 2 extended strategies; 77-text golden digest `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`, canonical bytes `506724`; 48 tests; selftest 20/20; r10 `studioSelfImprove` kept=2 guardFailures=0 history=native entries=2; bwrap 0.13.1 isolation blocks repo read/write under `--require-isolation` (R07) | Studio base reaches 2/6 strategies; Direction reaches 3/6 and lacks native history persistence in 0.3.0; engine is frozen/no eval; host isolation mandatory only with `--require-isolation`; round-4 L3/L4 changes pending |
| **3. Spatial from DualSense + touch fallback** | Bridge tab spatial panel; Direction `#section-spatial` (DualSense snapshot/apply + 3×3 touch fallback + normalized coords); `spatial()`, `spatialWindow(ms)`, `directionSpatial()`; `GET /spatial?window_ms=N` | `baseline/host-verify.json`; `emulator-verify-r10.json`; `/fast/scratch/rbx-r3/evidence/live-dualsense.json`; README/`R17`/`R32` (2026-12-16 correlation) | **MEASURED:** 39/39 fixture parity (Kotlin/host/JS), spatial-direction 10/10, extensions `yaw_delta_deg`/`orientation_quaternion`; 2026-12-19 live relay PASS, hidraw12, 250 reports captured at 250.43 Hz, `/spatial` matches reference; r10 `bridgeUiSpatial` + `directionUiSpatial` (touch source) PASS | r10 `liveDualsense` SKIP (no hardware/`RBAPK_LIVE_DUAL` unset); 2026-12-16 hidraw12 correlation (501 reports, r=0.8675) is historical SOURCE with no retained evidence artifact; BT output framing/hidraw writes and live stereo audio unverified; round-4 L4 guards pending |
| **4. Deployment wiring & servicing configurations** | Studio `#section-settings` (7 fields, save/reload, probes, external links); `settings()`, `saveSettings()`, `probeServices()`; `GET /settings`, `/services`; 23 loopback paths / 24 method+path pairs; profiles (`profiles/android.toml`) | `emulator-verify-r10.json` (`httpSettings`, `httpServices`, `studioSettingsSave`, `studioProbeServices`, `studioExternalAllowlist`, `bridgeUiHostSync*`, `httpProfile`); `baseline/host-verify.json` (`profileCheck`, 252 Gradle tests, 107 bridge tests); `SettingsTest` (12), `BridgeSyncHostTest` (4) | **MEASURED:** `rosebutton.settings.v1` sanitized response; write-only secrets in Keystore AES-256-GCM (`v1:` envelope); 5 free GET probes; 3 profiles / 21 controls + 21 `_long`; same-origin Bearer only; r10 settings save `hasApiKey=true hasToken=true`, probe entries=2 | Base 0.3.0 does not clear secrets on origin change (R18 F1) and legacy routes still wildcard CORS with no Host/Origin/Content-Type guard (R31 S1); Host/JSON/Origin hardening, origin-bound secret clearing, `::1` NSC are round-4 L1 pending; `openDesign.model` unused in base |
| **5. APK on andypip interactability** | 4 tabs (`rosebutton`, `xxt`, `bridge`, `studio`) + `direction` sub-page; isolated emulator gate `verify-emulator.sh`; live guest inspection | `emulator-verify-r10.json`; `/fast/scratch/rbx-r4/evidence/live-andypip/` (L6 wave-1) | **MEASURED:** r10 **78 PASS / 1 FAIL / 1 SKIP** (80 checks); 4 tabs tappable; boot 15.4 s; cold `am start -W` TotalTime 454 ms; live guest 0.3.0 install Success on emulator-5590, 4 tabs/screenshots captured | r10 FAIL is `bridgeUiPress` (exact detail below); r10 SKIP is `liveDualsense`; no physical arm64 phone; live guest 0.3.1 install/gate pending L6 |
| **6. Minimal packaging / release** | `app/build.gradle.kts`; `tools/package-release.mjs`; `dist/rosebuttonapk-0.3.x-release.*`; `verify-host.mjs` release checks | `baseline/host-verify.json` (`releaseApkExists/Size/Entries/Metadata/Signature/Zipalign/Badging`); `docs/RELEASE.md`; R23 | **MEASURED 0.3.0:** 652,390 B (budget ≤ 700,000, headroom 47,610 B), 63 entries, 0 `lib/`, R8, `useLegacyPackaging=true`, perms `INTERNET`+`TRANSMIT_IR`, v3, minSdk 29 / targetSdk 36, debuggable=false. **Round-4 0.3.1:** versionName 0.3.1, versionCode 6, `dist/rosebuttonapk-0.3.1-release.apk`, budget ≤ 700,000 B; **bytes/sha = PENDING_L6_BUILD** | 0.3.0 has only 47,610 B headroom; no arm64 physical install; API 29–32 unverified; no byte-reproducibility gate; fresh 0.3.1 artifact and gate pending L6 |
| **7. Round-4 delta** | L1 loopback/security/settings; L2 image edits/refs/meta/store/export; L3 web surfaces; L4 spatial/RSI engine+driver; L5 profiles/gates/docs; L6 harness/packaging/release | `/fast/scratch/rbx-r4/ROUND4-CONTRACT.md`; R01–R32 | **round-4 (pending merge/final L6 verification)** — see §6 for the slice-by-slice delta | Nothing in §6 is measured in a merged 0.3.1 build yet; final gate counts, size and sha256 follow the final L6 build |

---

## 1. Image generation (OpenDesign/AMR)

### End-to-end flow (base 0.3.0)

1. **Catalog**: bundled `web/studio/models.json` = `assets/studio/models.json`
   (sha256 `d6c576f84b4daa49945e83129096c01e82f32e38eae7312ed9ddd36a2097b2fb`,
   `schemaVersion: 2`, `catalogVersion
   44110efe562c18a1dbb11f9e3a6e188ed31930c42282022af9fdecb6e9e8ffe5`,
   `generatedAt 2026-12-19T00:21:52Z`): **28 entitled models / 8 kinds** —
   image 10, video 10, audio_speech 2, 3d_generations 2, audio_music 1,
   audio_sound_effects 1, audio_generations 1, world_generations 1;
   `defaultModel = gpt-image-2.6-flare`; default options
   `{output:{aspect_ratio:"1:1",resolution:"1K"},quality:"low",output_format:"png",n:1}`
   (MEASURED `jq`, `baseline/host-verify.json` `directionCatalog`, r10
   `httpOpenDesignCatalog`: `source=bundled version=44110efe… models=28
   flare=present`; SOURCE `web/studio/models.json`).
2. **Free dry-run**: local schema/pair validation and exact body/route
   (`POST .../images/generations`; `.../images/edits` for edits) with estimated
   price; no network spend (SOURCE `OpenDesignWire.dryRun`, `R02`).
3. **Confirmed submit**: Studio requires the explicit confirmation checkbox;
   one POST with a fresh `Idempotency-Key`, no automatic replay; image submits
   are confirm-only and exempt from the direction budget ledger (SOURCE
   `OpenDesignService`/`GenerationBudget.kt`; MEASURED r10 `studioGenerateMock`
   uses `POST:/images/generations:match/200=1`).
4. **Poll**: same-task GET with retry only on retryable GET responses (429/5xx,
   max 3 retries, delays 2 s/4 s/8 s); terminal `outcome_unknown` maps to the
   stop gate (SOURCE `OpenDesignTransport.pollTask`; `OpenDesignTransportTest`).
5. **Signed asset download without Authorization**: HTTPS signed URL (loopback
   HTTP allowed only when the API base is loopback; `10.0.2.2` never accepted),
   no `Authorization`/`Cookie`/`Idempotency-Key`, no redirects; 302 → asset
   error (SOURCE `OpenDesignTransport.downloadAsset`; MEASURED
   `OpenDesignTransportTest`; r10 mock `GET:/asset/sample.png:none/200=1` — no
   auth header sent).
6. **Verify and store**: magic/MIME sniff, dimensions, streamed SHA-256
   recomputed on the stored file, atomic move, app-private
   `filesDir/generated/<id>/`, sidecar `schema_version:1` (README labels the
   image sidecar `rosebutton.generated.image.v1`; `synthetic:true`,
   prompt/request/model/task/output sha256/dims) (SOURCE
   `OpenDesignService.finishStoredMedia`,
   `GeneratedImageStore.kt`; MEASURED `GeneratedMediaStoreTest`,
   `GeneratedImageRouteTest`, r10 `studioImageMeta`:
   `sha256=e0fc267d… 200×200 sidecar=present`).
7. **Same-origin preview**: served only by the WebView asset origin at
   `https://appassets.androidplatform.net/opendesign/generated/<id>` (id regex,
   traversal guards, GET/HEAD, Range for video/audio, `Cache-Control: no-store`);
   the loopback server returns 404 for this prefix (SOURCE
   `GeneratedImageStore.kt`, `MainActivity.kt`; MEASURED r10
   `imageRouteGuard`/`imageRouteTraversal` test the loopback 404; the WebView
   route is exercised indirectly by `studioGenerateMock` preview and
   `xxtHandoff`, per R03). Round-4 L2 caches SHA-256 validation to avoid
   re-hashing files on every request.
8. **Export/share**: Studio Save writes the image to MediaStore
   (`Pictures/rosebutton/image.png`) and the sidecar to Downloads
   (`Download/rosebutton/image.png.generation.json`) — MEASURED r10
   `studioExportSave` PASS with those exact device files. Share
   (`ACTION_SEND` chooser via `openDesignExportImage`) is implemented but **not
   executed by any gate** (R05: r10 only asserts the literal `Share` text in the
   UI dump); base inserts a persistent public MediaStore copy before the
   chooser and does not clean it up on failure/cancel. Export hygiene for
   chooser failure, MIME matching and duplicate names is round-4 L2 pending.
9. **Inspector / xxt handoff**: the generated image loads into the studio
   inspector (43 notations, palette, 3×3 region means) and “Parse in xxt” opens
   `?handoff=/opendesign/generated/<id>` (r10 `studioInspectorLoad`:
   `r4fixture 200×200 px palette present`; `xxtHandoff`:
   `source=f01b502f-b3aa-4ddd-8102-e900ec104831 rgba(40,40,40,255) #282828`).

### Offline image verification (`verify-image.mjs`, 0.3.0 baseline)

| Check | Label | Observed result | Limit |
|---|---|---|---|
| `fixturesPresent` | MEASURED | 5 golden fixtures + `catalog-flare.json` present, sha256/bytes match | Fixture catalog is not the shipped 28-model catalog |
| `pngDecodeGolden` | MEASURED | 5 golden fixtures decoded exactly; interlaced rejected | Pure JS independent decoder, not Android PNG stack |
| `pngNegativeCases` | MEASURED | 8 malformed PNG cases rejected with meaningful errors | — |
| `sampleDecodeGolden` | MEASURED | `sample.png` 200×200 RGB8 sha256 + 5 golden points exact | — |
| `colorParity` | MEASURED | registry = 43 exact order; 6 RGBA rows × 43 rows (36 golden text assertions) | Studio inspector parity covered separately |
| `xxtPngStraightAlpha` | MEASURED | straight-alpha PNG decode across 6 fixtures | Emulator WebGL1 blocklisted → premultiplied canvas fallback in xxt (R29 P6) |
| `syntheticGeneratedContract` | MEASURED | 1024×1024 RGB8 PNG encoded/decoded in 92 ms (< 5000 ms), center delta 6 ≤ 32, reject 255 > 32 | Synthetic fixture, not AMR output |
| `mockAmr` | MEASURED | `catalog-flare.json` validated (15 aspect/resolution pairs, low default, png, pricing low `$0.008704`, route) | Mock catalog differs from shipped prices |
| `jpegWebpHeaderContracts` | MEASURED | 6 valid PNG/JPEG/WebP vectors; inspector sniff agrees 6/6; 23 malformed rejected | Header-level only |
| `generatedAssetSidecarContract` | MEASURED | 3 valid sidecars; 17 negative cases rejected; 256 KiB cap; secret/URL scan | JS mirror, not Kotlin-generated sidecar input |
| `studioInspectorParity` | MEASURED | palette, alpha stats, 3×3 region means, sample, analyze, 43-notation rows exact | Imports synced minified asset |
| `secretScan` | MEASURED | Evidence JSON free of dummy token/authorization marker/API key patterns | — |

Totals: **12 pass / 0 fail / 0 skip**; `paid.enabled=false, submit_count=0,
post_count=0` (MEASURED `baseline/image-verify.json`; `baseline/host-verify.json`
`imageVerify`). Default gates make **no paid or live calls**; `--live-free`
(anonymous catalog GET; requires `RBAPK_IMAGE_API_BASE` +
`RBAPK_IMAGE_API_KEY`) and `--paid --confirm-spend` are opt-in and were not
run (SOURCE `tools/verify/verify-image.mjs`).

### Emulator r10 evidence (0.3.0 release APK, isolated andypip)

| Check | Label | Result detail |
|---|---|---|
| `studioGenerateMock` | MEASURED | `mock provider generation: ok mock task task_mock_r4 succeeded asset sidecar present; ok entries=5 POST:/images/generations:match/200=1 GET:/images/tasks/task_mock_r4:match/200=1 GET:/asset/sample.png:none/200=1` |
| `studioExportSave` | MEASURED | `ok export saved MediaStore image + sidecar uris; device files: /sdcard/Download/rosebutton: image.png.generation.json /sdcard/Pictures/rosebutton: image.png` |
| `studioImageMeta` | MEASURED | `ok openDesignImageMeta sha256=e0fc267db5f0… 200×200 sidecar=present` |
| `studioInspectorLoad` | MEASURED | `ok inspector loaded r4fixture 200×200 px palette present` |
| `xxtHandoff` | MEASURED | `ok xxt handoff source=f01b502f-b3aa-4ddd-8102-e900ec104831 rgba(40,40,40,255) #282828` |
| `httpOpenDesignCatalog` | MEASURED | `ok source=bundled version=44110efe562c18a1dbb11f9e3a6e188ed31930c42282022af9fdecb6e9e8ffe5 models=28 flare=present` |

The r10 generation flow uses a loopback mock AMR server; it does not prove
paid provider behavior or a real signed asset redirect.

### Paid AMR artifact (2026-12-17, host-side) and credit limitation

| Field | Label | Value |
|---|---|---|
| Tool / transport | SOURCE (`red-square.png.generation.json`) | `opdomp_image`, `transport:"native"` (host-side `opdomp_image`, not the APK) |
| Model / task | SOURCE | `gpt-image-2.6-flare`; task `mit_yk9cax90thvd4fei58hfsnru`; started `2026-12-17T00:56:27Z`, finished `2026-12-17T00:56:44Z` |
| Output | SOURCE + MEASURED README | 828,365 B, 1024×1024 PNG, sha256 `af7b30646793e1fd8c3b28a594e2b6480f7a82127dc6793b5f6be1d90e1ba8d1`; sidecar `synthetic:true`, `evidence:"empirically_tested"` |
| Sampled color | SOURCE README | `#f60203` at center (512,512); `#f50203` at (256,256) |
| Limitation | SOURCE README / R03 | Host-side artifact, not generated inside the APK; round-3/4 live paid calls from the APK were blocked by **HTTP 402 `insufficient_balance`**; no API key is embedded in the APK; no paid call is in default gates |

### Round-4 image generation delta (pending)

**round-4 (pending merge/final L6 verification):** L2 fixes `watermark` on
image models that publish it, consistent gif/svg rejection, `estimated_usd`
× `n` and pixel-tier pricing, entitled-catalog submit authority and
`openDesign.model` default, adds `openDesignStageReference`, whitelists
`/media/meta`, makes sidecar provenance honest for loopback mocks, fixes
export/share MediaStore hygiene and caches generated-media validation;
L3 adds direction image edits/upscale/reference/mask/markup controls
(`gen-edit-toggle`, `gen-ref-file`, `gen-ref-list`, `gen-mask-file`,
`gen-task` where applicable), min/max option specs, output-format filtering,
strict PNG error propagation and catalog refresh/model default.

---

## 2. Guarded recursive self-improvement

### Strategies (frozen, no runtime code generation/eval)

| Strategy | Target | Kind | Label |
|---|---|---|---|
| `color-memo-v1` | color | base (frozen) | Memoized color parse/format |
| `pixel-cache-v1` | pixel | base (frozen) | Cached RGBA pixel sampling |
| `pixel-slice-v1` | pixel | base (frozen) | Lazy base64 pixel slice |
| `pixel-sextet-v1` | pixel | base (frozen) | Direct-sextet pixel cache |
| `cover-grid-v1` | cover | extended | Memoized 8×8 cover grid |
| `palette-extract-v1` | palette | extended | Memoized exact-byte top-8 palette |

SOURCE `web/self-improve/engine.mjs` (`STRATEGIES`, `listStrategies()` returns
the base 4 by default and all 6 with `{extended:true}`). The engine is a
single zero-import ESM module with no dynamic eval and no network. Guards
compare canonical JSON (rejecting NaN/Infinity/-0/undefined/accessors/holes/
cycles), test mutation safety, run timed interleaved blocks, and keep a
candidate only if every guard passes and it beats baseline by 5%; failures
revert.

### Golden corpus and baseline measurements

| Item | Label | Value |
|---|---|---|
| Color golden corpus | SOURCE `tools/selfimprove/fixtures/color-golden.json` + corpus | **77 texts**; digest `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`; canonicalBytes **506724**; `corpusSha256 acee14641c5b9583dd67c05f1f36e430fedcaf3c44414216703dffe21c10d0d0` |
| Host self-improve tests | MEASURED `baseline/host-verify.json` | **48 tests, 48 pass, 0 fail, 0 skipped** |
| Adversarial selftest | MEASURED `baseline/selfimprove/selftest.json` | **20/20 checks ok** (engine adversarial, host golden parity, clean candidate keep, extended 6/6 keep, golden/tamper, slow candidate reverted, mutation-unsafe cache rejected, stateful timed result rejected, spoofed stdout rejected, primitive tamper, throwing/timeout, 37-notation coverage, tampered color core, isolation-required unavailable, nonfinite metrics, pixel fixture tamper, corrupt history fail-closed) |
| In-APK studio | MEASURED r10 `studioSelfImprove` | `kept=2, rejected=0, guardFailures=0 history=native table=present; native history entries=2 keptEntries kept>=1` |
| In-APK history storage | SOURCE `SelfImproveHistory.kt` | `{schema:"rosebutton.selfimprove.v1",entries:[...]}`, ≤64 entries, 64 KiB cap, secret-like keys rejected, corrupt history fails closed without overwriting |
| Host isolation | MEASURED R07 (host bwrap `0.13.1`) | `--require-isolation` runs under bwrap: repo read/write blocked, exit 0; `--no-bwrap` fallback escapes (`ESCAPED:read-repo,write-lane`) and fails when isolation is required |

Note on the baseline selftest: the 20/20 result is the **round-4 baseline**
(`/fast/scratch/rbx-r4/baseline/selfimprove/selftest.json`). Round-4 L4 hardens
the engine/driver (Proxy rejection, `pixel-sextet-v1` invalid probes,
primitive snapshotting, committed golden pin, `--out` default, isolation
reporting, additional tests); **the final selftest composition/count after L4
merge is round-4 (pending merge/final L6 verification)**. The baseline
`verify-host.mjs` runs the selftest without `--require-isolation`; round-4 L4
keeps bwrap behavior and reports the isolation mode, with gate wiring to be
confirmed after merge (R07/R32).

### Limitations (base 0.3.0)

- The in-APK engine evaluates **frozen prepackaged strategies only**; it never
  synthesizes, `eval`s or dynamically imports candidate code.
- Studio base clamps rounds to 1–3 and in practice runs color + pixel-cache
  (2/6 strategies); Direction base evaluates color + cover + palette (3/6,
  no pixel fixture) and does **not** persist history through
  `selfImproveHistory`/`saveSelfImproveHistory` (no `si-history`/`si-storage`
  in direction base). Round-4 L3 makes all 6 strategies reachable and wires
  direction history persistence (`si-history`, `si-storage`), pending merge.
- Browser `performance.now()` resolution can be too coarse for the cached
  pixel sampler; Studio honestly retries with raised iterations and falls back
  to color-only with a visible note instead of fabricating a clock.
- The host driver's bwrap isolation is mandatory only with
  `--require-isolation`; default baseline `verify-host.mjs` did not pass it.
  The host driver/worker/bwrap/bench protocols are host-only, not inside the
  APK. Network denial inside bwrap was not probed (R07).

---

## 3. Spatial from DualSense + touch fallback

### Parity, route and extensions (base 0.3.0)

| Item | Label | Value |
|---|---|---|
| Report fixtures | MEASURED `baseline/host-verify.json` | 40 `.hex` files: 39 report fixtures × 50 lines + `calibration.hex`; CLI fixture parity 7 fixtures; **39/39** fixtures match golden text + snapshot (tol 1e-9) in Kotlin/host/JS |
| Bridge tests | MEASURED | `dualsenseBridgeTests` 107/107 (spatial 13, spatial-direction 10, reports 11, server 12, etc.) |
| Spatial-direction | MEASURED | `spatialDirectionTests` 10/10; 18 byte-exact fixtures; parity Kotlin `SpatialDirection.kt` ↔ JS `spatial-direction.mjs` |
| Native / HTTP surface | SOURCE `Spatial.kt`, `BridgeRuntime.kt`, `BridgeHttpServer.kt` | `spatial()`, `spatialWindow(ms)`, `directionSpatial()`; `GET /spatial` returns `{ok:true,text,spatial}` or `{ok:false,code:"E_NO_DATA"}`; `?window_ms=N` (alias `windowMs`, clamped 20..2000 ms, invalid → 400 `E_ARGUMENT`); `/state.spatial` matches `/spatial` |
| JSON extensions | SOURCE `Spatial.kt:207-208`, `spatial.mjs:223-224` | `yaw_delta_deg`, `orientation_quaternion`, `tilt_from_flat_deg`, `motion_magnitude_g`, `rotation_magnitude_dps` inside `extensions` |
| Touch fallback | MEASURED r10 `directionUiSpatial` | `3×3 touch cell tap -> native directionSpatial source=touch focal/crop rendered` |
| Bridge UI spatial | MEASURED r10 `bridgeUiSpatial` | `ok spatial window_ms=350 flat face up rate/reports present`; `httpSpatial`/`stateSpatialMatch` PASS |

### Live DualSense evidence

| Evidence | Label | Result |
|---|---|---|
| 2026-12-19 read-only live relay (`/fast/scratch/rbx-r3/evidence/live-dualsense.json`) | MEASURED (historical; file retained) | `status:"PASS"`; `generated_at 2026-12-19T00:37:51.541Z`; `source:"hidraw"`, `hidraw:"hidraw12"`; `reports_captured: 250`, `captured_rate_hz: 250.42798041279056` (~250.43 Hz); `forwarded: 250`; APK physics `count=50, rate_hz=250.0417, pitch_deg=11.557, roll_deg=0.246, tilt="flat face up"`; `spatial.details_equal=true`, `reference_equal=true`, `state_spatial_equal=true`, `pose_delta_deg=0`; `detail: "live relay verified: 250 reports forwarded, 250.0 Hz, /spatial matches reference"` |
| 2026-12-16 USB DualSense on `/dev/hidraw12` (README / R32; evidence artifact not retained) | SOURCE (historical MEASURED in README) | `measure correlate --device auto --left 140 --right 90 --cycles 2 --on-ms 250 --off-ms 350` captured **501 reports / 501 IMU samples at 250 Hz**; `accel_variance_g2` correlated with rumble **r=0.8675** at 100 ms lag; gyro magnitude r=0.422 at 90 ms lag |
| r10 emulator `liveDualsense` | MEASURED | **SKIP** — `disabled (set RBAPK_LIVE_DUAL=1 to enable read-only live capture relay)`; no controller attached at recon |

### Limitations and round-4 delta (pending)

- No DualSense is attached now; the live evidence above is historical and not
  reproducible without hardware. r10's `liveDualsense` skip is expected.
- **BT output framing and BT hidraw writes remain hardware-unverified**; live
  stereo audio from the controller through AFT was not captured
  (`audio.via="none"` in the live correlation). The APK USB-OTG reader exists
  but was not exercised on a physical phone.
- **round-4 (pending merge/final L6 verification):** L4 adds a
  `yaw_delta_deg` gap/regression guard (100 ms gap/1-tick regression),
  wall-clock staleness guard (`age_ms`/`stale` or `E_NO_DATA`), feature `0x05`
  CRC validation, out-of-order timestamp sorting, geometric pole
  corroboration, Kotlin/JS trim/subnormal parity and host bridge tests;
  L3 fixes direction `snapshot` omission and DualSense mode reachability;
  L6 wires hardware-free `--replay-hex` into the emulator gate.

---

## 4. Deployment wiring and servicing configurations

Full operational recipes (systemd user unit, udev/hidraw permissions, phone
`adb reverse`, local-model probe-only note, reset/upgrade procedures) are in
[`docs/SERVICING.md`](SERVICING.md).

### Settings schema and write-only secrets

| Item | Label | Value |
|---|---|---|
| Schema | SOURCE `Settings.kt` | `rosebutton.settings.v1`; fields `openDesign.{baseUrl,model,apiKey}`, `hostRelay.{url,token}`, `localModel.url`, `probeTimeoutMs`; sanitized response exposes only `openDesign.{baseUrl,model,hasApiKey}`, `hostRelay.{url,hasToken}`, `localModel.url`, `probeTimeoutMs` |
| Defaults | SOURCE `OpenDesignUrls`, `Settings.kt` | `openDesign.baseUrl = https://amr-link.open-design.ai/api/v1/media`; `openDesign.model = gpt-image-2.6-flare`; `hostRelay.url = http://10.0.2.2:5189`; `localModel.url = ""`; `probeTimeoutMs = 2000` (clamp 500..5000) |
| Save semantics | SOURCE + MEASURED `SettingsTest` (12 tests) | Omitted/`null` secret keeps; `""` clears; non-empty replaces; flags `openDesign.model`; rejects unknown fields; rollback best-effort; storage failure → `E_STORAGE` → `E_SECRET_STORE` fail-closed |
| Secret encryption | SOURCE `AndroidBridgeBackends.kt:37-133` | `MODE_PRIVATE` prefs for non-secrets; secrets encrypted with AndroidKeyStore AES-256-GCM key alias `rosebutton.settings.v1` (256-bit, GCM/NoPadding, 12-byte IV, `v1:<base64(iv\|\|ct)>`, `setUserAuthenticationRequired(false)`, randomized encryption); decrypt failure returns absent fail-closed |
| Origin binding | MEASURED r10 `bridgeUiHostSyncUnauth/Token/Mismatch` + SOURCE `BridgeRuntime.syncHostJson`; **round-4 pending** | Base 0.3.0 sends `Authorization: Bearer <relay token>` only when target origin equals configured `hostRelay.url` origin (mismatch detail: `E_HOST 401 without cross-origin token`; token not echoed); `OpenDesignTransport` sends provider Bearer only to the provider origin. **Base 0.3.0 keeps old secrets when the origin changes (R18 F1 MEASURED); round-4 L1 must clear the API key/token on origin change, fail-closed, with `secretCleared`/`ok` in the save result (pending merge)** |

### Five free probes (`probeServices`, GET only)

| Probe | URL / auth | Label / evidence |
|---|---|---|
| `openDesign` | `openDesign.baseUrl + /models?expand=schema&include_audio=true`; Bearer key if set; skipped (`E_OFFLINE`) without key | SOURCE `OpenDesignService.kt:1128-1135`; r10 `studioProbeServices` entries=2 (`*:/models:match/200=1`) |
| `publicCatalog` | `https://amr-api.open-design.ai/api/v1/public/media/catalog`; anonymous | SOURCE `OpenDesignTransport.kt:24`; r10 `httpServices` |
| `hostRelay` | `hostRelay.url + /health`; Bearer relay token if set; requires JSON object with `ok != false` | SOURCE `OpenDesignService.kt:1146-1153`; r10 `studioProbeServices` (`*:/health:match/200=1`) |
| `localModel` | `localModel.url + /health`; **no auth**; configured only when URL non-empty; probe-only (no generation) | SOURCE `OpenDesignService.kt:1155-1162` |
| `loopbackBridge` | reads in-process `BridgeRuntime.httpListening`; no network | SOURCE `OpenDesignService.kt:1164-1169` |

Envelope: `{ok:true, checked_at, services:{...}}`; per-entry fields whitelisted
to `configured, ok, status, latency_ms, error`; total budget 20 s
(`PROBE_TOTAL_BUDGET_MS`), per-response cap 4 MiB, GET only, no redirects
following auth, no secret/URL echo (SOURCE `OpenDesignService.kt:1096-1173,
1694-1770, 1844-1848`; MEASURED r10 `httpServices`: `services=openDesign,
publicCatalog,hostRelay,localModel,loopbackBridge
checked_at=2026-12-19T03:23:36Z`; unit tests `probeServicesUsesFreeReadsOnlyAndSanitizesOutput`,
`probeServicesStopsAtTotalBudgetAndReportsETimeout`,
`probeServicesShrinksPhaseTimeoutToRemainingBudget`). Round-4 L2 adds an
additive `motion` entry (no network) reporting DualSense/IMU availability
(pending merge; final probe count will become 6 if merged).

### Profiles and loopback routes

| Item | Label | Value |
|---|---|---|
| Profiles | MEASURED `baseline/host-verify.json` `profileCheck: ok, profiles=3`; r10 `httpProfile` (`profile=android profiles=3 mappings=21 cross=android:key:enter`) | `profiles/android.toml`: `profiles = 3`, `long_press_ms = 750`, **21 controls + 21 `_long`** (42 button keys), launchers (`godspeed`), lightbar/rumble/touchpad/stick_mouse/scroll/gyro tables; byte-identical copy at `app/src/main/assets/profiles/android.toml` |
| APK loopback routes | MEASURED r10 HTTP checks + SOURCE `BridgeHttpServer.kt`; r10 `BridgeHttpTest` 9 tests | **23 distinct paths / 24 method+path pairs**: 15 legacy (10 GET + 5 POST; `/correlation` is GET+POST) + 4 direction/media GET + 2 IR (`GET /ir/status`, `POST /ir/transmit`) + 3 protocol GET (`/clock`, `/events`, `/tmux/dictionary`) |
| Loopback CORS/auth | SOURCE + MEASURED r10; **round-4 pending** | Base: legacy unauthenticated + `ACAO:*`; protocol/IR strict Origin allowlist (`https://appassets.androidplatform.net`, loopback `http://127.0.0.1`/`localhost`, or absent) with `Vary: Origin`/PNA; `/ir/transmit` requires JSON. **round-4 L1 (pending merge): loopback-only Host check, JSON Content-Type on POST, Origin allowlist on POST, no wildcard CORS for `/settings`/`/services`** |
| Generated media route | SOURCE + MEASURED r10 `studioGenerateMock`/`xxtHandoff` | Same-origin `https://appassets.androidplatform.net/opendesign/generated/<id>` GET/HEAD only, Range for video/audio, not exposed on loopback (404) |

### Emulator wiring evidence (r10, 0.3.0)

| Check | Label | Result detail |
|---|---|---|
| `httpSettings` | MEASURED | `ok schema=rosebutton.settings.v1 model=gpt-image-2.6-flare hasApiKey=false hasToken=false localModelUrl="" probeTimeoutMs=2000` |
| `httpServices` | MEASURED | `ok services=openDesign,publicCatalog,hostRelay,localModel,loopbackBridge checked_at=2026-12-19T03:23:36Z` |
| `studioSettingsSave` | MEASURED | `UI saved: ok hostRelay.url=http://10.0.2.2:41373 hasToken=true openDesign.baseUrl=http://127.0.0.1:44391 hasApiKey=true` |
| `studioProbeServices` | MEASURED | `ok entries=2 *:/health:match/200=1 *:/models:match/200=1` |
| `studioExternalAllowlist` | MEASURED | `Open docs launched external VIEW activity ... allowlisted_url_seen=yes` |
| `bridgeUiHostSyncUnauth` | MEASURED | `UI syncHost ok (http://10.0.2.2:39605); ok host_state.marker=unauth-… role=unauth; ok entries=6 *:/state:none/200=1` |
| `bridgeUiHostSyncToken` | MEASURED | `UI syncHost ok (http://10.0.2.2:41373); ok host_state.marker=token-… role=token; ok entries=7 *:/state:match/200=1` |
| `bridgeUiHostSyncMismatch` | MEASURED | `E_HOST 401 without cross-origin token; host_state unchanged; ok entries=8 *:/state:none/401=1` |
| `httpProfile` | MEASURED | `ok profile=android profiles=3 mappings=21 cross=android:key:enter` |
| Gradle tests | MEASURED `baseline/host-verify.json` | 32 suites / **252 tests**, 0 failures/errors/skips, including `SettingsTest` (12), `BridgeSyncHostTest` (4), `BridgeHttpTest` (9), `OpenDesignServiceTest` (probe budget/sanitize/secret-store) |

Limitations: base origin-change secret retention (R18 F1), wildcard CORS/legacy
no-Host/Origin guard (R31 S1), `openDesign.model` unused, probe synchronous
blocking up to 20 s on the bridge thread, no local-model inference, `::1` NSC
gap (R20 G1), and all round-4 L1/L2 hardening pending merge.

---

## 5. APK on andypip, minimal packaging and release

### 0.3.0 release identity (MEASURED)

| Property | Label | Value |
|---|---|---|
| Artifact | MEASURED `baseline/host-verify.json` | `dist/rosebuttonapk-0.3.0-release.apk`, **652,390 B** (budget ≤ 700,000 B; headroom 47,610 B; delta +129,121 B vs 0.2.2 523,269 B), sha256 `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d` |
| Package / version | MEASURED | `dev.rosebutton.apk`, versionName `0.3.0`, versionCode `5`, minSdk 29, targetSdk 36, debuggable=false |
| Structure | MEASURED | **63 ZIP entries**, **0 `lib/`** native entries; 52 synced assets / 1,106,173 B; zero runtime dependencies |
| Signing | MEASURED | APK Signature Scheme **v3** (v2=false), `CN=rosebutton, O=rosebutton, C=US`, cert sha256 `c5be5a1932bd7a2e12b6f0f2a53addb7fda8e99ad826cd20a983435a4903059d`; zipalign `-c -P 16 -v 4` successful |
| Permissions | MEASURED | exactly `android.permission.INTERNET` + `android.permission.TRANSMIT_IR` |
| Build config | SOURCE `app/build.gradle.kts` | R8 `isMinifyEnabled = true` (`proguard-android-optimize.txt` + `proguard-rules.pro`), `isShrinkResources` unset/false in base, `packaging { dex { useLegacyPackaging = true } }`, `resources excludes += "/kotlin/**"`, `vcsInfo`/`dependenciesInfo` excluded, `buildConfig=false`, lint abort on error; only test deps `junit:4.13.2`, `org.json` |
| UI surface | MEASURED r10 `uiTabs` | 4 tabs (`rosebutton`, `xxt`, `bridge`, `studio`) + `direction` same-origin sub-page (not a 5th tab), reachable from Studio via `studio-direction-link`; r10 `directionPageNav` PASS |

### r10 emulator gate (0.3.0 release APK, isolated andypip)

| Item | Label | Value |
|---|---|---|
| Result | MEASURED `emulator-verify-r10.json` | **80 check records: 78 PASS / 1 FAIL / 1 SKIP** (`ok:false`) |
| Isolated instance | MEASURED | Private andypip ROM (`ANDYPIP_MEM=1536`, `ANDYPIP_GPU=swiftshader_indirect`, 540×960), boot ~15.4 s, cold `am start -W` TotalTime **454 ms** (WaitTime 456 ms), gate wall-clock ~12 m 32 s dominated by UI automation (R29) |
| Covered | MEASURED | Install/launch/metadata, adb forward, HTTP health/components/state/profile/frame/command/calibration/press/spatial/settings/services/catalog/self-improve, 4 tabs + screenshots, studio settings/probes/external/mock generate/export/xxt handoff/color/pixel/inspector/meta/self-improve, bridge UI spatial/command/correlation/host-sync, direction nav/plan/touch spatial/mock matrix/budget refusal/media verify/parity/export+host verify, app alive, no crash, secret scan (51 files) |
| **FAIL** | MEASURED | `bridgeUiPress`: `arm=0 release=0 action=0 validator=ENOENT: no such file or directory, open '/fast/scratch/rbx-r3/tmp/verify/emulator-run.jtyPfG/press-release.xml' pressOut=ENOENT: no such file or directory, open '/fast/scratch/rbx-r3/tmp/verify/emulator-run.jtyPfG/press-release.xml'` — the harness release-selection/click never produced the release UI dump; HTTP `pressDown`/`postPress` and unit/host press resolution pass (R25/R32; INFERENCE root cause: legacy harness arm/release/scroll mechanics). Round-4 L6 fixes the harness and adds a self-test mutation check (pending merge) |
| **SKIP** | MEASURED | `liveDualsense`: `disabled (set RBAPK_LIVE_DUAL=1 to enable read-only live capture relay)` — no controller attached; round-4 L6 plans hardware-free `--replay-hex` replay labelled honestly (pending merge) |

### Live andypip guest (wave-1 L6 artifacts)

`/fast/scratch/rbx-r4/evidence/live-andypip/` records a wave-1 side-load of the
0.3.0 release APK (sha256 `c2c5b774…`, 652,390 B) on the live `emulator-5590`
guest: `install.txt` = `Performing Streamed Install / Success`, `launch.txt` =
cold start TotalTime 1790 ms, `16-state-snapshot.txt` shows versionName 0.3.0 /
versionCode 5 resumed activity, and `01-initial.xml` lists the 4 tab labels
`rosebutton`, `xxt`, `bridge`, `studio` (screenshots/UI dumps `01-initial`
through `15-bridge`). Recon R24 noted `emulator-5580` is not running and live
`5590` is shared/contaminated; the final isolated 0.3.1 emulator gate is L6
wave-2 and is **round-4 (pending merge/final L6 verification)**.

### Round-4 release identity (pending)

| Field | Label | Value |
|---|---|---|
| Version | round-4 contract | versionName **0.3.1**, versionCode **6** |
| Artifact | round-4 contract / updated `tools/package-release.mjs` | `dist/rosebuttonapk-0.3.1-release.apk`, `.sha256`, `.json` |
| Size budget | round-4 contract / SOURCE `tools/package-release.mjs` | **≤ 700,000 B** (all existing verification gates kept: zipalign `-P 16`, apksigner v3, badging, size budget, no `lib/` entries, metadata) |
| **Bytes / sha256** | **PENDING_L6_BUILD** | **Not measured for 0.3.1 yet — placeholder `PENDING_L6_BUILD`; do not guess or backfill from 0.3.0** |
| Packaging changes | round-4 contract | Safe zero-feature-loss changes only (e.g. `isShrinkResources = true`, `noCompress` for `.woff2` if it helps); keep R8/`useLegacyPackaging`/no deps/no libs/permissions unchanged (final merged build decides) |

### Round-4 UI identifiers status

| Identifier | Studio base 0.3.0 | Direction base 0.3.0 | Status |
|---|---|---|---|
| `gen-edit-toggle` | absent | absent | **round-4 L3 pending merge**; gate check pending L6 |
| `gen-ref-file` | absent | absent | **round-4 L3 pending merge**; gate check pending L6 |
| `gen-mask-file` | absent | absent | **round-4 L3 pending merge**; gate check pending L6 |
| `gen-task` | present (`web/studio/index.html`) | absent | Direction `gen-task` **round-4 L3 pending merge**; L6 gate pending |
| `si-history` | present (`studio`) | absent | Direction `si-history` **round-4 L3 pending merge**; L6 gate pending |
| `si-storage` | present (`studio`) | absent | Direction `si-storage` **round-4 L3 pending merge**; L6 gate pending |

### Limitations (base 0.3.0)

- No physical arm64 phone install and no API 29–32 device run; emulator is
  isolated API 36 x86_64 (540×960, swiftshader; WebGL1 blocklisted → 2D canvas
  fallback in xxt).
- Only 47,610 B of size headroom at 0.3.0; any round-4 feature growth must be
  budgeted and re-measured.
- No byte-reproducibility gate; no gate proves `dist/` was rebuilt from
  current sources (R30).
- Release WebView debugging is off (`debuggable=false`); `allowBackup=false`
  with data-extraction exclusions.
- Host-side live guest inspection proves install/launch/basic tabs on
  emulator-5590, not the final 0.3.1 isolated gate.

---

## 6. Round-4 delta summary (what changed since 0.3.0)

Everything in this table is **round-4 (pending merge/final L6 verification)**.
"Changed" describes the contract intent relative to the measured 0.3.0
baseline above; it is not a claim about the current merged `main`.

| Slice | Intent relative to 0.3.0 | Verification gate | Status |
|---|---|---|---|
| **L1 — WebView loopback + security + settings** | Allow exact `http://127.0.0.1:5190/...` + `http://localhost:5190/...` from the WebView (fixes rosebutton tab hint); `MIXED_CONTENT_COMPATIBILITY_MODE`; loopback-only `Host` check; JSON Content-Type on state-changing POST; Origin allowlist on POST; no wildcard CORS for `/settings`/`/services`; origin-change secret clearing fail-closed (`secretCleared`/`ok`); percent-encoded traversal fix; fail-closed rollback; `::1` NSC entry | Gradle `*AssetMapping*`, `*BridgeHttp*`, `*Settings*`, `*RosebuttonBridgeHint*`; emulator rosebutton bridge check (L6) | pending merge; final gate pending |
| **L2 — Image generation + reference staging + runtime wiring** | `watermark` accepted when published; gif/svg consistent rejection; `estimated_usd` × `n` + pixel tiers; entitled catalog submit authority; `openDesign.model` consumed; `openDesignStageReference` (15 MiB, magic/mime, sha256, no traversal); `/media/meta` whitelist; honest sidecar provenance; export/share MediaStore hygiene; generated-media SHA cache; `/state.input` calibration replay; additive `appVersion` in `status`/`/health`; honest `components.motion.available`; additive `motion` probe; history cap/secret scan/fail-closed | Gradle `*OpenDesign*`, `*AmrMedia*`, `*Generated*`, `*GenerationBudget*`, `*SelfImproveHistory*`, `*MediaRoute*`, `*BridgeSyncHost*`; `verify-image.mjs` | pending merge; final gate pending |
| **L3 — Web surfaces (studio + direction + xxt)** | Direction image edits/upscale/refs/mask/markup UI (`gen-edit-toggle`, `gen-ref-file`, `gen-ref-list`, `gen-mask-file`, `gen-task`), min/max option spec, output_format filter, catalog refresh/model default; studio strict PNG errors/6-strategy/golden pin; direction RSI history persistence (`si-history`, `si-storage`, all 6 strategies); direction spatial snapshot/mode fixes; xxt coordinate clamp/handoff format/bounded byte check | `verify-image.mjs`, `verify-xxt-browser.mjs`, emulator direction/studio/xxt checks | pending merge; final gate pending |
| **L4 — Spatial + self-improve engine/host driver** | Engine: Proxy rejection, `pixel-sextet-v1` invalid-probe coercion, committed color golden pin, selftest isolation reporting; host driver: crypto primitive snapshot, non-repo default `--out`, `--require-isolation` bwrap kept, extra tests; Kotlin spatial: `yaw_delta_deg` gap/regression guard, wall-clock staleness (`age_ms`/`stale`/`E_NO_DATA`), feature `0x05` CRC, decode-field alignment, out-of-order timestamp sort; direction pole corroboration, trim/subnormal parity, provider-row cross-check | `node --test tools/dualsense-bridge/test/*.test.mjs` (107), `tools/selfimprove/test/*.test.mjs` (48), `run.mjs --selftest` (20/20 baseline; L4 may adjust), Gradle `*Spatial*`/`*Direction*`/`*Fixtures*` | pending merge; final gate pending |
| **L5 — Profiles + gates/tooling + sync + docs** | Profile `--resolve` dry-run parity and parser hardening across checker/host/Kotlin (`long_press_ms` 0..600000, sparse tables/defaults, lightbar defaults, sensitivity bounds, bare keys, macro aliases, leading-zero keycodes rejected, CR/LF/NUL rejected in Kotlin, line/launcher Enter/repeat/macro/seq commands); verify-host/verify-direction-media defaults `rbx-r3` → `rbx-r4`, remove rbx-r3 sync fallback; host gate **30 checks** (adds `assetsVerify` 17/17, `xxtBrowserVerify` 21/21, `imageEditsDryRun`, `signedUploadLoopback`; selftest `--require-isolation`); `verify-image.mjs` **13/13** (new `imageEditsDryRun`); `verify-direction-media.mjs` **5/5** (explicit `/images/edits` dry-run + signed-PUT upload loopback); optional safe sync-assets size wins (sourceMappingURL + safe CSS/HTML comment stripping; expected resync 52 files / 1,101,650 B before L3 additions, assets not committed here); docs fixes + new `SERVICING.md`, `SURFACES.md`, `SHOWCASE-ROUND4.md` | `profile-check --json`; profiles tests **20/20**; bridge profile tests **11/11**; Gradle `*Profile*`/`*ForceCommand*` (ProfileTest **17/17**, ForceCommandTest **9/9**); `verify-image.mjs`, `verify-assets.mjs`, `verify-xxt-browser.mjs`, `verify-direction-media.mjs` (5/5 PASS) | verified on L5 branch `tower/rbx-r4/l5-gates-docs`; **pending merge into main** (host sync check green only after asset resync; final L6 release build pending) |
| **L6 — APK on andypip + harness + minimal packaging + release** | Fix `verify-emulator.sh` (`bridgeUiPress` prefix/validator, `PRESS_REL_DUMP`, harness self-test mutation check, anchor `bridgePress`), defaults rbx-r4, `ANDYPIP_OUT`; enable replay for `liveDualsense` labelled honestly; add bounded round-4 UI checks (rosebutton bridge, direction edit dry-run/staged ref, direction RSI history); `app/build.gradle.kts` safe zero-feature-loss size tweaks; `package-release.mjs` → 0.3.1/6, `rosebuttonapk-0.3.1-release.apk`, size ≤ 700,000 B; live guest pin serial + install 0.3.1 + full isolated gate | `node tools/package-release.mjs`; full isolated `verify-emulator.sh` against `dist/rosebuttonapk-0.3.1-release.apk`; `REQUIRE_RELEASE=1 node tools/verify/verify-host.mjs` | wave 1 in progress; **final bytes/sha/gate counts pending** |

### Explicit non-overclaim notes

- **Round-4 features are contract intent, not measured 0.3.1 results.** The
  verified numbers in this document (12/12 image, 26/26 host, 20/20 selftest,
  252 Gradle tests, 39/39 spatial, 28/28 dry-runs, r10 78/1/1, 652,390 B) belong
  to the **0.3.0 baseline** except where a baseline-recon measurement is
  explicitly labelled historical (paid artifact 2026-12-17, live DualSense
  2026-12-19, hidraw correlation 2026-12-16). The L5 slice separately measured
  on its branch: checker/host/Kotlin profile parity (20/20 + 11/11 JS tests,
  ProfileTest 17/17, ForceCommandTest 9/9), `verify-image` 13/13,
  `verify-assets` 17/17, `verify-xxt-browser` 21/21, `verify-direction-media`
  5/5 (directionCatalog, mediaMockMatrix, imageEditsDryRun,
  signedUploadLoopback, mediaParity), host gate now 30 checks; its
  `sync-assets --check` intentionally waits for the post-L3 asset resync.
- **Final 0.3.1 release bytes and sha256 are `PENDING_L6_BUILD`.** The final
  host/emulator gate check counts and the exact `verify-emulator.sh` r11+
  result must be filled from the merged build; do not infer them from 0.3.0.
- **Round-4 L3/L4 may change selftest/test counts** (e.g. selftest 20/20
  baseline may be extended/re-composed); re-read the merged evidence JSON
  before quoting new numbers.
- **Loopback untrusted-origin hardening and secret origin binding are not in
  0.3.0.** Until L1 merges and is verified on the emulator, treat 0.3.0's
  loopback server as unauthenticated with wildcard CORS on legacy routes and
  clear stored secrets manually before changing `openDesign.baseUrl` or
  `hostRelay.url` origins (see `docs/SERVICING.md` §4).
- **Local model support is probe-only**, paid/live provider calls are opt-in
  and unrun in default gates, and no DualSense/IR hardware was attached for
  the latest evidence.
