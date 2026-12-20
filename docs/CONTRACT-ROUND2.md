# Round 2 implementation contract — rosebuttonapk

> **Status (round 3/4/5/6 + Round 4 / 0.3.1, verified against merged `main` 2026-12-20):**
> §0–§5 define the round-2 slice contract; §6 records the round-3 deltas; §7 records the
> round-4 documentation baseline; §8 records the round-5 packaging/release deltas; §9 records
> the round-6 Consumer IR bridge; §10 records the Round 3 / 0.3.0 release and direction/media
> deltas. The 0.3.1 merged tree has **4 tabs** (direction is a sub-page), **43
> `@JavascriptInterface` annotations / 41 unique JS names** (`openDesignStageReference`
> added in round 4), **24 loopback method+path pairs / 23 distinct paths** = 15 legacy
> (10 GET + 5 POST) + 4 read-only direction/media GET + 2 IR + 3 round-4 protocol GET routes
> (earlier "21 legacy (17 pre-round-3 + 4)" mislabeled the 17, which already included the 2
> IR routes), and **52 synced asset files / 1,124,566 bytes**. Final round-4 release:
> 0.3.1, versionCode 6, `dist/rosebuttonapk-0.3.1-release.apk` **668,386 bytes**, sha256
> `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, budget ≤ 700,000 B,
> 63 ZIP entries, 0 `lib/`, delta +145,117 B (+27.733%) vs 0.2.2. The corrected 0.2.2
> baseline is **47 synced asset files / 958,021 bytes** and a **523,269 B** signed APK
> (earlier prose repeated stale 884,411 B / 498,629 B values); 0.3.0 (versionCode 5) is the
> previous release at 652,390 B (52 assets / 1,106,173 B).

Normative interfaces for the round-2 slices. Scope is **only**
`/home/vgpnk/Projects/rosebuttonapk`. Sibling checkouts are read-only references. All work happens
in a per-slice git worktree and is integrated by the parent; do not push, do not touch global
configs, do not start/stop emulators, do not write to `/dev/hidraw12` outside the parent's
verification.

Recon evidence lives under `/fast/scratch/rosebuttonapk/recon2/*.md` (28-lane wave). Use it as
reference, but this contract wins for interfaces.

## 0. Final product shape

- Current merged inventory (0.3.1 tree): 4 tabs in `MainActivity.kt` with labels `rosebutton`,
  `xxt`, `bridge`, `studio` mapped to `/rosebutton/index.html`, `/rosebuttonxxt/index.html`,
  `/bridge/index.html`, `/studio/index.html` (direction is a same-origin sub-page at
  `/direction/index.html` linked from Studio); **43** `@JavascriptInterface` annotations /
  **41** unique JS names in `RosebuttonNative.kt` (overloads `openDesignTaskStatus`,
  `openDesignNormalizeMedia`; round-4 `openDesignStageReference`); **24 loopback method+path
  pairs / 23 distinct paths** in `BridgeHttpServer.kt` = 15 legacy (10 GET + 5 POST) + 4
  read-only `/direction/platforms`, `/direction/plan`, `/media/list`, `/media/meta` GET + 2
  IR (`GET /ir/status`, `POST /ir/transmit`) + **3** read-only round-4 protocol GET routes
  (`/clock`, `/events`, `/tmux/dictionary`). (Supersession: earlier "21 legacy (17
  pre-round-3 + 4)" mislabeled the 17, which already included the 2 IR routes.) Synced assets
  **52 files / 1,124,566 bytes** (`tools/sync-assets.mjs --check` clean; 0.3.0 was 52 files /
  1,106,173 bytes). Corrected 0.2.2 baseline: 47 files / 958,021 bytes. See §2 for the full
  interface/route contract, §7 for the round-4 deltas, §8 for the round-5 deltas, §9 for the
  round-6 Consumer IR bridge and §10 for the Round 3 / 0.3.0 deltas.
- APK tabs stay 4: `rosebutton`, `rosebuttonxxt`, `bridge`, `studio` (4th tab owns the
  OpenDesign image studio, image inspector, self-improvement, and settings/services; `bridge`
  page gains a full-width Spatial section). Labels may be shortened for 360dp fit; every tab
  maps to a real `assets/<dir>/index.html`.
- The existing 3 tabs (`rosebutton`, `rosebuttonxxt`, `bridge`) and all current
  endpoints/JS methods/tests remain working (`components` list stays exactly the existing 6
  ids; schema `rosebutton.bridge.v1` unchanged); `xxt` is the shortened UI label for the
  `rosebuttonxxt` tab.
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
  - `sanitizeSettings(...)` returns only non-secret fields + `hasApiKey`/`hasToken` booleans,
    never secret values; omitted/`null` secret on save = keep, `""` = clear, non-empty replaces.
    Secrets are write-only: stored encrypted with Android KeyStore AES-256-GCM
    (`AndroidSettingsBackend`), never returned to the WebView, logged, or emitted over HTTP.

Android-specific store (`SecretStore` uses `AndroidKeyStore` AES-256-GCM + app-private
`SharedPreferences("rosebutton.settings", MODE_PRIVATE)`) and image storage/export live in the
Android shell files owned by **AndroidIntegration** (wave B); OpenDesignCore may define pure
interfaces for storage (`SettingsBackend`, `GeneratedImageStore`) and tests with fakes.

### Native JS interface (implemented by AndroidIntegration; web UI calls these)

All methods return JSON strings, never echo secrets or signed URLs; no throwing.

- `spatial(): String` → `{ok:true,text,spatial}` or `{ok:false,code:"E_NO_DATA",message}`.
- `spatialWindow(windowMs: Double): String` → same envelope as `spatial()` with the requested
  window rounded and clamped to **20..2000 ms**; non-finite (`NaN`/`∞`) defaults to **200 ms**
  (`SpatialComputer.clampWindow`). The bridge UI's `windowMs` field (`#spatial-window`) calls
  `spatialWindow(ms)` when present and falls back to `spatial()`.
- `state()` includes `"spatial": <snapshot|null>` in addition to existing fields.
- `settings(): String` →
  `{"ok":true,"schema":"rosebutton.settings.v1","openDesign":{"baseUrl":"...","model":"gpt-image-2.6-flare","hasApiKey":false},"hostRelay":{"url":"http://10.0.2.2:5189","hasToken":false},"localModel":{"url":""},"probeTimeoutMs":2000}`.
- `saveSettings(json: String?): String` → validates/persists partial JSON (same shape; secret
  fields omitted/`null`=keep, `""`=clear, non-empty replaces; secrets encrypted via Android
  KeyStore AES-256-GCM), returns sanitized `settings()` or `{ok:false,code,message}`. Secrets
  are write-only and never echoed to JS, logs or HTTP.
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
- `openDesignImageMeta(id: String?): String` → `{ok:true,image,sidecar}` for stored generation
  (`E_ARGUMENT` on invalid id, `E_NOT_FOUND` when absent).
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
  output), public catalog, host relay `/health` (Bearer only if token configured, attached only
  to the configured relay origin), local model `/health`, loopback bridge; returns
  `{ok:true,checked_at,services:{openDesign,publicCatalog,hostRelay,localModel,loopbackBridge}}`,
  each `{configured,ok,status?,latency_ms?,error?}` without secrets/signed URLs.
- `selfImproveHistory(): String`, `saveSelfImproveHistory(json: String?): String` → bounded
  (≤64 KiB) non-secret history JSON persisted in SharedPreferences; returns `{ok:true,history}`
  or `{ok:false,code,message}`.
- Complete `window.RosebuttonNative` inventory (round-2 baseline **30 methods**; superseded by
  the 0.3.1 merged tree's **43 `@JavascriptInterface` annotations / 41 unique JS names** with
  overloads, including round-4 `openDesignStageReference`): round-1 13 (`status`, `state`,
  `components`, `command`, `feedFrame`, `calibration`, `correlation`, `setCorrelation`,
  `loadProfile`, `profile`, `press`, `measureDemo`, `syncHost`) + round-2/3 15 (`spatial`,
  `spatialWindow`, `settings`, `saveSettings`, `openDesignCatalog`, `openDesignDryRun`,
  `openDesignSubmit`, `openDesignTaskStatus`, `openDesignImageList`, `openDesignImageMeta`,
  `openDesignExportImage`, `openDesignOpenExternal`, `probeServices`, `selfImproveHistory`,
  `saveSelfImproveHistory`) + round-6 IR 2 (`irStatus`, `irTransmit`). Existing
  methods/endpoints remain backwards compatible. `BridgeRuntime.VERSION` remains `"0.1.0"`;
  round-4 APK versionName is `0.3.1` / versionCode `6` in Gradle (round-2 text below is
  historical).
- `press(control: String?, event: String?, durationMs: Double): String` — resolves the active
  profile action **and executes it** (not a dry run). `event` is `press|release`; non-finite or
  non-positive `durationMs` becomes `0`; missing control/event returns `E_ARGUMENT`. Execution:
  Android actions run via `su -c <android_command>` when `su -c id` succeeds
  (`AndroidActionExecutor`, 3 s timeout; without `su` the command is recorded/logged and still
  returned), bridge commands via `ForceController` (incl. `mic:toggle`), profile switches, and
  mic toggle. Returns `{ok:true,control,event,profile,action,android_command,bridge_command,
  pointer}` plus optional `profile_changed`/`profile_after`/`mic_muted`. `POST /press` and the
  bridge UI "Resolve press" call this same `ProfileEngine.press` path; loopback has no
  bearer auth on `127.0.0.1:5190`, and round-4 hardening requires a loopback `Host` header,
  an allowlisted Origin and JSON `Content-Type` on state-changing POSTs.
- `syncHost(url: String?): String` — `null`/blank uses the configured `hostRelay.url`; an
  explicit URL is trimmed, trailing `/` stripped, and must start with `http://`/`https://` (else
  `E_ARGUMENT`). GETs `<base>/state` with 3 s connect/read timeouts and
  `Accept: application/json`; a stored `hostRelay.token` is sent as
  `Authorization: Bearer <token>` **only when `<base>` is same-origin (scheme, host, effective
  port) with the configured `hostRelay.url`** — never to an arbitrary URL. On 2xx the parsed
  JSON is stored as state `host_state` and `{ok:true}` is returned; non-2xx or transport failure
  returns `{ok:false,code:"E_HOST",message}`.

### HTTP loopback routes (`BridgeHttpServer.kt`; current 17 endpoints: 11 GET + 6 POST)

Server binds only `127.0.0.1:5190` (`BridgeHttpServer`, started in `BridgeRuntime.init`; 4
worker threads, 5 s socket timeout, 1 MiB body cap, `OPTIONS` → 204, GET/POST only, other
methods → 405 `E_METHOD`, `Cache-Control: no-store`, no bearer auth by contract). Round-4
hardening (implemented in 0.3.1): every request needs exactly one loopback `Host` header
(`127.0.0.1[:port]`, `localhost[:port]`, `[::1][:port]`; else 403 `E_HOST`); POSTs require
an allowlisted Origin (absent, `https://appassets.androidplatform.net`, or loopback http;
else 403 `E_ORIGIN`) and JSON `Content-Type` for `/command`, `/frame`, `/calibration`,
`/correlation`, `/press` (else 415 `E_CONTENT_TYPE`); GET `/settings` and `/services` echo
only allowlisted Origins with `Vary: Origin` (no wildcard `*`); other legacy GET routes
remain loopback-only/unauthenticated with wildcard CORS.

- GET (11): `/health`, `/state`, `/components`, `/profile`, `/correlation`, `/spatial`,
  `/settings`, `/services`, `/openDesign/catalog`, `/self-improve`, `/ir/status`.
  - `GET /ir/status` → `IrBridge.irStatus(appContext)`: `{ok,available,hasFeature,hasService,
    hasEmitter,carrierRanges:[{min,max}],reason}`; uses the round-4 strict Origin allowlist
    and degrades to `available:false` with an explicit `reason` when IR is absent or
    `getCarrierFrequencies()` fails/returns null/empty.
  - `GET /spatial` → same JSON as `spatial()` (200 ms default); `?window_ms=N` (alias
    `?windowMs=N`) selects the window via `spatialWindowJson`; the query value must parse as a
    positive finite number or the server returns HTTP 400
    `{ok:false,code:"E_ARGUMENT",message}`, while valid positive values are rounded and clamped
    to 20..2000 ms.
  - `GET /settings` → sanitized settings; `GET /services` → `probeServices()` JSON;
    `GET /openDesign/catalog` → bundled offline catalog (`openDesignCatalogJson(false)`);
    `GET /self-improve` → `{ok:true,history}` persisted history.
- POST (6):
  - `/ir/transmit` — JSON `{segments:number[],carrierHz:number}` only (`Content-Type:
    application/json` required, else 415 `E_CONTENT_TYPE`; non-object/invalid JSON → 400
    `E_JSON`; unknown/missing/invalid fields → 200 `E_ARGUMENT`); strict Origin allowlist.
    Success is `{ok:true,completion:"call-returned",evidence:{scope:"transmit-operation",
    remoteEffect:"unknown",deviceStateConfirmed:false,applianceResponseObserved:false}}`;
    missing feature/service/emitter/ranges or out-of-range carrier returns structured
    `{ok:false,code,message}` without calling `transmit`.
  - `/command` — text/plain or JSON `{command}`; blank → 400 `E_EMPTY`, bad JSON → 400
    `E_JSON`.
  - `/frame` — hex line or JSON `{hex}` / `{reportId,payload}`; bad JSON → 400 `E_JSON`,
    missing/invalid fields → 400 `E_SYNTAX`.
  - `/calibration` — hex or JSON `{hex}`.
  - `/correlation` — JSON report.
  - `/press` — JSON `{control,event,duration_ms}` (or `durationMs`); resolves **and executes**
    the action, see `press` above.
- POST to the 5 GET-only round-2 paths (`/spatial`, `/settings`, `/services`,
  `/openDesign/catalog`, `/self-improve`) → 405 `E_METHOD`; unknown paths and POST to the
  round-1 GET-only paths (`/health`, `/state`, `/components`, `/profile`) → 404 `E_NOT_FOUND`.
- `/ir/status` is GET-only and `/ir/transmit` is POST-only (wrong method → 405 `E_METHOD`);
  both use the strict Origin allowlist (other Origins → 403 without ACAO) and `OPTIONS`
  advertises `GET, POST, OPTIONS` with `Authorization, Content-Type` allowed headers.
- No secret writes or paid generation over unauthenticated loopback; there are no HTTP routes
  for `saveSettings`, OpenDesign submit/task-status/export/external opens,
  `selfImproveHistory` save, or `spatialWindow` other than the `/spatial` query.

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
  pose/nav text; calls `spatialWindow(ms)` when present with `spatial()` fallback, guarded so
  older native doesn't crash). The bridge UI also has the `windowMs` input (`#spatial-window`,
  default 200) and "Resolve press" executes the resolved action (not a dry run). Preserve
  existing bridge sections/IDs/behavior/tests.
- `web/xxt-android.html` + `xxt-android.js`: support PNG/JPEG/WebP file input via canvas fallback
  and cached RGBA sampling; keep existing color/font/page tests passing.
- `tools/sync-assets.mjs` manages new dirs `studio` and `self-improve` (plus existing) and
  copies `web/self-improve/engine.mjs`; `tools/verify/verify-assets.mjs` REQUIRED_PAGES includes
  `studio/index.html`, offline scan unchanged (no external URLs), updates file/byte counts.
  Current asset whitelist (base `6011b86`): `rosebutton` (fresh Vite production build, `*.map`
  and `.DS_Store` excluded, `PROVENANCE.md` generated); `rosebuttonxxt` (`icons/icon32.png`,
  `src/color/`, `src/font/`, `src/ui/render.js`, `src/ui/dom.js`, `src/assets/`,
  `src/panel.css`, page `index.html`/`xxt-android.js`/`xxt-png.mjs`, `sample.png`;
  extension-only files, tests, tools, `src/lib/pixel.js` and the type-only JSDoc
  `src/color/schema.js` excluded); `bridge` (all `web/bridge/**`); `studio` (required files
  minus `*.map`/`.DS_Store` + generated `models-data.js`); `self-improve` (`engine.mjs` only);
  `profiles` (`android.toml`). Round-5 sync adds deterministic text-font subsetting
  (184,868 -> 82,120 B raw, hinting/OFL retained), per-file rolldown minification of
  non-rosebutton JS (26 files, 577,010 -> 299,999 B; `src/color/index.js` exempt), and drops
  type-only `schema.js`. Corrected round-5 / 0.2.2 baseline synced tree: **47 files /
  958,021 bytes** (round-4 recorded 48 files / 1,295,942 bytes; post-tag sync 1,299,484 bytes;
  round-3 base was 58 files / 2,469,308 bytes; `sync-assets.mjs --check` clean); the 0.3.0
  tree supersedes it with **52 files / 1,106,173 bytes** (§10). `verify-assets.mjs`
  external-host allowlist: `appassets.androidplatform.net`, `127.0.0.1`, `localhost`,
  `10.0.2.2`, `[::1]`, `www.w3.org`.

## 3. Recursive self-improvement (A3)

- Slice **SelfImprove** owns `web/self-improve/**`, `tools/selfimprove/**` (including tests),
  and may run bwrap/Node tooling; no edits to app Android files or other web pages.
- APK engine module `web/self-improve/engine.mjs` (pure ESM, browser + Node compatible, no Node
  built-ins, no dynamic eval, no network; synced to `assets/self-improve/engine.mjs`):
  - Exports exactly `ENGINE_VERSION` (`"rosebutton.selfimprove.v1"`), `listStrategies`,
    `runSelfImprove`, `adversarialSelfTest`.
  - Evaluates **four frozen, prepackaged parser strategies**:
    1. `color-memo-v1` (target `color`): value-keyed memo over `parseColor` + `formatAll` that
       clones returned colors and all 43 notation rows × 7 fields; guards check exact
       parse/format/`fromRgba8` outputs.
    2. `pixel-cache-v1` (target `pixel`): decodes the base64 RGBA buffer once and samples
       bounds-checked whole-pixel coordinates.
    3. `pixel-slice-v1` (target `pixel`): validates the buffer length once, lazily decodes only
       the base64 quanta covering requested pixels, caches four RGBA bytes per coordinate and
       returns `rgba.slice()` copies (mutation-safe).
    4. `pixel-sextet-v1` (target `pixel`, round 4): direct 128-entry base64 sextet table for
       the two quanta a pixel touches plus a fixed 1024-slot typed-array cache, fresh `rgba`
       copies, same coordinate/bounds errors as slice.
  - Colour guard corpus: **77 texts** + 5 `fromRgba8` cases
    (`tools/selfimprove/fixtures/color-guard-corpus.json`, sha256
    `acee14641c5b9583dd67c05f1f36e430fedcaf3c44414216703dffe21c10d0d0`); committed golden
    digest `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`, canonical
    bytes `506724`. The engine's built-in default corpus mirrors the fixture order.
  - Default `runSelfImprove` order: `color-memo-v1` → `pixel-cache-v1` → `pixel-slice-v1` →
    `pixel-sextet-v1` when a pixel fixture is supplied; `rounds` 1..4 (default all eligible
    strategies), `iterations`
    1..256 (default 16); a candidate is kept only when every guard passes and
    `candidate_ms < baseline_ms * 0.95` (5% noise margin); otherwise it reverts to baseline.
  - Guards use canonical JSON (rejecting NaN/Infinity/-0/undefined/accessors/holes/cycles) and
    SHA-256/fingerprint comparisons; mutation safety, tamper, non-finite/negative-zero,
    stateful, clock and history hazards fail closed. No arbitrary dynamic code loading in the
    APK; candidates are frozen variants shipped with the build. No network or spend.
- Host driver `tools/selfimprove/run.mjs` (Node 24, fnm) + `tools/selfimprove/engine` reusable:
  - Evaluates candidate parser files (built-in candidate strategies + optional `--candidate`)
    against committed fixtures/goldens; executes candidate in isolated child process / `bwrap`
    when available (fail closed if isolation unavailable and required); parent owns guard hashes
    and metric line; prints summary JSON, writes `selfimprove-out/summary.json` + history; exit
    nonzero on guard failure/tamper; includes adversarial selftest (`--selftest`) covering wrong
    guard golden, tampered result/metric, throwing candidate, timeout, non-finite metric and
    strategy/round selection.
  - Default rounds 4 (`color-memo-v1`, `pixel-cache-v1`, `pixel-slice-v1`, `pixel-sextet-v1`);
    `summary.pixel` keeps its shape, `summary.pixelSlice` is added and `summary.pixelSextet`
    records the round-4 strategy; `--no-pixel` / `--rounds` narrow the run.
  - npm-free Node tests under `tools/selfimprove/test/*.test.mjs` run by verify-host.
- Native persistence: `selfImproveHistory()` / `saveSelfImproveHistory(json)` bounded ≤64 KiB
  non-secret history in `SharedPreferences("rosebutton.selfimprove")`.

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
    `#insp-generated-meta`. All 28 `RosebuttonNative` methods (round-2 baseline; superseded by
  the 42-annotation / 40-unique-name 0.3.0 count above) are now reachable from bundled UI
    (or the documented loopback read-only routes).
  - `syncHost(url?)`: null/blank uses the configured `hostRelay.url`; the stored
    `hostRelay.token` is sent as `Authorization: Bearer` only when the request base equals the
    configured relay origin.
  - Press semantics are unchanged and corrected in documentation/UI: `POST /press` /
    `RosebuttonNative.press` / "Resolve press" **execute** the resolved action (Android `input`,
  bridge command, profile switch, mic toggle); they are not a dry run. Loopback has no
  bearer auth on 127.0.0.1:5190; round-4 hardening requires a loopback `Host` header, an
  allowlisted Origin and JSON `Content-Type` on state-changing POSTs.
  - Asset whitelist drops unreferenced `rosebuttonxxt/src/lib/pixel.js`; at the round-3 delta
    commit synced assets were 57 files / 2,453,434 bytes. After the later sync commits
    (`83b85ae` added `xxt-png.mjs`/decoder updates; `6011b86` refreshed the xxt colour core)
    the round-3 tree was 58 files / 2,469,308 bytes; round-4 packaging leaves **48 files /
    1,295,942 bytes** (`node tools/sync-assets.mjs --check` clean; post-tag sync made that
    1,299,484 bytes and round 5 supersedes it with **47 files / 958,021 bytes** (corrected
    baseline; earlier docs repeated 884,411 bytes), §8; 0.3.0 has 52 files / 1,106,173 bytes,
    §10).
  - Round-3 release APK (recorded at `3da3a7f`, before those post-round-3 asset syncs) rebuilt
    from the merged tree with the same keystore: 1,994,747 bytes, sha256
    `2d78ad5adfae4da01ca0cf4a1cab67b118348db562992dec212e355d9ab4ed78`, version 0.2.0 (2),
    v3 signature, zipalign/badging verified; `verify-host REQUIRE_RELEASE=1` 19/19; isolated
    emulator gate 49 pass / 0 fail / 1 skip with `ANDYPIP_GPU=swiftshader_indirect` (host GPU
    occupied, `-gpu host` gives black screenshots when no VRAM is free). The parent builds the
    round-4 release artifact from the integrated tree.

## 7. Round 4 deltas (2026-12-17)

- **Inventory re-verified on the integrated tree** [MEASURED; round-4 baseline was 28
  annotations, final 0.3.1 has **43 annotations / 41 unique JS names**]: `BridgeHttpServer.kt`
  serves the **15 legacy routes** (10 GET + 5 POST), 4 direction/media GET, 2 IR, plus **3
  round-4 read-only protocol GET routes**: `GET /clock`, `GET /events?session=…&token=…` (SSE
  `event: observation`, `rosebutton.observation/1` `native-tap` from DualSense frame diffs,
  15 s keepalive, per-subscriber thread/queue; invalid session → 400) and
  `GET /tmux/dictionary` (valid `TmuxRaw`, comment-only non-empty `listKeys`, no fabricated
  bindings). The 3 protocol routes use a strict Origin allowlist (no Origin,
  `https://appassets.androidplatform.net`, loopback `http://127.0.0.1`/`localhost`), echo
  `Vary: Origin`, `Access-Control-Allow-Headers: Authorization, Content-Type`,
  `Access-Control-Allow-Private-Network: true`, and return 403 without ACAO for other
  Origins. Round-4 hardening (final 0.3.1): every request needs a loopback `Host` header
  (403 `E_HOST`); state-changing POSTs require an allowlisted Origin (403 `E_ORIGIN`) and
  JSON `Content-Type` (415 `E_CONTENT_TYPE`); GET `/settings`/`/services` echo only
  allowlisted Origins with `Vary: Origin` (no wildcard); other legacy GET routes remain
  loopback-only/unauthenticated with wildcard CORS. `POST` to the protocol paths → 405.
- **rosebutton tab hint**: `MainActivity.onPageFinished` injects `RosebuttonBridgeHint` only
  on `/rosebutton/index.html`, pre-filling the "Connect local bridge" form with
  `http://127.0.0.1:5190` and a non-empty placeholder token; the bundle itself is unchanged
  and the page keeps using the standard host-bridge protocol (`/clock`, `/events`,
  `/tmux/dictionary`).
- **Self-improvement**: four frozen strategies (`color-memo-v1`, `pixel-cache-v1`,
  `pixel-slice-v1`, `pixel-sextet-v1`), `rounds` 1..4 default 4, `summary.pixelSextet`,
  host `--rounds` 1..4; colour corpus still 77 texts, golden digest
  `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`; self-improve tests now
  39. `tools/selfimprove/png.mjs` gained `readPngPixel` (strict CRC semantics preserved) and
  faster PNG internals.
- **Packaging**: Nerd Font icon face subset to the 54 PUA glyphs the bundle uses (934,252 →
  5,792 B); rosebuttonxxt Bold/SemiBold/Regular woff2 + OFL deduped against the rosebutton
  build at sync time (hashed URLs rewritten); inert PWA manifest/icons stripped from the APK
  copy; `verify-assets` adds duplicate-file and inline-style CSS reference checks
  (**13/13 PASS**). Synced tree **48 files / 1,295,942 bytes**.
- **Release artifact**: 0.2.1 (versionCode 3), 829,385 bytes, sha256
  `ad3a285489823a2584e398008a925c8ebfb937e5ac19dd511f4e41cce9a5dc6a`, v3 signature,
  zipalign/badging verified; `verify-host.mjs REQUIRE_RELEASE=1` 19/19; Gradle 18 suites /
  136 tests; `verify-image` 9/9.
- **Documentation**: this section plus README/MEASUREMENT/Contract updates in the round-4
  merge commits; emulator gate extension lives in `tools/verify/verify-emulator.sh` +
  `tools/verify/verify-emulator-fixtures.mjs`.
- **Extended emulator gate** (0.2.1 APK, `ANDYPIP_GPU=swiftshader`, isolated instance, no
  live DualSense attached): **62 PASS / 5 FAIL / 4 SKIP**. All pre-round-4 checks keep passing
  (`adbForward`, legacy HTTP, tabs, studio page/scroll, secret scan, cleanup). The failing
  checks are the new live-UI automation cases: `studioProbeServices` (intermittent; passed in
  the lane's earlier run), `studioGenerateMock`, `xxtColorFormats`, `bridgeUiPress`, and
  `studioSelfImprove` (validator required a string `timestamp`; Kotlin `SelfImproveHistory`
  stores finite numeric timestamps — validator fixed in `2dd9bdc` after that run). Remaining
  four live-UI checks are open follow-up. Self-improve test timing stability: CLI/self-test
  rounds use 24/32 iterations and verify-host runs the three test files serially.

## 8. Round 5 deltas (2026-12-17)

- **Base/inventory** [MEASURED]: branch `tower/apkopt/rose-release` merged `main` `5157ceb`
  (LeadRoseRuntime: studio inspector straight-alpha/perf, xxt-png perf, xxt-android fallback
  fixes, self-improve engine hardening, 40 tests / 18 selftest, verify-image 12 checks,
  verify-xxt-browser 21 checks) on top of `8a8d5dd`; sibling sources synced at `rosebutton`
  `71246b1` and `rosebuttonxxt` `4536d54` (tree-shaken Culori 4.0.2 + color-core hot paths).
  4 tabs, 28 `@JavascriptInterface` methods and the 15 legacy + 3 protocol routes are
  unchanged; all 9 post-`v0.2.1` commits are included.
- **Packaging optimizations** [MEASURED]: (1) `packaging.dex.useLegacyPackaging = true`
  compresses `classes.dex` from Stored 316,092 B (stale 0.2.1) to Defl 153,790 B (raw 318,296 B
  with post-tag fixes); (2) `packaging.resources.excludes += "/kotlin/**"` removes the 8
  `kotlin/*.kotlin_builtins` entries (12,053 B compressed; dex retains 0 `Lkotlin/*` class
  descriptors); (3) sync-time deterministic subset of the 3 shared JetBrains Mono text woff2
  weights with python3 + fontTools 4.67.0 (ASCII/Latin-1/General Punctuation/Arrows/Math/Box/
  Geometric + 225 bundle chars; hinting and OFL name records kept) cuts 184,868 -> 82,120 B raw
  (Regular 61,224->26,980, SemiBold 62,312->27,592, Bold 62,332->27,548 B); (4) type-only
  `rosebuttonxxt/src/color/schema.js` omitted; (5) per-file rolldown 1.4.0 minification of
  non-rosebutton `.js`/`.mjs` (26 files, 577,010 -> 299,999 B raw; treeshake disabled, imports
  external; `src/color/index.js` exempt for the self-improve tamper selftest); (6) Gradle
  wrapper 9.6.1 -> 9.9.4 (cached sha256), unused `androidx-core-ktx` catalog entry dropped,
  `gradle.properties` pinned to 768 MB heap / no daemon / 1 worker. Corrected 0.2.2 baseline
  synced assets: **47 files / 958,021 bytes** (earlier docs repeated 884,411 bytes); APK entries
  67 -> 58 (4 -> 3 Stored); total **829,385 -> 523,269 B (-306,116 B, -36.9%)** (corrected from
  stale 498,629 B).
- **Release artifact** [MEASURED, corrected baseline]: 0.2.2 (versionCode 4), **523,269
  bytes**, sha256 `134907751c10a5d66bc6528a3812f291198da2b7363494660eb00b463fb24f14`, APK
  Signature Scheme v3 with the same signer cert (`CN=rosebutton, O=rosebutton, C=US`, cert
  sha256 `c5be5a19…`), `zipalign -c -P 16 -v 4`, `apksigner --min-sdk-version 29` and
  `aapt2 dump badging` (package `dev.rosebutton.apk`, versionCode 4, versionName 0.2.2, minSdk
  29, targetSdk 36, non-debuggable, permissions INTERNET + TRANSMIT_IR after round 6) all pass
  via `node tools/package-release.mjs`.
- **Host gates** [MEASURED]: `verify-host.mjs` (`REQUIRE_RELEASE=1`,
  `RBAPK_RELEASE_APK=dist/rosebuttonapk-0.2.2-release.apk`) **19/19 PASS** — bridge 97/97,
  self-improve 40/40, selftest 18/18, profile ok, sync-assets clean, Gradle 18 suites / 145
  tests, fixtures 40 files, CLI parity 7/7 + spatial 39/39, image offline 12/12, release
  APK signature v3 / zipalign / badging; `verify-assets` 13/13; `verify-xxt-browser` 21/21;
  `sync-assets --check` clean (47 files / 958,021 bytes corrected baseline).
- **Emulator gate** [MEASURED]: see `README.md` Round-5 row and
  `/fast/scratch/tower-apk-mission-20261217/evidence/emulator-rose/` — isolated instance
  `rose-mission` (emulator 5760/5761, private adb 15760, bridge forward 5290, relay 5289,
  `ANDYPIP_GPU=swiftshader`, sparse 2 GiB ext4 userdata via the new `ANDYPIP_DATA_IMAGE`
  harness env because the emulator ignores `disk.dataPartition.size=2G` and demands ~7.4 GB on
  `/fast`; no DualSense attached so `liveDualsense` is an expected SKIP). Result on the final
  0.2.2 APK: **65 PASS / 3 FAIL / 4 SKIP** — 3 remaining harness-level FAILs
  (`studioGenerateMock` confirm under the sticky topbar, `bridgeUiPress` release select vs
  `press-output` android_command, `bridgeUiHostSyncToken` cascade after a WebView history
  return), SKIPs `studioExportSave`/`xxtHandoff`/`bridgeUiHostSyncMismatch` cascade plus
  `liveDualsense` (no hardware).
- **Harness fixes**: `xxtColor` validator asserts the visible quick-row strings instead of the
  legacy rgb row hidden in a closed `<details>` family; `pressOut` verifies the arm (`press`)
  and release responses separately with retries; studio/bridge readiness waits prevent stale
  layout taps after `MainActivity.selectTab` reloads a page; IME dismissal keys only on
  `mInputShown=true` (stale `mIsInputViewShown=true` caused repeated BACK and WebView history
  navigation); mock provider uses `127.0.0.1` over `adb reverse` (avoids ambiguous `localhost`
  IPv6 resolution) and `/services` completion poll is 34 s (>20 s probe budget); settings and
  prompt/confirm/generate flows retry with strict-visible checks; `ANDYPIP_DATA_IMAGE` support.
- **JS parity fixes** [MEASURED]: host `BridgeState` skips zero-timestamp/simple/audio samples
  in the physics window and raw-frame ring, prunes raw frames older than 30 s, and refreshes
  the exposed input from replayed frames on calibration; CLI `spatial --window-ms` applies the
  same sensor-tick tail filter as the APK (`rest.hex`: 20 ms -> 5 reports, 21 ms -> 6, 200 ms ->
  50; golden 39/39 unchanged). Bridge tests 95 -> 97. Remaining known gap: Kotlin
  `BridgeRuntime` still exposes the pre-calibration `lastInputJson` in `/state.input` after a
  calibration replay (optional follow-up; requires rebuilding/signing the APK); low-priority
  Kotlin profile single-line text hardening vs JS also remains unchanged.

## 9. Round 6 deltas (2026-12-18) — Consumer IR native bridge

- **Manifest** [SOURCE-VERIFIED]: `AndroidManifest.xml` adds
  `<uses-permission android:name="android.permission.TRANSMIT_IR"/>` (normal, install-time)
  and `<uses-feature android:name="android.hardware.consumerir" android:required="false"/>`,
  preserving `INTERNET`, `android.hardware.usb.host` (`required="false"`) and all components.
- **`IrBridge.kt`**: pure validation (`validatePattern` — non-empty, odd length, every slice a
  positive integer, total ≤ 2,000,000 µs; `validateCarrier` — finite positive integer) over an
  injectable `IrDevice`; `irStatus(context)` returns
  `{ok,available,hasFeature,hasService,hasEmitter,carrierRanges:[{min,max}],reason}` with
  `available=false` and explicit `reason` when the feature/service/emitter/ranges are missing,
  `hasIrEmitter()` and `getCarrierFrequencies()` guarded against `RuntimeException`
  (including AOSP null-dereference), null/empty ranges tolerated; `irTransmit(context,
  segments, carrierHz)` validates first, refuses without hardware/emitter/ranges or when no
  inclusive range covers the carrier, calls synchronous `transmit`, maps
  `SecurityException` → `E_SECURITY`, `UnsupportedOperationException` → `E_UNSUPPORTED`,
  `IllegalArgumentException` → `E_ARGUMENT`, other `RuntimeException` → `E_TRANSMIT`; success
  reports only `completion:"call-returned"` with evidence `{scope:"transmit-operation",
  remoteEffect:"unknown",deviceStateConfirmed:false,applianceResponseObserved:false}`.
- **`RosebuttonNative.kt`**: 28 → **30** methods, adding `irStatus()` and `irTransmit(json)`.
  `BridgeRuntime.irTransmitJson` accepts only a JSON object with exactly `segments:number[]`
  and `carrierHz:number`, rejecting malformed JSON (`E_JSON`), unknown/missing fields and
  wrong types (`E_ARGUMENT`), and returns `E_UNAVAILABLE` when no Android context exists.
- **`BridgeHttpServer.kt`**: 15 → **17** legacy routes, adding `GET /ir/status` and
  `POST /ir/transmit` with the strict Origin allowlist (403 without ACAO for other Origins),
  `Vary: Origin` echo, `application/json`-only POST (415 `E_CONTENT_TYPE`), malformed JSON →
  400 `E_JSON`, wrong method → 405 `E_METHOD`, and no new auth/permission model; existing
  routes/tests unchanged.
- **Tests**: `IrBridgeTest.kt` covers the valid 59-slice LG AC OFF pattern (38 kHz, 51,800 µs),
  empty/even/zero/negative/fractional/over-2 s rejection, carrier validation, no-feature/no-
  service/no-emitter/null-empty-throwing-ranges status paths, fake-device transmit success and
  exception mapping, JSON contract/unknown-field rejection, and strict-Origin/Content-Type
  HTTP route behavior. No real IR hardware exists on the host/emulator, so real LG AC emission
  remains unverified.

## 10. Round 3 deltas (2026-12-18) — 0.3.0 direction/media release

- **Version/packaging**: `app/build.gradle.kts` versionCode 5 / versionName 0.3.0; minSdk 29 /
  targetSdk 36; R8 enabled; `useLegacyPackaging=true`; v3 signing; no native `lib/` entries;
  permissions exactly `INTERNET` + `TRANSMIT_IR`; `debuggable=false`. Signed release
  `dist/rosebuttonapk-0.3.0-release.apk` is **652,390 bytes** (sha256
  `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`), 63 ZIP entries,
  0 `lib/` entries, budget **≤ 700,000 B**, delta **+129,121 B (+24.676%)** vs corrected
  0.2.2 baseline 523,269 B. `tools/package-release.mjs` enforces budget/permissions/lib
  entries and records `size_bytes`, `size_budget`, `permissions`, `lib_entries`, baseline
  and delta in the release JSON. Synced assets: **52 files / 1,106,173 bytes** (direction
  page, all-kind 28-model catalog, self-improve 6-strategy engine).
- **Direction core**: `tools/sync-direction.mjs` projects ytchan `platforms/*.json` into
  `web/direction/platforms.json` (`rosebutton.direction.platforms.v1`, 6 platforms, source
  revision `fc168286db4899575219723a1d3b906170269c05`); `DirectionPlan.kt` parses it and
  computes provider plans for `cover|clip|music_cover|music_wrap|audio`. Live-source
  deviation: x `music_wrap` targets `profiles.landscape` **1920×1080** (contract prose said
  1280×720); `music_cover` remains 1280×720. Spotify `clip=null`, pornhub
  `cover.source=clip_frame`, additive `profiles`/`cover.source`/`no_upscale` keys.
- **AMR/media core**: all 8 kinds (image, video, audio_speech, audio_music,
  audio_sound_effects, audio_generations, 3d_generations, world_generations; 28 entitled
  models), budget/ledger (`budget_required` / `budget_exceeded` / `outcome_unknown` stop
  gate), generalized generated media store (`image|video|audio|asset` + sidecars), Range
  serving, portable `MediaPolicy`/`MediaVerify`/`ImageNormalize`/`VideoCompose`, MediaStore
  export generalized by MIME, spatial direction shared Kotlin/JS (18 byte-exact fixtures),
  additive self-improve strategies `cover-grid-v1` / `palette-extract-v1` (base 4 unchanged).
- **Shell/routes**: **43 `@JavascriptInterface` annotations / 41 unique JS names** in 0.3.1
  (round-3 baseline was 42 annotations / 40 unique names; round 4 adds
  `openDesignStageReference`); 4 read-only GET routes
  `/direction/platforms`, `/direction/plan?platform=&role=`, `/media/list`, `/media/meta?id=`
  (24 method+path pairs / 23 paths total: 15 legacy + 4 direction/media + 2 IR + 3 protocol;
  earlier "21 legacy" wording was a mislabel); direction sub-page at `/direction/index.html` linked from
  Studio (4 tabs preserved); 45 static asset routes verified.
- **Host gate** [MEASURED]: `verify-host.mjs REQUIRE_RELEASE=1` **26/26 PASS**
  (`/fast/scratch/rbx-r3/evidence/host-release.json`): bridge 107/107, self-improve 48/48 +
  selftest 20/20, sync-assets clean, Gradle 32 suites / 252 tests, spatial 39/39,
  spatial-direction 10/10, image offline 12/12, `directionCatalog` (live ytchan + sync
  `--check`), `mediaMockMatrix` (28 dry-runs / 8 kinds, loopback POSTs=2, pre-submit ledger
  `submitting→submitted`, `outcome_unknown` stop gate), `mediaParity` (7 real fixtures,
  46 overlapping checks vs host `media verify`), release size 652,390 ≤ 700,000, 0 `lib/`,
  exact permissions, v3 signature, zipalign -P 16, metadata consistency.
  **Round-4 final (0.3.1, 2026-12-20)**: `verify-host.mjs REQUIRE_RELEASE=1` **30 PASS / 0
  FAIL / 0 SKIP** (`/fast/scratch/rbx-r4/integration/host-verify-final.json`); release
  668,386 B sha256 `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`; see
  the final summary at the end of §10.
- **Emulator gate** [MEASURED]: `verify-emulator.sh --label r10` on the signed 0.3.0 APK
  (`ANDYPIP_MEM=1536`, `ANDYPIP_GPU=swiftshader_indirect`, isolated andypip) **78 PASS / 1 FAIL
  / 1 SKIP** (`/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json`): install/launch, 4
  tabs, studio mock generation/export/xxt handoff, bridge spatial/command/correlation/host
  sync, direction nav/plan/spatial, mock AMR 8-kind dry-run matrix, budget refusal, portable
  verify vs host parity, MediaStore export + host parity, app alive/no crash/no secret leak.
  FAIL is the legacy `bridgeUiPress` UI harness (measured detail: `arm=0`,
  `press-release.xml` ENOENT; the round-4 fix in `web/bridge/bridge.js` blurs the focused
  control before native actions (`blurActiveElement()`, commit `4545651`), removing the
  duplicate release caused by injected Enter; HTTP `pressDown`/`postPress` and unit/host
  press resolution pass); SKIP is `liveDualsense` (expected without hardware; replay covered
  by `spatialReplay`).
- **Round-4 final (0.3.1, 2026-12-20)**: signed APK **668,386 bytes** (sha256
  `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, versionCode 6, 63 ZIP
  entries, 0 `lib/`, v3, zipalign -P 16, permissions `INTERNET`+`TRANSMIT_IR`, minSdk 29 /
  targetSdk 36, debuggable=false, delta +145,117 B / +27.733% vs 0.2.2 523,269 B, built
  reproducibly from merged `main`). `verify-host.mjs REQUIRE_RELEASE=1` **30 PASS / 0 FAIL /
  0 SKIP** (`/fast/scratch/rbx-r4/integration/host-verify-final.json`): bridge 130 tests,
  self-improve 61 tests, selftest 21/21 under bwrap, Gradle 34 suites / 325 tests, spatial
  39/39, spatial-direction 15, image 13, assets 17, xxt browser 21, direction/media 5
  (including `imageEditsDryRun`/`signedUploadLoopback`), release checks. Live andypip
  `emulator-5590` **20/20 interaction steps PASS**
  (`/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json`); isolated emulator
  gate r21 = `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (`/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`, 0 FAIL
  expected). Round-4 surfaces: 43/41 native methods incl. `openDesignStageReference`; image
  edits/upscale/references UI; RSI 6 strategies + golden pin + direction history; spatial
  staleness 1000 ms/yaw gap guard/feature CRC/direction DualSense replay; loopback hardening;
  credential-origin binding; services `motion` probe; profile parity; synced assets 52 files
  / 1,124,566 B.
- **Verification limits**: portable verify is a subset of host `media verify` (stricter on
  dimensions/bytes/sample_rate; device `pix_fmt` skipped; parity compares overlapping checks
  only); video rescale/transcode and 24-bit FLAC/loudnorm return `needs_host_render`; no paid
  AMR calls, uploads or publication in default gates (round-3/4 live paid calls hit HTTP 402
  `insufficient_balance`); emulator verification covers isolated andypip plus live
  `emulator-5590` on 0.3.1, not a physical arm64 phone; no DualSense attached now
  (`liveDualsense` SKIP; historical live PASS 2026-12-19 and `spatialReplay` replay cover the
  path).
