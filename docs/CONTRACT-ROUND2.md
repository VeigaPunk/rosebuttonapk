# Round 2 implementation contract — rosebuttonapk

Normative interfaces for the round-2 slices. Scope is **only**
`/home/vgpnk/Projects/rosebuttonapk`. Sibling checkouts are read-only references. All work happens
in a per-slice git worktree and is integrated by the parent; do not push, do not touch global
configs, do not start/stop emulators, do not write to `/dev/hidraw12` outside the parent's
verification.

Recon evidence lives under `/fast/scratch/rosebuttonapk/recon2/*.md` (28-lane wave). Use it as
reference, but this contract wins for interfaces.

## 0. Final product shape

- APK tabs stay 4: `rosebutton`, `rosebuttonxxt`, `bridge`, `studio` (4th tab owns the
  OpenDesign image studio, image inspector, self-improvement, and settings/services; `bridge`
  page gains a full-width Spatial section). Labels may be shortened for 360dp fit; every tab
  maps to a real `assets/<dir>/index.html`.
- Existing 3 tabs and all current endpoints/JS methods/tests remain working (`components` list
  stays exactly the existing 6 ids; schema `rosebutton.bridge.v1` unchanged).
- All dynamic/network/secret work is native Kotlin; WebView pages keep `connect-src 'none'`
  (no external URL literals in `web/**` or `app/src/main/assets/**`; verify-assets scans them).

## 1. Spatial (A4)

### Files / owners

- Slice **SpatialCore** owns:
  - `app/src/main/java/dev/rosebutton/apk/bridge/Spatial.kt` (pure JVM, package
    `dev.rosebutton.apk.bridge`)
  - `app/src/test/java/dev/rosebutton/apk/bridge/SpatialTest.kt`
  - `tools/dualsense-bridge/src/spatial.mjs`
  - `tools/dualsense-bridge/test/spatial.test.mjs`
  - `tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs` (add `spatial` subcommand only)
  - `fixtures/spatial/**` (golden JSON/fixtures)
- Integration of `Spatial.kt` into BridgeRuntime/HTTP/JS/MainActivity is owned by **AndroidIntegration**
  in wave B, not by SpatialCore.

### Kotlin API

```kotlin
package dev.rosebutton.apk.bridge

object SpatialComputer {
    /** Build the rb_spatial-compatible snapshot map from the latest decoded input + motion window. */
    fun snapshot(input: DecodedInput?, samples: List<MotionSample>, windowMs: Int = Physics.DEFAULT_WINDOW_MS): LinkedHashMap<String, Any?>?
    /** Exact rb_spatial text line (existing format; extensions stay JSON-only). */
    fun formatText(snapshot: Map<String, Any?>): String
    /** {ok:true,text,spatial} response map. */
    fun response(snapshot: Map<String, Any?>): LinkedHashMap<String, Any?>
}
```

- Returns `null` when no samples/input. Input comes from `InputDecoder.decodeWire` (existing
  `DecodedInput` fields: `lx/ly/rx/ry`, `dpad`, `touchSlots`, `transport`); motion from
  `PhysicsWindow.snapshot()` (`MotionSample` list) and `Physics.windowStats`/`pitchRollDeg`/
  `tiltWords` (reuse existing pure functions; do not duplicate formulas).
- Snapshot JSON must match `rb_spatial` details field-for-field (tolerance 1e-9 for floats,
  exact strings/ints) for all 39 fixtures in `fixtures/*.hex` (exclude `calibration.hex`):
  `window_ms`, `transport`, `rate_hz`, `reports`, `pose{pitch_deg,roll_deg,tilt}`, `nav`,
  `sticks{left,right}{dir,magnitude,x,y}`, `dpad`, `touches[{slot,id,raw_x,raw_y,norm_x,norm_y,cell_x,cell_y,zone}]`.
  Rules: stick x normalized by `InputDecoder.normalizeStick(lx)` and y by
  `-normalizeStick(ly)` (rosebutton-agent semantics); deadzone 0.2 inclusive; 8-way sectors;
  nav priority d-pad > left > right; touch active slots only, raw 1920x1080, cell = floor(raw*3/size)
  clamped 0..2, zone grid; tilt words exact; text formatting exact `fixed`/2-dec/3-dec rules.
- Reasonable extensions only in JSON under `"extensions"`:
  - `tilt_from_flat_deg`: `acos(clamp(accelMeanG[1] / accelMagnitudeG, -1, 1)) * 180/pi` (0 when
    accelMagnitude 0);
  - `yaw_delta_deg`: trapezoidal integral of gyro yaw rate (`gyroMean` axis 1 or samples axis 1;
    define and test sign; 0 for <2 samples);
  - `orientation_quaternion`: `[w,x,y,z]` derived from pitch/roll with zero reference yaw,
    documented formula, normalized;
  - `motion_magnitude_g`, `rotation_magnitude_dps` copied from window stats.
  Text output stays exactly the existing `rb_spatial` line (≤600 chars) with no extension suffix.
- `tools/dualsense-bridge` CLI:
  `spatial --input <file|@hex> [--calibration <file>] [--window-ms N] [--json]`
  prints text (or `{ok,text,spatial}` with `--json`). Reuse existing input decoding/physics.
- Golden tests: commit the measured expected table from
  `/fast/scratch/rosebuttonapk/tmp/recon2/ReconSpatialFixtures/spatial-fixtures.json`
  (filtered to the 39 fixtures) as `fixtures/spatial/expected.json`; Kotlin + JS tests must pass
  all 39 with zero mismatches plus boundary/error unit cases.

## 2. OpenDesign image generation + image inspector (A1/A2)

### Pure Kotlin core (slice OpenDesignCore, owned files)

Package `dev.rosebutton.apk.bridge`, pure JVM (no `android.*` imports) so `:app:testDebugUnitTest`
runs it:

- `OpenDesignModels.kt` — model catalog data classes/parser for (a) bundled compact metadata
  (`web/studio/models.json`, copied to `assets/studio/models.json`) and (b) live public/entitled
  catalog; image model filtering; exact `{aspect_ratio,resolution}` pair validation; `size` vs
  `output` exclusivity; option enum/range validation; no injection of unpublished fields.
- `OpenDesignWire.kt` — request validation/build (dry-run result `{route, body, estimated_usd,
  ...}`), response parsing for submit (`task_id,status`) and task poll
  (`status`, `assets[].url`, `error`), error code mapping (`auth_failed`, `quota_exceeded`,
  `model_not_found`, `invalid_arguments`, `outcome_unknown`, network/timeout), sidecar builder
  matching `<asset>.generation.json` schema with secret/signed-URL guard (reject any
  authorization/api_key/token/bearer/sk-.../signed query URL in provenance; never store signed
  URLs), safe filename/id generation.
- `OpenDesignTransport.kt` — interface `OpenDesignTransport` + real `HttpUrlConnectionTransport`
  (JVM-testable with a local `ServerSocket`/`HttpServer` mock):
  - base default `https://amr-link.open-design.ai/api/v1/media`; public catalog default
    `https://amr-api.open-design.ai/api/v1/public/media/catalog`;
  - URL validation: `https://` required for remote; `http://` only loopback (`127.0.0.1`,
    `localhost`, `[::1]`) or `10.0.2.2`; no userinfo/fragment/query/whitespace/`..`;
  - `Authorization: Bearer <key>` only to provider origin; `redirect` disabled/manual and
    Authorization dropped on any redirect; signed asset download never sends Authorization;
  - timeouts: connect 10s/read 30s for API; probe 2s; POST submit never auto-retried and carries
    a fresh `Idempotency-Key`; poll GET may retry transient failures max 3 same-task;
  - response size caps (API JSON ≤16 MiB, error body ≤64 KiB, image download ≤256 MiB), image
    magic check (PNG/JPEG/WebP) + dimensions parser for PNG/JPEG/WebP where feasible, SHA-256,
    atomic file write; errors must never include key/signed URL query.
- `Settings.kt` — pure validation/sanitization of `rosebutton.settings.v1`:
  - fields: `openDesign.baseUrl` (default provider root), `openDesign.model` (default
    `gpt-image-2.6-flare`), `openDesign.apiKey` (secret, write-only), `hostRelay.url` (default
    `http://10.0.2.2:5189`), `hostRelay.token` (secret, write-only), `localModel.url` (default
    `""`), `probeTimeoutMs` (default 2000, clamp 500..5000);
  - `sanitizeSettings(...)` returns only non-secret fields + `hasApiKey`/`hasRelayToken` booleans,
    never secret values; omitted secret on save = keep, `""` = clear.

Android-specific store (`SecretStore` uses `AndroidKeyStore` AES-256-GCM + app-private
`SharedPreferences("rosebutton.settings", MODE_PRIVATE)`) and image storage/export live in the
Android shell files owned by **AndroidIntegration** (wave B); OpenDesignCore may define pure
interfaces for storage (`SettingsBackend`, `GeneratedImageStore`) and tests with fakes.

### Native JS interface (implemented by AndroidIntegration; web UI calls these)

All methods return JSON strings, never echo secrets or signed URLs; no throwing.

- `spatial(): String` → `{ok:true,text,spatial}` or `{ok:false,code:"E_NO_DATA",message}`.
- `state()` includes `"spatial": <snapshot|null>` in addition to existing fields.
- `settings(): String` →
  `{"ok":true,"schema":"rosebutton.settings.v1","openDesign":{"baseUrl":"...","model":"gpt-image-2.6-flare","hasApiKey":false},"hostRelay":{"url":"http://10.0.2.2:5189","hasToken":false},"localModel":{"url":""},"probeTimeoutMs":2000}`.
- `saveSettings(json: String?): String` → validates/persists partial JSON (same shape; secret
  fields omitted=keep, `""`=clear), returns sanitized `settings()` or `{ok:false,code,message}`.
- `openDesignCatalog(refresh: Boolean): String` → offline bundled catalog by default; if
  `refresh=true`, native GET public catalog (anonymous, no key) and parse; on failure return
  bundled catalog with `"offline":true` and warning. Shape:
  `{"ok":true,"source":"bundled|public","catalog_version":"...","generated_at":"...","defaultModel":"gpt-image-2.6-flare","models":[...]}`.
- `openDesignDryRun(requestJson: String?): String` → local/free validation, no POST, no file
  writes, no spend; returns `{ok:true,dryRun:true,route:"POST /api/v1/media/images/generations",body:{...},estimated_usd,price}` or typed error.
- `openDesignSubmit(requestJson: String?): String` → requires `"confirm":true` in request JSON;
  validates (same as dry-run); requires configured API key (else `E_NO_CREDENTIAL`); POST
  `/images/generations` with Bearer + fresh `Idempotency-Key`; never auto-retries or auto-polls;
  returns `{ok:true,task_id,status,submitted_at}` or typed error (`E_AUTH`, `E_QUOTA`,
  `E_MODEL`, `E_ARGUMENT`, `E_NETWORK`, `E_OUTCOME_UNKNOWN`, `E_NO_CREDENTIAL`).
- `openDesignTaskStatus(taskId: String?): String` → GET `/images/tasks/{taskId}` with auth; if
  `succeeded`, downloads assets (no Authorization) into app-private
  `filesDir/generated/<id>/`, verifies magic/bytes/SHA-256, writes sidecar JSON, returns
  `{ok:true,task_id,status:"queued|running|succeeded|failed",assets:[{id,name,mime,bytes,sha256,width,height,url:"https://appassets.androidplatform.net/opendesign/generated/<id>",sidecar:{...}}],error?}`.
  Never include signed URL in response; task id validated `[A-Za-z0-9._-]{1,128}`.
- `openDesignImageList(): String` → `{ok:true,images:[{id,created_at,model,prompt(≤200),mime,bytes,sha256,width,height,url}]}`.
- `openDesignImageMeta(id: String?): String` → `{ok:true,image,sidecar}` for stored generation.
- `openDesignExportImage(id: String?, action: String?): String` → action `"save"` writes image
  to `MediaStore.Images` (API 29+, `IS_PENDING`) and sidecar to `MediaStore.Downloads`; action
  `"share"` saves to MediaStore (or app cache) and opens `ACTION_SEND` chooser with
  `EXTRA_STREAM`/`ClipData` + `FLAG_GRANT_READ_URI_PERMISSION`; returns `{ok:true,uri,sidecar_uri}`
  or `{ok:true,shared:true}`; no storage permissions added.
- `openDesignOpenExternal(id: String?): String` → allowlist ids `"docs"`, `"catalog"`,
  `"studio"`, `"daemon"`; opens system browser/VIEW intent (never loads external pages into the
  bridge WebView); returns `{ok:true,id}` or `{ok:false,code:"E_ARGUMENT"}`.
- `probeServices(): String` → free read-only probes of configured `openDesign.baseUrl` (GET
  `/models?expand=schema&include_audio=false` only if key configured; no Authorization in
  output), public catalog, host relay `/health` (Bearer only if token configured), local model
  `/health`, loopback bridge; returns `{ok:true,checked_at,services:{...}}`, each
  `{configured,ok,status?,latency_ms?,error?}` without secrets/signed URLs.
- `selfImproveHistory(): String`, `saveSelfImproveHistory(json: String?): String` → bounded
  (≤64 KiB) non-secret history JSON persisted in SharedPreferences; returns `{ok:true,history}`
  or `{ok:false,code,message}`.
- Existing methods/endpoints unchanged. `BridgeRuntime.VERSION` remains `"0.1.0"` unless wave B
  tests are updated deliberately (contract: keep `"0.1.0"` in runtime schema; APK versionName
  bumps to 0.2.0 in Gradle).

### HTTP loopback additions (AndroidIntegration; GET-only for new read routes)

`GET /spatial` → same JSON as `spatial()`. `GET /settings` → sanitized settings.
`GET /services` → `probeServices()` JSON. `GET /openDesign/catalog` → offline catalog JSON.
`GET /self-improve` → history JSON. No secret writes or paid generation over unauthenticated
loopback; keep existing 1 MiB body cap, `GET/POST` routes and tests.

### Generated image serving

- `MainActivity.interceptRequest` handles same-origin
  `https://appassets.androidplatform.net/opendesign/generated/<id>`: whitelist id
  `[A-Za-z0-9._-]{1,80}`, read `filesDir/generated/<id>/image.*` metadata, return bytes with
  stored MIME and `Cache-Control: no-store`; missing/invalid → 404/403 JSON/text (not asset
  lookup). Does not add external network.
- No external URL literals in web assets (`verify-assets` enforces). OpenDesign URLs live in
  Kotlin defaults/allowlist only.

### Web surfaces (slice WebSurfaces)

- `web/studio/index.html`, `studio.js`, `studio.css`, `models.json` (compact metadata copied from
  `/fast/scratch/rosebuttonapk/recon2/ReconImageModels.models.json`); CSP `default-src 'none';
  script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:
  blob:; connect-src 'none'; base-uri 'none'; form-action 'none'`.
- Sections (single scrollable page, mobile-first, no external fonts other than shared xxt
  font): OpenDesign Generate (model select, prompt, paired aspect/resolution, options, Dry run,
  paid confirm checkbox, Generate, task status/poll button or auto-poll via JS timers,
  result preview `<img>` using returned same-origin URL, Save/Share/Parse in xxt); Image
  Inspector (accept PNG/JPEG/WebP, file picker + generated images; canvas sampling; 43 notation
  rows via imported `../rosebuttonxxt/src/color/index.js`; palette top-N + 3×3 region stats;
  deterministic on sample.png); Self-improvement (run/guard/history UI calling
  `../self-improve/engine.mjs`); Settings & Services (settings form write-only secrets; save;
  probe; catalog/docs external buttons via `openDesignOpenExternal`; no raw secrets in DOM or
  localStorage).
- `web/bridge/index.html` + `bridge.js`: add full-width Spatial section (DOM built once, 10 Hz
  poll with visibility/in-flight guard, 2D canvas orientation wireframe, sticks/dpad/touch grid,
  pose/nav text; call `typeof native.spatial==='function'` guard so existing banner behavior
  doesn't crash on older native). Preserve existing bridge sections/IDs/behavior/tests.
- `web/xxt-android.html` + `xxt-android.js`: support PNG/JPEG/WebP file input via canvas fallback
  and cached RGBA sampling; keep existing color/font/page tests passing.
- `tools/sync-assets.mjs` manages new dirs `studio` and `self-improve` (plus existing) and
  copies `web/self-improve/engine.mjs`; `tools/verify/verify-assets.mjs` REQUIRED_PAGES includes
  `studio/index.html`, offline scan unchanged (no external URLs), updates file/byte counts.

## 3. Recursive self-improvement (A3)

- Slice **SelfImprove** owns `web/self-improve/**`, `tools/selfimprove/**` (including tests),
  and may run bwrap/Node tooling; no edits to app Android files or other web pages.
- APK engine module `web/self-improve/engine.mjs` (pure ESM, browser + Node compatible, no Node
  built-ins, no dynamic eval of external code):
  - exports `createSelfImprove({ color, fixtures, now })` and `runSelfImprove(options)` /
    `adversarialSelfTest()` (exact names may be finalized by the slice; document in its README
    and contract summary).
  - Evaluates **frozen, prepackaged parser strategy variants** for at least two targets:
    1. `color`: rosebuttonxxt color parse/format pipeline (`parseColor` + `formatAll`/`fromRgba8`)
       with baseline vs memoized/cached candidate; guard checks exact outputs of golden colors
       (valid + invalid) and 43-notation rows.
    2. `pixel`: rosebuttonxxt sample.png pixel sampling baseline (re-decode per sample) vs cached
       RGBA candidate; guard checks exact RGBA/golden points and invalid coordinates.
    (Optional third target: spatial fixture formatting if it uses injected functions only.)
  - Each round measures candidates (e.g., median/mean over N iterations with warmup), checks
    semantic golden guard(s) and adversarial guards (wrong output/tamper/nonfinite/negative-zero/
    mutation of guard input must fail closed), keeps only a candidate that passes all guards and
    improves metric beyond noise margin; otherwise rejects/reverts. Produces deterministic
    history entries `{round, target, candidate, baseline_ms, best_ms, guard_pass, guard_errors,
    kept, reason, timestamp}` and a summary. Bounded rounds (e.g., <=3) and bounded history.
  - No arbitrary dynamic code loading in APK; candidates are frozen variants shipped with the
    build. No network or spend.
- Host driver `tools/selfimprove/run.mjs` (Node 24, fnm) + `tools/selfimprove/engine` reusable:
  - Evaluates candidate parser files (built-in candidate strategies + optional `--candidate`)
    against committed fixtures/goldens; executes candidate in isolated child process / `bwrap`
    when available (fail closed if isolation unavailable and required); parent owns guard hashes
    and metric line; prints summary JSON, writes `selfimprove-out/summary.json` + history; exit
    nonzero on guard failure/tamper; includes adversarial selftest (`--selftest`) covering wrong
    guard golden, tampered result/metric, throwing candidate, timeout, and non-finite metric.
  - Provide npm-free Node tests under `tools/selfimprove/test/*.test.mjs` run by verify-host.
- Native persistence: `selfImproveHistory()` / `saveSelfImproveHistory(json)` as above.

## 4. Settings/services/release/verification (A5/A6/A7/A8)

- Slice **Release** owns `app/build.gradle.kts` (versionCode 2, versionName `0.2.0`; release
  signing reads `keystore.properties` from env `ROSEBUTTON_KEYSTORE_PROPERTIES` or project root,
  never commits secrets), `tools/package-release.mjs`, `docs/RELEASE.md`, `.gitignore`
  additions for keystore/password files (and optional dist ignore policy documented).
  `tools/package-release.mjs` runs `assembleRelease`, verifies `zipalign -c 4` and
  `apksigner verify --verbose --print-certs`, copies APK to `dist/rosebuttonapk-0.2.0-release.apk`
  + `.sha256` + non-secret JSON; refuses unsigned unless explicit `--allow-unsigned` (not a
  sideload release). Keystore must be generated outside the repo (`~/.config/rosebuttonapk/...`,
  mode 0600) and never printed.
- Slice **AndroidIntegration** owns `app/src/main/java/dev/rosebutton/apk/**` (Android shell),
  `app/src/main/java/dev/rosebutton/apk/bridge/**` integration points (only if not created by
  wave A slices; existing bridge core files updated minimally), `app/src/main/res/**`,
  `AndroidManifest.xml`, `proguard-rules.pro`, Android tests `BridgeHttpTest.kt`,
  `AssetMappingTest.kt`, etc. Requirements:
  - 4 tabs incl. `studio`; `onBackPressed` migrated to `OnBackInvokedCallback` (or disable
    predictive back in manifest for API 33+), edge-to-edge cutout insets;
  - manifest `usesCleartextTraffic=false` + `res/xml/network_security_config.xml` allowing
    cleartext only to `127.0.0.1`, `localhost`, `10.0.2.2` (and `::1` if supported); no new
    permissions beyond INTERNET; `allowBackup=false` + dataExtractionRules if needed;
  - WebView remains bridge-only for appassets; `shouldOverrideUrlLoading` blocks external; add
    generated image same-origin route; file chooser works; no DownloadListener needed;
  - settings encrypted store (Android Keystore AES-GCM; never log/return secrets);
  - wire Spatial/OpenDesign/Settings/Image/Export/External/SelfImproveHistory JS methods, HTTP
    GET routes, state `spatial`, components unchanged (6 ids), BridgeHttpTest updated for new
    endpoints while preserving existing assertions (VERSION 0.1.0 schema etc.);
  - MediaStore save/share implementation; allowlist external VIEW intents; test on emulator.
- Slice **Verify** owns `tools/verify/verify-host.mjs`, `tools/verify/verify-emulator.sh`,
  `tools/verify/verify-image.mjs` (new), `tools/verify/README.md` (and new fixture helpers). Do
  not edit `verify-assets.mjs` (WebSurfaces owns it). Extend gates for:
  - spatial 39-fixture Kotlin+JS parity, self-improve guard/adversarial, OpenDesign mock wire
    tests (no paid), image fixture pixel/color parity, settings redaction;
  - release APK signature/zipalign/badging/install when release present (optional skip if not
    built); emulator checks for 4 tabs, `/spatial`, `/settings`, `/services`, studio page,
    generated image route or mock; isolation/ports; optional live DualSense host→emulator relay
    (only when `/dev/hidraw12`/DualSense present and enabled by env, read-only unless explicit
    test flag) and evidence outputs.
- Parent (tower) owns `docs/AXES-ROUND2.md`, `docs/CONTRACT-ROUND2.md`, `README.md`,
  `CONTRACT.md`, `docs/MEASUREMENT.md`, `docs/OMEGAG-PROFILE.md`, final integration merges,
  keystore generation, paid live image verification, live DualSense tests, final release build
  and cleanup.

## 5. Slice ownership summary (disjoint paths)

| Slice | Worktree branch | Owned paths |
|---|---|---|
| SpatialCore | `tower/rosebuttonapk/r2-spatial-core` | `app/src/main/java/dev/rosebutton/apk/bridge/Spatial.kt`, `app/src/test/java/dev/rosebutton/apk/bridge/SpatialTest.kt`, `tools/dualsense-bridge/src/spatial.mjs`, `tools/dualsense-bridge/test/spatial.test.mjs`, `tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs`, `fixtures/spatial/**` |
| OpenDesignCore | `tower/rosebuttonapk/r2-opendesign-core` | `app/src/main/java/dev/rosebutton/apk/bridge/OpenDesign*.kt`, `app/src/main/java/dev/rosebutton/apk/bridge/Settings*.kt`, `app/src/test/java/dev/rosebutton/apk/bridge/OpenDesign*Test.kt`, `app/src/test/java/dev/rosebutton/apk/bridge/Settings*Test.kt` |
| SelfImprove | `tower/rosebuttonapk/r2-self-improve` | `web/self-improve/**`, `tools/selfimprove/**` |
| WebSurfaces | `tower/rosebuttonapk/r2-web-surfaces` | `web/studio/**`, `web/bridge/**`, `web/xxt-android.html`, `web/xxt-android.js`, `tools/sync-assets.mjs`, `tools/verify/verify-assets.mjs` (after sync, generated `app/src/main/assets/{studio,bridge,self-improve,profiles,rosebutton,rosebuttonxxt}` are regenerated by sync; commit generated assets? yes, repo tracks assets and verify-host checks sync; commit synced outputs) |
| Release | `tower/rosebuttonapk/r2-release` | `app/build.gradle.kts`, `app/proguard-rules.pro` (only if needed for release keep), `tools/package-release.mjs`, `docs/RELEASE.md`, `.gitignore` |
| Verify | `tower/rosebuttonapk/r2-verify` | `tools/verify/verify-host.mjs`, `tools/verify/verify-emulator.sh`, `tools/verify/verify-image.mjs`, `tools/verify/README.md`, `fixtures/image/**` (if needed) |
| AndroidIntegration (wave B) | `tower/rosebuttonapk/r2-android-integration` | `app/src/main/java/dev/rosebutton/apk/**` (shell + bridge wiring), `app/src/main/res/**`, `app/src/main/AndroidManifest.xml`, `app/src/test/java/dev/rosebutton/apk/**` shared tests, `app/src/test/java/dev/rosebutton/apk/bridge/BridgeHttpTest.kt`, `AssetMappingTest.kt`; may adjust generated assets only via sync |

Wave A slices must not edit shared Android shell files (`MainActivity.kt`, `BridgeRuntime.kt`,
`BridgeHttpServer.kt`, `RosebuttonNative.kt`, manifest, res, existing tests) or files owned by
another slice. Each slice runs its own scoped checks in its worktree and commits on its branch.
Use up to 2 `astra-high` nested reviews per lead and record evidence.

## 6. Round 3 deltas (2026-12-17)

- **Self-improvement extension** (`tower/mission3/selfimprove`, commit `0cb332a`):
  - Third frozen strategy `pixel-slice-v1` (target `pixel`): validates the base64 RGBA length
    once and lazily decodes only the base64 quanta for each requested pixel, caches the four
    RGBA bytes by coordinate and returns `rgba.slice()` (mutation-safe); raw `rgba` fixtures use
    the direct-index path. Errors/objects match the baseline `samplePixel`.
  - Default `runSelfImprove` order: `color-memo-v1` -> `pixel-cache-v1` -> `pixel-slice-v1`
    (rounds cap stays 1..3; `rounds: 2` remains colour + pixel-cache). Host driver default 3
    rounds, `summary.pixel` keeps its shape and `summary.pixelSlice` is added; `--selftest`
    asserts the slice round is kept and faster than cache.
  - Colour guard corpus expanded to 77 texts (22 valid + 5 invalid added) and golden regenerated:
    digest `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`, canonical bytes
    `506724`. The engine's built-in default corpus mirrors the fixture order.
- **APK interaction surface** (commit `972e2b2`):
  - `GET /spatial?window_ms=N` (also `windowMs`) calls `spatialWindowJson`; non-numeric or
    non-positive values return 400 `E_ARGUMENT`. Plain `GET /spatial` keeps the 200 ms default.
  - Bridge UI adds a `windowMs` field (`spatial-window`) and calls `spatialWindow(ms)` when the
    native method exists (fallback `spatial()`).
  - Studio inspector lists a metadata button per generated image calling
    `openDesignImageMeta(id)` and renders id/sha256/dimensions/bytes/sidecar in
    `#insp-generated-meta`. All 28 `RosebuttonNative` methods are now reachable from bundled UI
    (or the documented loopback read-only routes).
  - `syncHost(url?)`: null/blank uses the configured `hostRelay.url`; the stored
    `hostRelay.token` is sent as `Authorization: Bearer` only when the request base equals the
    configured relay origin.
  - Press semantics are unchanged and corrected in documentation/UI: `POST /press` /
    `RosebuttonNative.press` / "Resolve press" **execute** the resolved action (Android `input`,
    bridge command, profile switch, mic toggle); they are not a dry run. Loopback remains
    unauthenticated on 127.0.0.1:5190 by contract.
  - Asset whitelist drops unreferenced `rosebuttonxxt/src/lib/pixel.js`; synced assets are 57
    files / 2,453,434 bytes (bridge/studio pages grew by the round-3 edits, engine by 8,039 B).
  - Release APK rebuilt from merged tree with the same keystore: 1,994,747 bytes, sha256
    `2d78ad5adfae4da01ca0cf4a1cab67b118348db562992dec212e355d9ab4ed78`, version 0.2.0 (2),
    v3 signature, zipalign/badging verified; `verify-host REQUIRE_RELEASE=1` 19/19; isolated
    emulator gate 49 pass / 0 fail / 1 skip with `ANDYPIP_GPU=swiftshader_indirect` (host GPU
    occupied, `-gpu host` gives black screenshots when no VRAM is free).
