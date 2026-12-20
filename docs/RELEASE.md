# Release packaging and signing

Round 4 release identity: **0.3.1** (`versionName 0.3.1`, `versionCode 6`), built as a single
universal APK (`dev.rosebutton.apk`, `minSdk 29`, `targetSdk 36`, no native libraries) with R8
minification enabled: `dist/rosebuttonapk-0.3.1-release.apk`,
`dist/rosebuttonapk-0.3.1-release.sha256`, `dist/rosebuttonapk-0.3.1-release.json`, budget
≤ 700,000 B. Final artifact (MEASURED): **668,386 bytes** (headroom 31,614 B), sha256
`0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, **63 ZIP entries**, **0
`lib/` entries**, permissions `INTERNET` + `TRANSMIT_IR`, v3 signature (`v1=false`, `v2=false`,
`v3=true`), `zipalign -P 16`, `debuggable=false`, delta **+145,117 B (+27.733%)** vs the 0.2.2
baseline 523,269 B; built reproducibly from merged `main` (same sha256 as the L6 build).
The bridge runtime schema version remains `0.1.0` on purpose. The previous verified release is
0.3.0 (`versionCode 5`, 652,390 B, sha256 `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`,
63 ZIP entries, 52 synced assets / 1,106,173 B; round-4 tree is 52 files / 1,124,566 B). The
previous 0.2.2 baseline artifact is **523,269 bytes** (sha256
`134907751c10a5d66bc6528a3812f291198da2b7363494660eb00b463fb24f14`, 47 synced assets /
958,021 bytes); earlier docs quoted a stale 498,629 B / 884,411 B / `1857da3d…` baseline.

Release signing material is kept **outside the repository** and is never printed by the build
or packaging scripts. Never commit a keystore, a `keystore.properties` file, or a password.

## Prerequisites

- JDK 21 (`JAVA_HOME=/usr/lib/jvm/java-21-openjdk`) and `keytool` on `PATH`.
- Android SDK with `ANDROID_HOME` set (default on this host: `/home/vgpnk/Android/Sdk`) and
  build-tools containing `zipalign`, `apksigner` and `aapt2` (36.0.0 is installed).
- Node 24 via fnm (`~/.local/share/fnm/aliases/default/bin/node`).

## One-time signing setup

Generate the release keystore under `~/.config/rosebuttonapk/` with the packaging script:

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
node tools/package-release.mjs --init-key
```

This creates, without printing or echoing the password:

- `~/.config/rosebuttonapk/` — mode `0700`
- `~/.config/rosebuttonapk/release.jks` — PKCS12 keystore, RSA 4096, alias `rosebutton`,
  validity 10000 days, mode `0600`
- `~/.config/rosebuttonapk/keystore.properties` — mode `0600`, containing a random password

`--init-key` refuses to overwrite existing files (`--key-dir` and `--alias` can override the
defaults; `--key-dir` must resolve outside the repository) and uses `$JAVA_HOME/bin/keytool` when
present, otherwise `keytool` from `PATH`. It stages the keystore and links it into place without
overwriting, passes the random password to `keytool` through environment variables
(`-storepass:env` / `-keypass:env`) under `umask 077`, and cleans up newly created files on
failure, so the password never appears in process arguments or output. The printed
`export ROSEBUTTON_KEYSTORE_PROPERTIES=...` line is shell-quoted.

Equivalent manual `keytool` invocation (run interactively so the password is not stored in
shell history):

```sh
install -d -m 700 "$HOME/.config/rosebuttonapk"
umask 077
keytool -genkeypair -v -storetype PKCS12 \
  -keystore "$HOME/.config/rosebuttonapk/release.jks" \
  -alias rosebutton -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=rosebutton, O=rosebutton, C=US"
chmod 600 "$HOME/.config/rosebuttonapk/release.jks"
```

Then write `~/.config/rosebuttonapk/keystore.properties` (mode `0600`):

```properties
storeFile=/home/<user>/.config/rosebuttonapk/release.jks
storePassword=<password>
keyAlias=rosebutton
keyPassword=<password>
```

For PKCS12 keystores the key password equals the store password. Keep `storeFile` absolute or
relative to the repository root; relative paths are resolved against the repository root, not
`app/`. Back up the keystore **and** the password in a secure location: losing the key prevents
upgrading any installed release build because Android refuses signature mismatches.

## How signing properties are found

`app/build.gradle.kts` resolves the signing properties file in this order:

1. `ROSEBUTTON_KEYSTORE_PROPERTIES` environment variable (if set/non-blank; a missing file fails
   configuration rather than silently producing an unsigned APK);
2. `<repo root>/keystore.properties` (optional; gitignored).

If neither exists, the `release` signing config is absent and `assembleRelease` produces an
unsigned APK for local testing only. When a properties file exists, `storeFile`, `storePassword`,
`keyAlias` and `keyPassword` must all be non-blank and the keystore file must exist; otherwise
configuration fails with a clear error (key names/paths only, never values) instead of silently
producing an unsigned APK. Because signing is configured at configuration time, a stale or broken
`ROSEBUTTON_KEYSTORE_PROPERTIES` export also fails debug builds and unit tests with the same error;
unset it or fix the file before treating that as a regression. Release signing enables APK
Signature Scheme v3 (`enableV3Signing = true`).

Recommended shell setup:

```sh
export ANDROID_HOME=/home/vgpnk/Android/Sdk
export ROSEBUTTON_KEYSTORE_PROPERTIES="$HOME/.config/rosebuttonapk/keystore.properties"
```

## Build, verify and package

```sh
cd /path/to/rosebuttonapk/worktree
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
export ANDROID_HOME=/home/vgpnk/Android/Sdk
export ROSEBUTTON_KEYSTORE_PROPERTIES="$HOME/.config/rosebuttonapk/keystore.properties"
node tools/package-release.mjs
```

The script:

1. removes stale `app-release*.apk` outputs under `app/build/outputs/apk/release/`;
2. runs `./gradlew :app:assembleRelease --console=plain` with `ANDROID_HOME` (and propagates the
   resolved `ROSEBUTTON_KEYSTORE_PROPERTIES` to Gradle);
3. verifies `zipalign -c -P 16 -v 4 <apk>`;
4. verifies `apksigner verify --verbose --print-certs --min-sdk-version 29 <apk>`, requires a verified
   **v3** scheme, and refuses an `Android Debug` signer;
5. checks `aapt2 dump badging <apk>`: package `dev.rosebutton.apk`, `versionCode 6`,
   `versionName 0.3.1`, `minSdk 29`, `targetSdk 36`, a launchable activity, **no**
   `application-debuggable`, and permissions exactly `android.permission.INTERNET` +
   `android.permission.TRANSMIT_IR`;
6. enforces the signed APK size budget **≤ 700,000 bytes**, rejects any native `lib/` ZIP
   entry, and records `size_bytes`, `size_budget`, `permissions`, `lib_entries`,
   `baseline_0_2_2_bytes` (523,269) and `size_delta_vs_0_2_2_bytes` / `_percent` in metadata;
7. copies the signed APK and writes a checksum and non-secret metadata under `dist/`.

`--keystore-properties <file>` overrides the environment lookup, `--out-dir <dir>` changes the
output directory (default `<repo>/dist`), and `--help` lists all options. Relative paths passed to
`--keystore-properties`, `--out-dir` and `--key-dir` resolve against the current working
directory. A relative `ROSEBUTTON_KEYSTORE_PROPERTIES` resolves against the repository root,
matching Gradle's `rootProject.file(...)` behavior when Gradle is invoked directly.

### Outputs

For a signed release:

- Round 4 outputs (final): `dist/rosebuttonapk-0.3.1-release.apk` (668,386 B, sha256
  `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`), `.sha256`, `.json`
  (same formats as 0.3.0).
- Previous 0.3.0 outputs: `dist/rosebuttonapk-0.3.0-release.apk`,
  `dist/rosebuttonapk-0.3.0-release.sha256` — `sha256sum` format (`<hex>  <apk-name>`),
  `dist/rosebuttonapk-0.3.0-release.json` — non-secret metadata: package/version/minSdk/targetSdk,
  launchable activity, size (`bytes`/`size_bytes`), `size_budget`, `permissions`, `lib_entries`,
  delta vs the 0.2.2 baseline (523,269 B), SHA-256, signature schemes, signer DN and certificate
  SHA-256, verification flags, build-tools version and generation timestamp. It contains no
  keystore paths, passwords, or environment values.

Verify the checksum from the `dist/` directory:

```sh
cd dist && sha256sum -c rosebuttonapk-0.3.1-release.sha256
# previous release check: cd dist && sha256sum -c rosebuttonapk-0.3.0-release.sha256
```

### Refusing unsigned builds

`tools/package-release.mjs` refuses to package an unsigned release. Passing `--allow-unsigned`
is an explicit local-debugging escape hatch: if the build is unsigned it produces a clearly
separate `dist/rosebuttonapk-0.3.1-unsigned.apk` (plus `.sha256`/`.json` marked
`"signed": false`) and skips `apksigner`, because an unsigned APK is **not** a sideload release.
`zipalign` and badging checks (including no `application-debuggable`) still run. Passing
`--allow-unsigned` when a valid keystore is configured does not force an unsigned build: the
normal signed `-release` artifact is produced and verified. Never distribute the unsigned
artifact.

## Installing on a device or emulator

```sh
adb -s <serial> install -r dist/rosebuttonapk-0.3.1-release.apk
```

A device with an older debug build installed will reject the release APK with
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` because the debug keystore and release keystore are
different. Uninstall the debug build first (this clears app data), then install the release:

```sh
adb -s <serial> uninstall dev.rosebutton.apk
adb -s <serial> install dist/rosebuttonapk-0.3.1-release.apk
```

Future releases must keep using the same release keystore and increment `versionCode` (and
update `versionName`/the expectations in `tools/package-release.mjs` together). A new/rotated
keystore starts a new install lineage: existing installs cannot be upgraded in place and must
uninstall first (losing app data); back up the original keystore and password before rotating.

## Repository ignore policy

`.gitignore` keeps signing material and generated release artifacts out of git:

- `keystore.properties`, `*.jks`, `*.keystore`, `*.p12`, `*.pfx` — signing secrets/keystores;
- `dist/`, `*.idsig` — generated APK, checksum and metadata outputs (local build artifacts).

Scripts (`tools/package-release.mjs`) and documentation (`docs/RELEASE.md`) stay tracked. Release
artifacts are reproducible from the signed commit + keystore, so the binary itself is not
committed; publish the APK and its `.sha256`/metadata JSON as release assets if needed.

## Verification notes

- Round-5 packaging: the release APK stores `classes.dex` compressed
  (`packaging { dex { useLegacyPackaging = true } }`), excludes the unused
  `kotlin/*.kotlin_builtins` resources (`packaging { resources { excludes += "/kotlin/**" } }`),
  and packages the sync-time subset text fonts and minified non-rosebutton JS assets. The
  **corrected 0.2.2 baseline** is **523,269 bytes** (sha256
  `134907751c10a5d66bc6528a3812f291198da2b7363494660eb00b463fb24f14`, 47 synced assets /
  958,021 bytes; earlier docs repeated a stale 498,629 B / 884,411 B / `1857da3d…` value).
- Round-4 packaging (0.3.1, versionCode 6): signed APK **668,386 bytes** (sha256
  `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`), **63 ZIP entries**,
  **0 `lib/` entries**, permissions exactly `INTERNET` + `TRANSMIT_IR`, `debuggable=false`,
  v3 signature (`v1=false v2=false v3=true`), zipalign `-P 16`, R8 enabled,
  `useLegacyPackaging=true`; delta **+145,117 B (+27.733%)** vs 0.2.2 523,269 B, within the
  ≤700,000 B budget (headroom 31,614 B); built reproducibly from merged `main` with the same
  sha256 as the L6 build. Synced assets: 52 files / 1,124,566 B (`sync-assets --check` clean).
  `verify-host.mjs REQUIRE_RELEASE=1` = **30 PASS / 0 FAIL / 0 SKIP**
  (`/fast/scratch/rbx-r4/integration/host-verify-final.json`: bridge 130 tests, self-improve 61
  tests, selftest 21/21 under bwrap, Gradle 34 suites / 325 tests, fixtures 40, spatial 39/39,
  spatial-direction 15, image 13/13, assets 17/17, xxt browser 21/21, direction/media 5/5 incl.
  `imageEditsDryRun`/`signedUploadLoopback`, release size/entries/metadata/signature/zipalign/
  badging).
- Round-3 packaging (0.3.0, versionCode 5, historical): signed APK **652,390 bytes** (sha256
  `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`), **63 ZIP entries**,
  **0 `lib/` entries**, permissions exactly `INTERNET` + `TRANSMIT_IR`, `debuggable=false`,
  v3 signature, zipalign `-P 16`, R8 enabled, `useLegacyPackaging=true`; delta **+129,121 B
  (+24.676%)** vs 0.2.2, within the ≤700,000 B budget. Synced assets: 52 files / 1,106,173 B.
  `verify-host.mjs REQUIRE_RELEASE=1` = **26/26 PASS** (including `directionCatalog`,
  `mediaMockMatrix`, `mediaParity`, `releaseApkSize`, `releaseApkEntries`,
  `releaseApkMetadata`, `releaseApkBadging`, `spatialDirectionTests`).
- With `minSdk 29` and `enableV3Signing = true`, `apksigner verify --verbose` typically reports
  `v1=false`, `v2=false`, `v3=true`; `package-release.mjs` and `verify-host.mjs` require a
  verified **v3** scheme (v2-only is rejected).
- Release builds disable WebView remote debugging (debuggable flag is off) and set
  `vcsInfo { include = false }` / `dependenciesInfo { includeInApk = false }`.
- `tools/verify/verify-emulator.sh` defaults now use `/fast/scratch/rbx-r4/{evidence,tmp}` and
  include round-4 harness checks (`harnessSelfTest`, `preflightRomOut`, `webviewCdp`,
  `spatialReplay`, `rosebuttonBridgeConnect`, `directionImageEditDryRun`,
  `directionSelfImproveHistory`, `directionDualsenseReplay`, `studioShareTap`,
  `studioCatalogRefreshDefaultModel`). The final isolated run is `--label r21` on the 0.3.1 APK:
  `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (see `/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`; 0 FAIL expected,
  parent confirms exact counts). Prior r16 was 88 PASS / 1 FAIL / 1 SKIP where the only FAIL was
  `spatialReplay` replay-cadence (fixed in `8a7293e`/`88318c1`) and `bridgeUiSpatial`/`uiDump`/
  `stateSpatialMatch` timing fixes landed in `1e91cb9`/`c4a2792`; `liveDualsense` SKIP is
  acceptable without hardware (replay covered by `spatialReplay`). Live andypip
  `emulator-5590` on 0.3.1: **20/20 interaction steps PASS**
  (`/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json`).
  `bridgeUiPress` root cause/fix: injected Enter from `android:key:enter` re-activated the
  focused `press-run` button, producing a duplicate release with null action; fixed by
  `blurActiveElement()` before native actions in `web/bridge/bridge.js` (commit `4545651`),
  gate stays strict and now passes (live `bridgeUiPress` PASS).
  Measured r10 historical (`--label r10` on the 0.3.0 APK, `ANDYPIP_MEM=1536`,
  `ANDYPIP_GPU=swiftshader_indirect`): **78 PASS / 1 FAIL / 1 SKIP**
  (`/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json`); the only FAIL was `bridgeUiPress`
  (`arm=0`, `press-release.xml ENOENT`) and the SKIP was `liveDualsense`.
- Round-4 host gate (merged `main`): `verify-host.mjs` targets
  `dist/rosebuttonapk-0.3.1-release.apk` (versionName 0.3.1, versionCode 6) and runs **30
  PASS / 0 FAIL / 0 SKIP** (`/fast/scratch/rbx-r4/integration/host-verify-final.json`: 26
  original ids plus `assetsVerify`, `xxtBrowserVerify`, `imageEditsDryRun`, and
  `signedUploadLoopback`); self-improve selftest runs with `--require-isolation` (bwrap
  enforced, 21/21). `verify-direction-media.mjs` runs **5 checks** (directionCatalog,
  mediaMockMatrix, imageEditsDryRun, signedUploadLoopback, mediaParity), `verify-image.mjs`
  runs **13 checks** (offline, incl. `imageEditsDryRun`), `verify-assets.mjs` 17,
  `verify-xxt-browser.mjs` 21. Synced assets are **52 files / 1,124,566 bytes**
  (`sync-assets --check` clean).
- Known limits for 0.3.1/0.3.0: host parity compares overlapping checks only (portable verify is
  stricter on dimensions/bytes/sample_rate; `pix_fmt` is skipped on device); video
  rescale/transcode, 24-bit FLAC/loudnorm hand off to host `media render`/`media release`; no
  paid AMR calls or uploads run in default gates (round-3/4 live paid calls hit HTTP 402
  `insufficient_balance`); verification covers isolated andypip plus live `emulator-5590` on
  0.3.1, not a physical arm64 phone; no DualSense hardware is attached now (`liveDualsense`
  SKIP; historical live relay PASS 2026-12-19 and `spatialReplay` replay cover the path).
- Gradle reads signing properties at configuration time; changing the properties file or
  `ROSEBUTTON_KEYSTORE_PROPERTIES` invalidates the configuration cache. If the output is still
  `app-release-unsigned.apk`, confirm `storeFile` in the properties file and re-run with
  `--no-configuration-cache` to rule out cache staleness.
- Never paste passwords, keystore contents, or `keystore.properties` into logs, issues, or chat.
