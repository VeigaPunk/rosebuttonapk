# Release packaging and signing

`rosebuttonapk` 0.2.2 is built as a single universal APK (`dev.rosebutton.apk`, `minSdk 29`,
`targetSdk 36`, no native libraries) with R8 minification enabled. The APK `versionName` is
`0.2.2` and `versionCode` is `4`; the bridge runtime schema version remains `0.1.0` on purpose.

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
4. verifies `apksigner verify --verbose --print-certs --min-sdk-version 29 <apk>`, requires a
   verified v2/v3 scheme, and refuses an `Android Debug` signer;
5. checks `aapt2 dump badging <apk>`: package `dev.rosebutton.apk`, `versionCode 4`,
   `versionName 0.2.2`, `minSdk 29`, a launchable activity, and **no** `application-debuggable`;
6. copies the signed APK and writes a checksum and non-secret metadata under `dist/`.

`--keystore-properties <file>` overrides the environment lookup, `--out-dir <dir>` changes the
output directory (default `<repo>/dist`), and `--help` lists all options. Relative paths passed to
`--keystore-properties`, `--out-dir` and `--key-dir` resolve against the current working
directory. A relative `ROSEBUTTON_KEYSTORE_PROPERTIES` resolves against the repository root,
matching Gradle's `rootProject.file(...)` behavior when Gradle is invoked directly.

### Outputs

For a signed release:

- `dist/rosebuttonapk-0.2.2-release.apk`
- `dist/rosebuttonapk-0.2.2-release.sha256` — `sha256sum` format (`<hex>  <apk-name>`)
- `dist/rosebuttonapk-0.2.2-release.json` — non-secret metadata: package/version/minSdk/targetSdk,
  launchable activity, size, SHA-256, signature schemes, signer DN and certificate SHA-256,
  verification flags, build-tools version and generation timestamp. It contains no keystore
  paths, passwords, or environment values.

Verify the checksum from the `dist/` directory:

```sh
cd dist && sha256sum -c rosebuttonapk-0.2.2-release.sha256
```

### Refusing unsigned builds

`tools/package-release.mjs` refuses to package an unsigned release. Passing `--allow-unsigned`
is an explicit local-debugging escape hatch: if the build is unsigned it produces a clearly
separate `dist/rosebuttonapk-0.2.2-unsigned.apk` (plus `.sha256`/`.json` marked
`"signed": false`) and skips `apksigner`, because an unsigned APK is **not** a sideload release.
`zipalign` and badging checks (including no `application-debuggable`) still run. Passing
`--allow-unsigned` when a valid keystore is configured does not force an unsigned build: the
normal signed `-release` artifact is produced and verified. Never distribute the unsigned
artifact.

## Installing on a device or emulator

```sh
adb -s <serial> install -r dist/rosebuttonapk-0.2.2-release.apk
```

A device with an older debug build installed will reject the release APK with
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` because the debug keystore and release keystore are
different. Uninstall the debug build first (this clears app data), then install the release:

```sh
adb -s <serial> uninstall dev.rosebutton.apk
adb -s <serial> install dist/rosebuttonapk-0.2.2-release.apk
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
  0.2.2 artifact is **498,629 bytes** (sha256
  `1857da3dbd7d25b24675290b61f83ad3550f109d5eb7a9a75df3e3a48ff48e53`), down from the stale 0.2.1
  build's 829,385 bytes.
- With `minSdk 29` and `enableV3Signing = true`, `apksigner verify --verbose` typically reports
  `v1=false`, `v2=false`, `v3=true`; the script requires at least one verified v2/v3 scheme and
  does not hardcode v2.
- Release builds disable WebView remote debugging (debuggable flag is off) and set
  `vcsInfo { include = false }` / `dependenciesInfo { includeInApk = false }`.
- Gradle reads signing properties at configuration time; changing the properties file or
  `ROSEBUTTON_KEYSTORE_PROPERTIES` invalidates the configuration cache. If the output is still
  `app-release-unsigned.apk`, confirm `storeFile` in the properties file and re-run with
  `--no-configuration-cache` to rule out cache staleness.
- Never paste passwords, keystore contents, or `keystore.properties` into logs, issues, or chat.
