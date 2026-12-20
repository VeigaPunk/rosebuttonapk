# Servicing, host relay, local-model and deployment wiring

Scope: day-2 operation of the `rosebuttonapk` host relay and the in-APK
settings/services/loopback surfaces. Facts are verified against merged `main`
(2026-12-20, round-4 / **0.3.1 release, 668,386 B**, sha256
`0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`); the 0.3.0
release (`7dfeac8`, 652,390 B) is the previous baseline. Round-4 hardening
(L1-L6) is implemented and measured in the 0.3.1 build.

Labels used in tables: **MEASURED** = observed in a surviving evidence file or
command output in this repo/scratch; **SOURCE** = read from source/config;
**INFERENCE** = derived.

Surviving evidence used here:

- `/fast/scratch/rbx-r4/integration/host-verify-final.json` (final 0.3.1 host
  gate: 30 PASS / 0 FAIL / 0 SKIP, 325 Gradle tests, release metadata)
- `/fast/scratch/rbx-r4/evidence/live-andypip-031/` (live `emulator-5590`
  0.3.1 interaction run: 20/20 steps PASS + screenshots/XML)
- `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` (isolated emulator
  gate r21; `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`, 0 FAIL expected, parent confirms)
- `/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json` (historical 0.3.0
  emulator gate, 78 PASS / 1 FAIL / 1 SKIP)
- `/fast/scratch/rbx-r3/evidence/live-dualsense.json` (2026-12-19 read-only
  live relay PASS)
- `/fast/scratch/rbx-r4/baseline/` (historical 0.3.0 host/image/direction
  evidence)
- `/fast/scratch/rbx-r4/recon/R18SettingsSecrets.md`,
  `R19ServiceProbes.md`, `R20HostBridgeRelay.md`, `R31SecurityPrivacy.md`,
  `R32CrossAxis.md`

---

## 1. Topology and ports

| Port | Owner | Bind / default | Direction of access | Evidence |
|---:|---|---|---|---|
| **5189** | Host relay `tools/dualsense-bridge` (`rosebutton-dualsense-bridge serve`) | Default `--host 127.0.0.1 --port 5189`; server rejects any non-loopback host (`isLoopbackHost` → error `bridge server is loopback-only; refusing host ...`) | APK → host (`syncHost` / probes) via `adb reverse tcp:5189 tcp:5189` on a phone, or emulator alias `10.0.2.2:5189` | SOURCE `tools/dualsense-bridge/src/server.mjs:30-52,114-118,474-482`; CLI `.../bin/rosebutton-dualsense-bridge.mjs:34,349,353`; MEASURED `R20` CLI smoke |
| **5190** | In-APK loopback bridge (`BridgeHttpServer` in `BridgeRuntime.init`) | Fixed `127.0.0.1:5190` (`BridgeRuntime.PORT = 5190`; `InetAddress.getByName("127.0.0.1")`) | Host → APK push via `adb forward tcp:5190 tcp:5190`; WebView → APK loopback exact `http://127.0.0.1:5190` / `http://localhost:5190` exemption implemented in 0.3.1 (`MIXED_CONTENT_COMPATIBILITY_MODE`; live `rosebuttonBridgeConnect` PASS) | SOURCE `BridgeRuntime.kt:45`, `BridgeHttpServer.kt:24,39`, `AssetRequestMapping.kt:17-18,60`; MEASURED live andypip 0.3.1 `rosebuttonBridgeConnect` PASS |
| **5191** | **No default owner in this repo.** No code, config or contract constant listens on or references 5191. | — | If an operator reserves 5191 for an optional second service (for example a local-model gateway or a second relay instance), it must be configured explicitly and reached through loopback (`adb reverse tcp:5191 tcp:5191`) or HTTPS. The APK never opens 5191 by default. | SOURCE (repo-wide grep: only coincidental numeric matches; no 5191 constant) |

Both actual listeners are loopback-only. The APK manifest sets
`android:usesCleartextTraffic="false"` and
`res/xml/network_security_config.xml` has `base-config
cleartextTrafficPermitted="false"` with cleartext domain exceptions only for
`127.0.0.1`, `localhost`, `::1` and `10.0.2.2` (SOURCE, round-4 `::1` entry
present in merged tree).

---

## 2. Host relay service (`rosebutton-dualsense-bridge`)

### 2.1 CLI and defaults (verified from source)

```
rosebutton-dualsense-bridge serve [--port 5189] [--host 127.0.0.1]
    [--device auto|PATH] [--fixture FILE] [--token-file PATH]
    [--calibration <hex|@file>] [--profile <toml>]
```

- `--host` defaults to `127.0.0.1`; non-loopback hosts are refused (SOURCE
  `server.mjs:114-118,474-480`).
- `--port` defaults to `5189`; `0` selects an ephemeral port (used by tests).
- `--device auto` discovers Sony `054c:0ce6` (DualSense) and `054c:0df2`
  (DualSense Edge) hidraw nodes under `/sys/class/hidraw`; `off`/`none` disables
  hardware access (SOURCE `server.mjs:169-190`, `hid.mjs:16,37-117`).
- `--fixture FILE` replays fixture lines and disables live hidraw discovery;
  useful for a read-only servicing smoke without a controller.
- `--token-file PATH` enables optional bearer auth. The file is read once at
  startup; an empty file refuses to start (`token file ... is empty`). Requests
  must send `Authorization: Bearer <token>` (the server also accepts
  `?token=<token>` for `/stream` and other routes). Without `--token-file` the
  server is unauthenticated by contract (loopback only). (SOURCE
  `server.mjs:119-125,231-240`; MEASURED `R20` unauthenticated → 401, Bearer →
  200.)
- `--profile` defaults to `profiles/android.toml` relative to the repo
  (SOURCE `server.mjs:100-106`).
- `--calibration` accepts a hex string or `@file`; otherwise
  `fixtures/calibration.hex` is loaded when present.
- **No secrets are embedded in the service unit or its command line.** The
  token lives only in a `0600` file passed via `--token-file`; never paste it
  into a unit, `Environment=`, shell history, logs or evidence JSON.

Host relay routes (8, all on loopback): `GET /health`, `GET /state`,
`GET /components`, `POST /command`, `POST /frame`, `POST /calibration`,
`POST /correlation` (`GET` also returns the latest correlation), and
`GET /stream` (SSE). `POST /command` applies the command and, when a real
Sony hidraw device is open, writes an output report with `O_RDWR`
(`writeOutputFrame`); the live reader and feature `0x05` read use `O_RDONLY`.
CORS on this server echoes only loopback origins (`http(s)://127.0.0.1`,
`localhost`, `::1`); a non-loopback Origin on a non-GET request returns
`403 E_ORIGIN` (SOURCE `server.mjs:35-52,262-270`).

### 2.2 systemd user unit template

Template (adjust `%h/Projects/rosebuttonapk` to the checkout path and the Node
path to the fnm default alias on the host):

`~/.config/systemd/user/rosebutton-dualsense-bridge.service`

```ini
[Unit]
Description=rosebutton DualSense host relay (loopback 5189)
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
# A user unit runs as the invoking user; do not add User=/Group= here.
WorkingDirectory=%h/Projects/rosebuttonapk
# Node 24 comes from fnm on this host (never mise).
Environment=PATH=%h/.local/share/fnm/aliases/default/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/.local/share/fnm/aliases/default/bin/node %h/Projects/rosebuttonapk/tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs serve --host 127.0.0.1 --port 5189 --device auto --profile %h/Projects/rosebuttonapk/profiles/android.toml --token-file %h/.config/rosebutton-dualsense-bridge/token
Restart=on-failure
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
```

Notes:

- Keep `--host 127.0.0.1` (or another loopback address). The process refuses
  non-loopback binds; there is no TLS/auth gateway in this unit, so expose it
  remotely only through an HTTPS reverse proxy or `adb reverse` from a device.
- For a hardware-free smoke or maintenance window, replace `--device auto`
  with `--device off --fixture fixtures/rest.hex`; hardware discovery is then
  disabled and the server serves fixture state.
- `NoNewPrivileges`/`PrivateTmp` are conservative hardening; do not add
  `ProtectHome=` if the repo/checkout or token file lives under `%h`, and do
  not add `PrivateDevices=` if you need `/dev/hidraw*` discovery.

Install and operate:

```sh
install -d -m 700 "$HOME/.config/rosebutton-dualsense-bridge"
umask 077
head -c 32 /dev/urandom | base64 | tr -d '\n' > "$HOME/.config/rosebutton-dualsense-bridge/token"
# write the unit file above to ~/.config/systemd/user/rosebutton-dualsense-bridge.service
systemctl --user daemon-reload
systemctl --user enable --now rosebutton-dualsense-bridge.service
systemctl --user status rosebutton-dualsense-bridge.service
systemctl --user start rosebutton-dualsense-bridge.service   # after config changes
journalctl --user -u rosebutton-dualsense-bridge.service -f
```

To keep the user service available after logout/reboot without an interactive
login, enable lingering and verify it:

```sh
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
```

Lingering is a security trade-off: the relay stays running while the user is
logged out. Keep the service loopback-only and protected by `--token-file`.
Note that a lingering service may not receive a seat-based `uaccess` ACL; use
the group-based udev rule below (or run the unit inside the graphical session
and rely on `After=graphical-session.target`).

### 2.3 Read-only hidraw permissions / udev

The host relay only opens Sony `054c:0ce6` or `054c:0df2` hidraw nodes and
refuses other devices (`hid.mjs:20,37-46,151-163`). Live capture and feature
`0x05` calibration use `O_RDONLY`; only an explicit `POST /command` to a real
device uses `O_RDWR` to send output reports. For a read-only servicing posture:

- Do not run `chmod 666 /dev/hidraw*` globally.
- Grant read-only access to a dedicated group (for example `plugdev` or
  `input`) with a udev rule, or grant the active-seat user temporary access
  with `TAG+="uaccess"`:

`/etc/udev/rules.d/70-rosebutton-dualsense.rules` (read-only template):

```udev
# DualSense (054c:0ce6) and DualSense Edge (054c:0df2), read-only hidraw access
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0ce6", MODE="0440", GROUP="plugdev"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0df2", MODE="0440", GROUP="plugdev"
# Optional active-seat R/W ACL instead of the group rule (needed if /command sends output frames):
# SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0ce6", TAG+="uaccess"
```

Reload rules (never required for a fixture-only service):

```sh
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=hidraw
# replug the controller; verify ownership/mode with:
ls -l /dev/hidraw*
```

With the read-only `0440` rule, `POST /command` on a live device returns
`E_SEND`/write error (the relay still updates in-memory force state and reports
the error); use fixture replay or the optional `uaccess` R/W rule if output
frames must be sent. The user running the service must be in the chosen group
(`plugdev`/`input`) or in an active seat for the ACL. This is a template: the
unit, udev rule and linger were **not** installed or exercised in this doc
lane.

---

## 3. Local-model configuration (probe-only)

`localModel.url` is an optional service endpoint, default `""` (off), stored
under `rosebutton.settings.v1` (SOURCE `Settings.kt` `DEFAULT_LOCAL_MODEL_URL`,
`load`/`saveOrThrow`; `OpenDesignService.kt:1155-1162`):

- Accepted values: empty (`""` = disabled), HTTPS remote URL, or HTTP only for
  `127.0.0.1`, `localhost`, `::1`, `10.0.2.2` (shared URL policy
  `OpenDesignUrls.validateBaseUrl`; no userinfo/fragment/query/traversal).
- The **only** consumer in this repo is the `localModel` entry of
  `probeServices()`. It issues a single free `GET <localModel.url>/health`
  with **no Authorization header**, no redirects, response size capped at
  4 MiB, and a per-phase timeout bounded by `probeTimeoutMs` (500..5000 ms,
  default 2000) inside the 20 s total probe budget (`PROBE_TOTAL_BUDGET_MS =
  20_000`, `PROBE_MAX_BYTES = 4 MiB`). Any 2xx counts as `ok`; errors are
  sanitized to fixed codes (`E_TIMEOUT`, `E_NETWORK`, `E_HTTP`, ...), no URL
  or body is echoed (SOURCE `OpenDesignService.kt:1096-1173,1694-1770,1844-1848`;
  MEASURED unit tests in `OpenDesignServiceTest`).
- **No generation call is made to a local model.** There is no local-model
  inference route, client, or bridge method in the APK; the OpenDesign/AMR
  generation paths always target the configured `openDesign.baseUrl` (remote
  HTTPS by default) and require an explicit user confirmation/budget for paid
  submits. Do not describe the local model as an image/audio backend.
- **Default gates never call a local model, the public catalog, or any paid
  provider.** `verify-image.mjs` is offline by default (13 checks, 0 POSTs);
  `--live-free` (anonymous catalog GET; needs `RBAPK_IMAGE_API_BASE` +
  `RBAPK_IMAGE_API_KEY`) and `--paid --confirm-spend` are opt-in flags and are
  not run by default gates or the emulator gate. `verify-host.mjs` and the
  emulator harness use loopback mock servers only (SOURCE
  `tools/verify/verify-image.mjs:1012-1046`; MEASURED
  `baseline/image-verify.json` `paid.enabled=false, submit_count=0,
  post_count=0`).
- On a physical phone, reach a host-side local model over
  `adb reverse tcp:<port> tcp:<port>` with `localModel.url =
  http://127.0.0.1:<port>`, or over HTTPS. HTTP to a LAN IP is rejected by
  policy and `usesCleartextTraffic=false`.

---

## 4. Settings schema and write-only secrets

Schema: `rosebutton.settings.v1` (SOURCE `Settings.kt`, `CONTRACT.md` §settings;
MEASURED r10 `httpSettings`, `studioSettingsSave`).

Sanitized `settings()` / `GET /settings` response (secrets are **never**
returned):

```json
{
  "ok": true,
  "schema": "rosebutton.settings.v1",
  "openDesign": {
    "baseUrl": "https://amr-link.open-design.ai/api/v1/media",
    "model": "gpt-image-2.6-flare",
    "hasApiKey": false
  },
  "hostRelay": {
    "url": "http://10.0.2.2:5189",
    "hasToken": false
  },
  "localModel": { "url": "" },
  "probeTimeoutMs": 2000
}
```

Save request (`saveSettings(json)` / studio form) accepts a partial JSON
object with fields `openDesign.{baseUrl,model,apiKey}`, `hostRelay.{url,token}`,
`localModel.url`, `probeTimeoutMs` (unknown fields are rejected with
`E_ARGUMENT`):

- `probeTimeoutMs`: integer milliseconds, default `2000`, clamped
  `500..5000` (non-integer → `E_ARGUMENT`).
- Secrets `openDesign.apiKey` and `hostRelay.token`: write-only, max 4096
  characters, no whitespace/control characters, and must not appear inside any
  saved URL/model value. Omitted or `null` keeps the stored value; `""`
  clears it; any non-empty value replaces it. Clearing is delivered to the
  backend even if the previous read failed.
- `openDesign.model` is validated as an id (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`);
  default `gpt-image-2.6-flare`.
- Default URLs: `openDesign.baseUrl =
  https://amr-link.open-design.ai/api/v1/media`, `hostRelay.url =
  http://10.0.2.2:5189`, `localModel.url = ""`. Remote hosts require HTTPS;
  HTTP is allowed only for `127.0.0.1`, `localhost`, `::1`, `10.0.2.2`.

**Secret storage (Android adapter).** Non-secret fields live in `MODE_PRIVATE`
SharedPreferences (`rosebutton.settings`). Secrets are encrypted by
`AndroidSettingsBackend` with a non-exportable AndroidKeyStore AES-256-GCM key:
alias `rosebutton.settings.v1`, 256-bit key, `AES/GCM/NoPadding`, 12-byte IV
prefixed, Base64 (`NO_WRAP`), envelope `v1:<base64(iv||ct)>`, no user-auth
requirement, randomized encryption required (SOURCE
`AndroidBridgeBackends.kt:37-133`). Read failures return absent (fail closed,
generic log `settings secret unreadable`); write failures fail closed with no
secret echo. `SettingsStore.save` rolls back best-effort and returns
`E_STORAGE`/`could not persist settings`, which `OpenDesignService` maps to
`E_SECRET_STORE` and does not apply a budget change (SOURCE
`Settings.kt:303-345`, `OpenDesignService.kt:288-313`; R18 notes that
`E_SECRET_STORE` currently also covers non-secret prefs write failures).

**Credential-origin binding.**

- Base 0.3.0: `syncHost(url)` attaches `Authorization: Bearer <hostRelay.token>`
  only when the target origin (scheme + host + effective port) equals the
  configured `hostRelay.url` origin; `OpenDesignTransport.attachAuth` attaches
  the provider key only to the same origin as `openDesign.baseUrl`. Tests:
  `BridgeSyncHostTest` (4 tests, including mismatched-origin 401 without token
  echo) and transport tests; MEASURED r10 `bridgeUiHostSyncUnauth`,
  `bridgeUiHostSyncToken`, `bridgeUiHostSyncMismatch` PASS (mismatch detail:
  `E_HOST 401 without cross-origin token`). However, base 0.3.0 does **not**
  clear an existing secret when its URL's origin changes (R18 F1, MEASURED
  harness: `keyKept=true tokenKept=true` after origin change).
- **round-4 (implemented in 0.3.1):** changing `openDesign.baseUrl`'s origin
  clears the stored API key, and changing `hostRelay.url`'s origin clears the
  stored token, fail-closed, with an explicit `secretCleared`/`ok` result in
  the save response (`Settings.kt:296-380`); saved credential/URL pairing never
  leaves an old secret usable at a new origin. The `Bearer` header remains
  same-origin-only. Keeping the same origins across an upgrade retains stored
  secrets; changing an origin deliberately clears the affected secret (the
  operator can re-enter it for the new origin).

---

## 5. Phone relay recipe and cleartext policy

### Emulator (default)

- APK default `hostRelay.url = http://10.0.2.2:5189` reaches the host
  loopback listener from the emulator; the NSC permits cleartext to `10.0.2.2`.
- Host relay stays bound to `127.0.0.1:5189`; nothing is exposed on the LAN.
- To let the host call the APK loopback server (for push/curl/verification):

```sh
adb forward tcp:5190 tcp:5190
curl -fsS http://127.0.0.1:5190/health
```

### Phone over USB (`adb reverse`) — recommended

```sh
# Host relay listens on 127.0.0.1:5189 (systemd user unit above).
adb reverse tcp:5189 tcp:5189
# In Studio -> Settings, set hostRelay.url = http://127.0.0.1:5189 and save.
# Optional: APK loopback from host (not needed for normal phone use):
adb forward tcp:5190 tcp:5190
```

`127.0.0.1` cleartext is permitted by the NSC and URL policy. The reverse
mapping is tied to the adb connection; re-run after reconnect. If a local
model is served on the host, reverse its port too (for example `adb reverse
tcp:5191 tcp:5191` with `localModel.url = http://127.0.0.1:5191`; 5191 is an
operator-chosen port, not an APK default) or use HTTPS.

### Alternative: HTTPS

Set `hostRelay.url` (and/or `openDesign.baseUrl`, `localModel.url`) to an
`https://...` endpoint with a certificate trusted by the system store. Remote
cleartext is forbidden: `validateBaseUrl` rejects `http://` for non-loopback
hosts, the manifest has `usesCleartextTraffic=false`, and NSC
`base-config` has `cleartextTrafficPermitted="false"`. A plain `http://LAN-IP`
relay will be rejected by settings validation; do not attempt to work around
it with a global cleartext flag.

### WebView access to the APK loopback (implemented in 0.3.1)

In 0.3.0, `MainActivity.interceptRequest` → `AssetRequestMapping.resolve`
returned 403 for every `http(s)` URL whose host was not
`appassets.androidplatform.net`, so the rosebutton tab's prefilled
`http://127.0.0.1:5190` bridge form could not reach the loopback server
(R26/R32). Round-4 (0.3.1) permits exactly `http://127.0.0.1:5190/...` and
`http://localhost:5190/...` (GET/POST/HEAD/OPTIONS, no userinfo/fragment) by
returning `null` from the interceptor before generated-media routing, and sets
`MIXED_CONTENT_COMPATIBILITY_MODE`. Verified on live `emulator-5590`:
`rosebuttonBridgeConnect` PASS ("More" panel → Connect local bridge → outcome
`ok Bridge connected.`).

---

## 6. Bridge HTTP route/auth/CORS summary

### APK loopback server (`127.0.0.1:5190`)

**23 distinct paths / 24 method+path pairs** (SOURCE `BridgeHttpServer.kt`;
MEASURED r10 and `BridgeHttpTest`):

| Group | Count | Routes |
|---|---:|---|
| Legacy GET | 10 | `/health`, `/state`, `/components`, `/profile`, `/correlation`, `/spatial` (`?window_ms=`/`?windowMs=`, 20..2000 ms, invalid → 400 `E_ARGUMENT`), `/settings`, `/services`, `/openDesign/catalog`, `/self-improve` |
| Legacy POST | 5 | `/command`, `/frame`, `/calibration`, `/correlation`, `/press` (executes the resolved action; `/correlation` is also a GET path, so 15 legacy method+path pairs over 14 paths) |
| Direction/media GET | 4 | `/direction/platforms`, `/direction/plan?platform=&role=`, `/media/list`, `/media/meta?id=` |
| IR | 2 | `GET /ir/status`, `POST /ir/transmit` |
| Protocol GET | 3 | `GET /clock`, `GET /events?session=...`, `GET /tmux/dictionary` |

- POST to GET-only routes (`/spatial`, `/settings`, `/services`,
  `/openDesign/catalog`, `/self-improve`, `/direction/platforms`,
  `/direction/plan`, `/media/list`, `/media/meta`) → `405 E_METHOD`.
- No HTTP route exposes secret writes, paid OpenDesign submit/task/export or
  external opens — those are `RosebuttonNative` JS-interface methods only.
- **Round-4 auth/CORS (implemented in 0.3.1, SOURCE `BridgeHttpServer.kt`):**
  every request must carry exactly one loopback `Host` header
  (`127.0.0.1[:port]`, `localhost[:port]`, `[::1][:port]`) or receives 403
  `E_HOST`. State-changing POST routes (`/command`, `/frame`, `/calibration`,
  `/correlation`, `/press`) require JSON `Content-Type` (else 415
  `E_CONTENT_TYPE`) and an allowlisted Origin — absent,
  `https://appassets.androidplatform.net`, or loopback `http://127.0.0.1`/
  `localhost` — else 403 `E_ORIGIN`. GET `/settings` and `/services` echo only
  allowlisted Origins with `Vary: Origin` (no wildcard `*`); the remaining
  legacy GET routes stay loopback-only/unauthenticated with
  `Access-Control-Allow-Origin: *` for local tooling (`Cache-Control:
  no-store`; `OPTIONS` → 204). This closes the cross-origin
  `POST /press`/`/frame` reach into `su -c input ...` documented in R31 S1.
  Protocol routes (`/clock`, `/events`, `/tmux/dictionary`) and IR routes use
  the strict Origin allowlist: absent `Origin`, exact
  `https://appassets.androidplatform.net`, or loopback `http(s)` origin
  (`127.0.0.1`/`localhost`), echoed with `Vary: Origin`,
  `Access-Control-Allow-Headers: Authorization, Content-Type`,
  `Access-Control-Allow-Private-Network: true`; other Origins → 403 without
  ACAO. IR `/ir/transmit` requires `application/json` (else 415
  `E_CONTENT_TYPE`) and validates a JSON object.
- **Generated media route (same-origin, WebView only):**
  `https://appassets.androidplatform.net/opendesign/generated/<id>` (GET/HEAD
  only, id `[A-Za-z0-9._-]{1,80}`, no query/fragment/traversal, Range 206/416
  for video/audio, `Cache-Control: no-store`). It is served by the WebView
  asset server, not by the loopback server (the loopback server returns 404
  for `/opendesign/generated/*`).
- Evidence hygiene: `/settings` returns only `hasApiKey`/`hasToken`; `/services`
  whitelists `configured, ok, status, latency_ms, error`; errors do not echo
  URLs, bodies or secrets; r10 `noSecretLeak` scanned 51 files PASS. Do not
  add tokens, signed URLs, API keys or query credentials to evidence JSON.

### Host relay server (`127.0.0.1:5189`)

8 routes: `GET /health`, `GET /state`, `GET /components`, `POST /command`,
`POST /frame`, `POST /calibration`, `GET|POST /correlation`, `GET /stream`
(SSE). Optional bearer token via `--token-file`; loopback-only CORS echo; no
wildcard CORS; non-loopback Origin on non-GET → `403 E_ORIGIN`.

---

## 7. Day-2 operations

### Health checks

```sh
# Host relay (with or without token, depending on --token-file)
curl -fsS http://127.0.0.1:5189/health
# With bearer token (read from file without printing it):
curl -fsS -H "Authorization: Bearer $(cat "$HOME/.config/rosebutton-dualsense-bridge/token")" \
  http://127.0.0.1:5189/health

# APK loopback (over adb forward)
adb forward tcp:5190 tcp:5190
curl -fsS http://127.0.0.1:5190/health
curl -fsS http://127.0.0.1:5190/state
curl -fsS http://127.0.0.1:5190/settings   # sanitized; never secrets
# Free 6-probe report incl. motion (can take up to ~20 s; use --max-time 25):
curl -fsS --max-time 25 http://127.0.0.1:5190/services

# systemd user service
systemctl --user status rosebutton-dualsense-bridge.service
journalctl --user -u rosebutton-dualsense-bridge.service -n 50 --no-pager
```

The emulator gate's r10 health evidence: `httpHealth` PASS (`bridge=rosebutton
version=0.1.0 hardware=usb.connected=false`), `httpSettings` PASS (`schema=
rosebutton.settings.v1 model=gpt-image-2.6-flare hasApiKey=false hasToken=false
localModelUrl="" probeTimeoutMs=2000`), `httpServices` PASS (`services=
openDesign,publicCatalog,hostRelay,localModel,loopbackBridge
checked_at=2026-12-19T03:23:36Z`), `httpProfile` PASS (`profiles=3
mappings=21`).

### Evidence paths

| Path | What it contains | Status |
|---|---|---|
| `/fast/scratch/rbx-r4/baseline/host-verify.json` | 26/26 host checks, 252 Gradle tests, 107 bridge tests, 48 self-improve tests, selftest 20/20, direction/media, release metadata | MEASURED (baseline 0.3.0) |
| `/fast/scratch/rbx-r4/baseline/image-verify.json` | Offline image gate 12 pass / 0 fail / 0 skip, `paid.enabled=false` | MEASURED |
| `/fast/scratch/rbx-r4/baseline/direction-media-verify.json` | directionCatalog / mediaMockMatrix (28/28) / mediaParity (3/3) | MEASURED |
| `/fast/scratch/rbx-r4/baseline/selfimprove/selftest.json` | Adversarial selftest 20/20 | MEASURED |
| `/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json` | 0.3.0 emulator gate 78 PASS / 1 FAIL / 1 SKIP | MEASURED (historical; rbx-r3 path retained) |
| `/fast/scratch/rbx-r3/evidence/live-dualsense.json` | 2026-12-19 read-only live relay PASS | MEASURED (historical) |
| `/fast/scratch/rbx-r4/integration/host-verify-final.json` | Final 0.3.1 host gate: 30 PASS / 0 FAIL / 0 SKIP (130 bridge tests, 61 self-improve tests, selftest 21/21 bwrap, 34 suites / 325 tests, image 13, assets 17, xxt 21, direction/media 5, release checks) | MEASURED (final) |
| `/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json` (+ screenshots/XML) | Live `emulator-5590` 0.3.1 run: 20/20 interaction steps PASS, sha256 match | MEASURED (final) |
| `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json` | Isolated emulator gate r21 on 0.3.1 | `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (0 FAIL expected; parent confirms) |
| `/fast/scratch/rbx-r4/evidence/live-andypip/` | Earlier 0.3.0 live guest inspection artifacts (screenshots/XML) | MEASURED (historical) |
| `/fast/scratch/rbx-r4/evidence/` | Default output root for host/image/assets/xxt/emulator gates (`verify-emulator.sh` now defaults `rbx-r4`) | MEASURED (defaults) |
| `/fast/scratch/rbx-r4/l6-apk/`, `/fast/scratch/rbx-r4/l5/` | Per-lane scratch/evidence used during implementation | historical |

Do not cite removed scratch paths (`/fast/scratch/rosebuttonapk/recon/`,
`recon2/`) as live evidence.

### Reset / clear secrets

- Clear one or both secrets without changing other settings (studio has
  “Clear stored ...” checkboxes; programmatic equivalent):

```json
{"openDesign":{"apiKey":""},"hostRelay":{"token":""}}
```

  saved through `saveSettings`; verify the sanitized response shows
  `hasApiKey=false` / `hasToken=false`. An empty string clears; omitted or
  `null` keeps.
- Rotate the host relay token: stop the service, write a new `0600` token file,
  restart (`systemctl --user restart rosebutton-dualsense-bridge.service`),
  then save the new token in the APK settings (same URL origin). The old token
  is invalid as soon as the service restarts.
- Full reset: `adb uninstall dev.rosebutton.apk` removes app-private
  preferences/ciphertext, generated media/tasks and the AndroidKeyStore
  key/ciphertext from the app's perspective; `adb shell pm clear
  dev.rosebutton.apk` clears app data/files/preferences (generated library,
  settings, self-improve history) but is destructive and does not replace a
  planned upgrade. `allowBackup=false` and data-extraction exclusions mean
  settings/secrets are not migrated by Android backup.
- If the Keystore is unavailable or decryption fails, the app treats the secret
  as absent and saving fails closed with `E_SECRET_STORE`/`could not persist
  settings`; clear the secret field, fix/relock the device, and retry. Never
  log or print a saved secret to diagnose.

### Upgrade notes

- Round-4 release is **0.3.1** (`versionName 0.3.1`, `versionCode 6`):
  `dist/rosebuttonapk-0.3.1-release.apk` = **668,386 bytes** (budget ≤ 700,000
  B, headroom 31,614 B), sha256
  `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, 63 ZIP
  entries, 0 `lib/`, delta +145,117 B (+27.733%) vs 0.2.2 523,269 B, built
  reproducibly from merged `main` (same sha256 as the L6 build). Previous
  release: 0.3.0 (`versionCode 5`, 652,390 B, sha256
  `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`).
- Schemas stay compatible across 0.3.0 → 0.3.1: bridge runtime version
  `0.1.0`, settings schema `rosebutton.settings.v1`, generated-media sidecar
  `schema_version: 1`. Install with `adb install -r
  dist/rosebuttonapk-0.3.1-release.apk` (verified on live `emulator-5590`,
  20/20 steps PASS).
- Keep `openDesign.baseUrl` and `hostRelay.url` origins unchanged across
  upgrades to retain stored secrets; changing an origin deliberately clears
  the affected secret fail-closed (`secretCleared`/`ok`) in 0.3.1.
- `tools/verify/verify-host.mjs` targets `dist/rosebuttonapk-0.3.1-release.apk`
  (30 PASS / 0 FAIL / 0 SKIP on merged `main`); `verify-emulator.sh` defaults
  now use `/fast/scratch/rbx-r4/{evidence,tmp}` and include round-4 checks
  (`harnessSelfTest`, `preflightRomOut`, `webviewCdp`, `spatialReplay`,
  `rosebuttonBridgeConnect`, `directionImageEditDryRun`,
  `directionSelfImproveHistory`, `directionDualsenseReplay`, `studioShareTap`,
  `studioCatalogRefreshDefaultModel`).
- Assets are synced artifacts (**52 files / 1,124,566 B** in the 0.3.1 tree,
  `sync-assets --check` clean); after upgrading, run the host/verify gates
  rather than hand-editing `app/src/main/assets/**`.

### Honest limits

- The systemd unit, udev rule, linger and token rotation above are **templates
  not installed/tested** in this lane; only the relay CLI/server behavior and
  the r3/r4 evidence cited above were measured.
- Port 5191 has **no default service**; any use is operator-defined.
- 0.3.1 implements loopback hardening (Host loopback required, POST Origin
  allowlist + JSON Content-Type, no wildcard CORS on `/settings`/`/services`),
  origin-bound secret clearing, `::1` NSC entry and the WebView loopback
  exemption. Legacy GET routes remain loopback-only and unauthenticated
  (single-tenant guest); there is no bearer auth on 5190.
- Local-model support is **probe-only** (`GET /health`); no generation/inference
  client exists. `probeServices` reports six probes: `openDesign`,
  `publicCatalog`, `hostRelay`, `localModel`, `loopbackBridge`, `motion`.
- Physical arm64 phone, API 29–32 devices, live DualSense hardware at present,
  BT output framing and IR emission remain unverified; the 2026-12-19 live
  DualSense relay is historical evidence and `liveDualsense` SKIPs without
  hardware (`spatialReplay` covers hardware-free replay; isolated r21 is
  `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)`, 0 FAIL expected).
- Default gates are offline/loopback; paid/live provider calls (`--live-free`,
  `--paid --confirm-spend`) are opt-in and were not run for this document.
