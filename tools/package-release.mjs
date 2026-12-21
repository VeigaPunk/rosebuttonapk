#!/usr/bin/env node
// Build, verify and package the signed rosebuttonapk release APK.
// Zero dependencies, Node 24 ESM. Never prints keystore passwords or property values.
// Signing material lives outside the repository (~/.config/rosebuttonapk/ by default).

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_PACKAGE = 'dev.rosebutton.apk';
const EXPECTED_VERSION_CODE = 7;
const EXPECTED_VERSION_NAME = '0.4.0';
const EXPECTED_MIN_SDK = 29;
const EXPECTED_TARGET_SDK = 36;
const SIZE_BUDGET_BYTES = 700_000;
const BASELINE_VERSION_NAME = '0.2.2';
const BASELINE_BYTES = 523_269;
const EXPECTED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.TRANSMIT_IR',
];
const DEFAULT_ANDROID_HOME = '/home/vgpnk/Android/Sdk';
const DEFAULT_KEY_DIR = path.join(os.homedir(), '.config', 'rosebuttonapk');
const DEFAULT_KEY_ALIAS = 'rosebutton';
const GRADLE_TIMEOUT_MS = 900_000;
const TOOL_TIMEOUT_MS = 120_000;

class CliError extends Error {}

function usage() {
  return `usage: node tools/package-release.mjs [options]

Builds :app:assembleRelease with ANDROID_HOME, verifies the APK with zipalign,
apksigner and aapt2 dump badging, then writes the artifact, SHA-256 and
non-secret metadata JSON under dist/ (default).

Options:
  --init-key                     Generate a release keystore + properties file under
                                 ~/.config/rosebuttonapk/ (dir 0700, files 0600).
                                 Existing files are never overwritten. No password is printed.
  --key-dir <dir>                Target directory for --init-key (default ~/.config/rosebuttonapk).
  --alias <alias>                Key alias for --init-key (default ${DEFAULT_KEY_ALIAS}).
  --keystore-properties <file>   Signing properties file (overrides ROSEBUTTON_KEYSTORE_PROPERTIES).
  --allow-unsigned               Permit an unsigned build for local testing; writes a separate
                                 *-unsigned.apk artifact. Never use for a sideload release.
  --out-dir <dir>                Output directory (default <repo>/dist).
  --help, -h                     Show this help.

Keystore properties lookup order: --keystore-properties, ROSEBUTTON_KEYSTORE_PROPERTIES,
then <repo root>/keystore.properties. Without one, unsigned releases are refused unless
--allow-unsigned is passed. Keep keystores and passwords outside the repository.

Relative paths passed to --keystore-properties, --out-dir and --key-dir are resolved
against the current working directory; the default output directory is <repo>/dist.
--key-dir must resolve outside the repository. --allow-unsigned does not force an
unsigned build when a keystore is configured.`;
}

function clip(text, max = 1600) {
  const value = String(text ?? '').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max)}... [${value.length - max} chars truncated]`;
}

function redact(text, secrets) {
  let value = String(text ?? '');
  for (const secret of secrets) {
    if (secret) value = value.split(secret).join('<redacted>');
  }
  return value;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function escapePropertiesValue(value) {
  let out = '';
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === ' ' || ch === ':' || ch === '=' || ch === '#') out += `\\${ch}`;
    else if (code < 0x20 || code > 0x7e) {
      for (let i = 0; i < ch.length; i++) {
        out += `\\u${ch.charCodeAt(i).toString(16).padStart(4, '0')}`;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function pathLexists(target) {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function assertOutsideRepo(target, label) {
  const resolvedTarget = path.resolve(target);
  const realRoot = realpathSync(ROOT);
  let existing = resolvedTarget;
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const realExisting = realpathSync(existing);
  const realTarget = path.resolve(realExisting, path.relative(existing, resolvedTarget));
  const rel = path.relative(realRoot, realTarget);
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (!outside) {
    throw new CliError(`${label} must be outside the repository: ${target}`);
  }
}

function parseArgs(argv) {
  const opts = {
    help: false,
    initKey: false,
    allowUnsigned: false,
    keystoreProperties: null,
    outDir: null,
    keyDir: null,
    alias: DEFAULT_KEY_ALIAS,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--init-key') {
      opts.initKey = true;
    } else if (arg === '--allow-unsigned') {
      opts.allowUnsigned = true;
    } else if (arg === '--keystore-properties' || arg === '--out-dir' || arg === '--key-dir' || arg === '--alias') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new CliError(`${arg} requires a value`);
      if (arg === '--keystore-properties') opts.keystoreProperties = value;
      if (arg === '--out-dir') opts.outDir = value;
      if (arg === '--key-dir') opts.keyDir = value;
      if (arg === '--alias') opts.alias = value;
    } else {
      throw new CliError(`unknown argument: ${arg}`);
    }
  }
  if (opts.initKey && (opts.keystoreProperties || opts.outDir || opts.allowUnsigned)) {
    throw new CliError('--init-key cannot be combined with --keystore-properties, --out-dir or --allow-unsigned');
  }
  if (!opts.initKey && (opts.keyDir || opts.alias !== DEFAULT_KEY_ALIAS)) {
    throw new CliError('--key-dir and --alias are only valid with --init-key');
  }
  if (opts.alias !== null && !/^[A-Za-z0-9._-]{1,64}$/.test(opts.alias)) {
    throw new CliError('--alias must match [A-Za-z0-9._-]{1,64}');
  }
  return opts;
}

function assertMode(file, expected) {
  const actual = statSync(file).mode & 0o777;
  if (actual !== expected) {
    throw new CliError(`refusing to continue: ${file} has mode 0${actual.toString(8)}, expected 0${expected.toString(8)}`);
  }
}

function initKey(opts) {
  const keyDir = path.resolve(opts.keyDir ?? DEFAULT_KEY_DIR);
  assertOutsideRepo(keyDir, '--key-dir');
  const keystorePath = path.join(keyDir, 'release.jks');
  const propertiesPath = path.join(keyDir, 'keystore.properties');
  if (pathLexists(keystorePath) || pathLexists(propertiesPath)) {
    throw new CliError(`refusing to overwrite existing signing files in ${keyDir}; back them up and rotate manually`);
  }
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  chmodSync(keyDir, 0o700);

  const password = randomBytes(32).toString('hex');
  const tmpSuffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const tmpKeystore = path.join(keyDir, `.release.jks.tmp-${tmpSuffix}`);
  const tmpProperties = path.join(keyDir, `.keystore.properties.tmp-${tmpSuffix}`);
  const javaHome = process.env.JAVA_HOME?.trim();
  const javaKeytool = javaHome ? path.join(javaHome, 'bin', 'keytool') : null;
  const keytool = javaKeytool && existsSync(javaKeytool) ? javaKeytool : 'keytool';
  const keytoolArgs = [
    '-genkeypair',
    '-noprompt',
    '-v',
    '-storetype', 'PKCS12',
    '-keystore', tmpKeystore,
    '-alias', opts.alias,
    '-keyalg', 'RSA',
    '-keysize', '4096',
    '-validity', '10000',
    '-dname', `CN=${opts.alias}, O=rosebutton, C=US`,
    '-storepass:env', 'ROSEBUTTON_KEYTOOL_PASS',
    '-keypass:env', 'ROSEBUTTON_KEYTOOL_PASS',
  ];

  let keystorePlaced = false;
  let propertiesPlaced = false;
  try {
    // umask 077 keeps the keystore 0600 from creation; the password is passed only via env.
    const result = spawnSync(
      'sh',
      ['-c', 'umask 077; exec "$@"', 'sh', keytool, ...keytoolArgs],
      {
        cwd: keyDir,
        env: { ...process.env, ROSEBUTTON_KEYTOOL_PASS: password },
        encoding: 'utf8',
        timeout: TOOL_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    if (result.error || result.status !== 0) {
      const detail = redact(
        `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}`,
        [password],
      );
      throw new CliError(`keytool failed (${result.status ?? result.error?.code ?? 'unknown'}): ${clip(detail)}`);
    }
    chmodSync(tmpKeystore, 0o600);
    // linkSync fails with EEXIST instead of overwriting a concurrent file.
    linkSync(tmpKeystore, keystorePath);
    keystorePlaced = true;
    rmSync(tmpKeystore, { force: true });

    const properties = [
      '# rosebuttonapk release signing - secret, never commit or share',
      `storeFile=${escapePropertiesValue(keystorePath)}`,
      `storePassword=${password}`,
      `keyAlias=${opts.alias}`,
      `keyPassword=${password}`,
      '',
    ].join('\n');
    writeFileSync(tmpProperties, properties, { mode: 0o600, flag: 'wx' });
    chmodSync(tmpProperties, 0o600);
    // linkSync fails with EEXIST instead of overwriting a concurrent file and
    // never exposes a partially written properties file.
    linkSync(tmpProperties, propertiesPath);
    propertiesPlaced = true;
    rmSync(tmpProperties, { force: true });

    assertMode(keyDir, 0o700);
    assertMode(keystorePath, 0o600);
    assertMode(propertiesPath, 0o600);
  } catch (error) {
    rmSync(tmpKeystore, { force: true });
    rmSync(tmpProperties, { force: true });
    if (keystorePlaced) rmSync(keystorePath, { force: true });
    if (propertiesPlaced) rmSync(propertiesPath, { force: true });
    if (error instanceof CliError) throw error;
    throw new CliError(`failed to initialize signing material: ${redact(error?.message ?? String(error), [password])}`);
  }
  if (!propertiesPlaced) {
    throw new CliError('failed to initialize signing material: properties file was not written');
  }

  console.log('Initialized release signing material outside the repository:');
  console.log(`  directory:  ${keyDir} (mode 0700)`);
  console.log(`  keystore:   ${keystorePath} (mode 0600)`);
  console.log(`  properties: ${propertiesPath} (mode 0600)`);
  console.log('Next:');
  console.log(`  export ROSEBUTTON_KEYSTORE_PROPERTIES=${shellQuote(propertiesPath)}`);
  console.log('  node tools/package-release.mjs');
  console.log('Back up the keystore and password; losing them prevents upgrading installed releases.');
}

function resolveKeystoreProperties(opts) {
  const explicit = opts.keystoreProperties
    ? { file: path.resolve(opts.keystoreProperties), source: '--keystore-properties' }
    : null;
  if (explicit) {
    if (!existsSync(explicit.file) || !statSync(explicit.file).isFile()) {
      throw new CliError(`${explicit.source} does not point to a file: ${explicit.file}`);
    }
    return explicit.file;
  }
  const envValue = process.env.ROSEBUTTON_KEYSTORE_PROPERTIES?.trim();
  if (envValue) {
    // Match Gradle's rootProject.file(...) resolution for relative env paths.
    const file = path.isAbsolute(envValue) ? path.resolve(envValue) : path.resolve(ROOT, envValue);
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new CliError(`ROSEBUTTON_KEYSTORE_PROPERTIES points to a missing file: ${envValue}`);
    }
    return file;
  }
  const rootFile = path.join(ROOT, 'keystore.properties');
  return existsSync(rootFile) && statSync(rootFile).isFile() ? rootFile : null;
}

function resolveAndroidHome() {
  const explicit = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]
    .map((value) => value?.trim())
    .find((value) => value);
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!existsSync(resolved)) {
      throw new CliError(`ANDROID_HOME/ANDROID_SDK_ROOT points to a missing directory: ${explicit}`);
    }
    return resolved;
  }
  if (existsSync(DEFAULT_ANDROID_HOME)) return DEFAULT_ANDROID_HOME;
  throw new CliError('Android SDK not found; set ANDROID_HOME');
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function resolveBuildTools(sdk) {
  const base = path.join(sdk, 'build-tools');
  if (!existsSync(base)) throw new CliError(`build-tools directory missing under ${sdk}`);
  const versions = readdirSync(base)
    .filter((name) => /^\d+(?:\.\d+)+$/.test(name) && statSync(path.join(base, name)).isDirectory())
    .sort(compareVersions)
    .reverse();
  for (const version of versions) {
    const dir = path.join(base, version);
    const tools = {
      version,
      dir,
      zipalign: path.join(dir, 'zipalign'),
      apksigner: path.join(dir, 'apksigner'),
      aapt2: path.join(dir, 'aapt2'),
    };
    if ([tools.zipalign, tools.apksigner, tools.aapt2].every((tool) => existsSync(tool))) return tools;
  }
  throw new CliError(`no Android build-tools with zipalign/apksigner/aapt2 under ${base}`);
}

function runTool(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8',
    timeout: TOOL_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const code = typeof result.status === 'number' ? result.status : null;
  return {
    code,
    error: result.error ? result.error.message : null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function runReleaseBuild(propertiesPath, sdk) {
  const releaseDir = path.join(ROOT, 'app', 'build', 'outputs', 'apk', 'release');
  if (existsSync(releaseDir)) {
    for (const name of readdirSync(releaseDir)) {
      if (/^app-release.*\.apk$/.test(name) || /^app-release.*\.idsig$/.test(name)) {
        rmSync(path.join(releaseDir, name));
      }
    }
  }
  const gradlew = path.join(ROOT, 'gradlew');
  if (!existsSync(gradlew)) throw new CliError(`gradlew not found in ${ROOT}`);
  const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
  if (propertiesPath) {
    env.ROSEBUTTON_KEYSTORE_PROPERTIES = propertiesPath;
  } else {
    delete env.ROSEBUTTON_KEYSTORE_PROPERTIES;
  }
  console.log('Running ./gradlew :app:assembleRelease --console=plain');
  const result = spawnSync(gradlew, [':app:assembleRelease', '--console=plain'], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    timeout: GRADLE_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error?.code === 'ETIMEDOUT'
      ? `timed out after ${GRADLE_TIMEOUT_MS / 1000}s`
      : `exit ${result.status ?? result.error?.message ?? result.signal ?? 'unknown'}`;
    throw new CliError(`gradle assembleRelease failed (${reason})`);
  }
}

function locateReleaseApk() {
  const dir = path.join(ROOT, 'app', 'build', 'outputs', 'apk', 'release');
  const signed = path.join(dir, 'app-release.apk');
  const unsigned = path.join(dir, 'app-release-unsigned.apk');
  const hasSigned = existsSync(signed);
  const hasUnsigned = existsSync(unsigned);
  if (hasSigned && hasUnsigned) {
    throw new CliError('both signed and unsigned release APKs exist; remove stale outputs and retry');
  }
  if (hasSigned) return { apkPath: signed, unsigned: false };
  if (hasUnsigned) return { apkPath: unsigned, unsigned: true };
  throw new CliError(`no release APK produced under ${dir}`);
}

function verifyZipalign(tools, apkPath) {
  const result = runTool(tools.zipalign, ['-c', '-P', '16', '-v', '4', apkPath]);
  const output = `${result.stdout}${result.stderr}`;
  if (result.code !== 0) {
    throw new CliError(
      `zipalign verification failed (exit ${result.code ?? result.error ?? 'unknown'}): ${clip(output)}`,
    );
  }
  if (!/Verification successful/i.test(output)) {
    throw new CliError(`zipalign did not report success: ${clip(output)}`);
  }
  return { passed: true, alignment_bytes: 4, page_size_kb: 16, tool_version: tools.version };
}

function verifyApksigner(tools, apkPath) {
  const result = runTool(tools.apksigner, [
    'verify', '--verbose', '--print-certs', '--min-sdk-version', '29', apkPath,
  ]);
  const output = `${result.stdout}${result.stderr}`;
  if (result.code !== 0) {
    throw new CliError(
      `apksigner verification failed (exit ${result.code ?? result.error ?? 'unknown'}): ${clip(output)}`,
    );
  }
  const schemes = {};
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^Verified using (v\d+(?:\.\d+)?) scheme\b[^:]*:\s*(true|false)\s*$/);
    if (match) schemes[match[1]] = match[2] === 'true';
  }
  const signerCountRaw = output.match(/^Number of signers:\s*(\d+)\s*$/m)?.[1] ?? null;
  const signerCount = signerCountRaw === null ? null : Number(signerCountRaw);
  const signerDns = [...output.matchAll(/^Signer #\d+ certificate DN:\s*(.+?)\s*$/gm)].map((match) => match[1]);
  const signerDn = signerDns.length === 1 ? signerDns[0] : null;
  const shaRaw = output.match(/^Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$/m)?.[1] ?? null;
  const signerSha256 = shaRaw ? shaRaw.replace(/:/g, '').toLowerCase() : null;
  if (
    !/^Verifies\s*$/m.test(output) ||
    signerCount !== 1 ||
    signerDns.length !== 1 ||
    !signerDn ||
    !signerSha256 ||
    !/^[0-9a-f]{64}$/.test(signerSha256)
  ) {
    throw new CliError(`unexpected apksigner output: expected exactly one signer: ${clip(output)}`);
  }
  if (signerDns.some((dn) => /CN=Android Debug(?:,|$)/.test(dn))) {
    throw new CliError('refusing a debug-signed APK as a release artifact; configure the release keystore');
  }
  if (!schemes.v3) {
    throw new CliError(`release APK has no verified v3 signature (schemes: ${JSON.stringify(schemes)})`);
  }
  return {
    passed: true,
    min_sdk_version: 29,
    schemes,
    signer_dn: signerDn,
    signer_sha256: signerSha256,
    tool_version: tools.version,
  };
}

function verifyBadging(tools, apkPath) {
  const result = runTool(tools.aapt2, ['dump', 'badging', apkPath]);
  if (result.code !== 0) {
    throw new CliError(
      `aapt2 dump badging failed (exit ${result.code ?? result.error ?? 'unknown'}): ${clip(`${result.stdout}${result.stderr}`)}`,
    );
  }
  const text = result.stdout;
  const packageLine = text.split(/\r?\n/).find((line) => line.startsWith('package:')) ?? '';
  const pkg = packageLine.match(/\bname='([^']*)'/)?.[1] ?? null;
  const versionCode = packageLine.match(/\bversionCode='([^']*)'/)?.[1] ?? null;
  const versionName = packageLine.match(/\bversionName='([^']*)'/)?.[1] ?? null;
  const minSdk = text.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m)?.[1] ?? null;
  const targetSdk = text.match(/^targetSdkVersion:'(\d+)'/m)?.[1] ?? null;
  const launchableActivity = text.match(/^launchable-activity:\s*name='([^']*)'/m)?.[1] ?? null;
  const debuggable = /^application-debuggable(?:\s|$)/m.test(text);

  if (pkg !== EXPECTED_PACKAGE) {
    throw new CliError(`badging package mismatch: expected ${EXPECTED_PACKAGE}, got ${pkg ?? 'none'}`);
  }
  if (versionCode !== String(EXPECTED_VERSION_CODE)) {
    throw new CliError(`badging versionCode mismatch: expected ${EXPECTED_VERSION_CODE}, got ${versionCode ?? 'none'}`);
  }
  if (versionName !== EXPECTED_VERSION_NAME) {
    throw new CliError(`badging versionName mismatch: expected ${EXPECTED_VERSION_NAME}, got ${versionName ?? 'none'}`);
  }
  if (minSdk !== String(EXPECTED_MIN_SDK)) {
    throw new CliError(`badging minSdk mismatch: expected ${EXPECTED_MIN_SDK}, got ${minSdk ?? 'none'}`);
  }
  if (targetSdk !== String(EXPECTED_TARGET_SDK)) {
    throw new CliError(`badging targetSdk mismatch: expected ${EXPECTED_TARGET_SDK}, got ${targetSdk ?? 'none'}`);
  }
  if (debuggable) throw new CliError('release APK is debuggable (application-debuggable present in badging)');
  if (!launchableActivity) throw new CliError('badging is missing launchable-activity');
  const permissions = [...text.matchAll(/^uses-permission(?:-sdk-\d+)?: name='([^']+)'\s*$/gm)]
    .map((match) => match[1])
    .sort();
  const expectedPermissions = [...EXPECTED_PERMISSIONS].sort();
  const missingPermissions = expectedPermissions.filter((permission) => !permissions.includes(permission));
  const extraPermissions = permissions.filter((permission) => !expectedPermissions.includes(permission));
  if (missingPermissions.length > 0 || extraPermissions.length > 0) {
    throw new CliError(
      `badging permissions mismatch: missing=[${missingPermissions.join(', ')}] unexpected=[${extraPermissions.join(', ')}] ` +
      `(expected exactly ${expectedPermissions.join(', ')})`,
    );
  }

  return {
    passed: true,
    package: pkg,
    version_code: Number(versionCode),
    version_name: versionName,
    min_sdk: Number(minSdk),
    target_sdk: Number(targetSdk),
    debuggable: false,
    launchable_activity: launchableActivity,
    permissions,
    tool_version: tools.version,
  };
}

function listZipEntries(apkPath) {
  const buf = readFileSync(apkPath);
  let eocd = -1;
  const min = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new CliError('release APK is not a ZIP archive (EOCD not found)');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new CliError('release APK central directory is out of bounds');
  const entries = [];
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new CliError(`release APK central directory entry ${i} is malformed`);
    }
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) throw new CliError(`release APK entry ${i} name is out of bounds`);
    entries.push(buf.toString('utf8', nameStart, nameEnd));
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function writeAtomic(dest, data) {
  const tmp = `${dest}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, dest);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function copyAtomic(src, dest) {
  const tmp = `${dest}.tmp-${process.pid}`;
  try {
    copyFileSync(src, tmp);
    renameSync(tmp, dest);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (opts.initKey) {
    initKey(opts);
    return;
  }

  const propertiesPath = resolveKeystoreProperties(opts);
  if (!propertiesPath && !opts.allowUnsigned) {
    throw new CliError(
      'no release keystore configured: set ROSEBUTTON_KEYSTORE_PROPERTIES or create <repo>/keystore.properties ' +
      '(run `node tools/package-release.mjs --init-key` to create one under ~/.config/rosebuttonapk/). ' +
      'Refusing to package an unsigned release; pass --allow-unsigned for a local unsigned test build.',
    );
  }

  const sdk = resolveAndroidHome();
  const tools = resolveBuildTools(sdk);
  console.log(`Android SDK: ${sdk}; build-tools: ${tools.version}`);

  runReleaseBuild(propertiesPath, sdk);
  const { apkPath, unsigned } = locateReleaseApk();
  if (unsigned && !opts.allowUnsigned) {
    throw new CliError(
      'release build is unsigned (app-release-unsigned.apk) even though keystore properties exist; ' +
      'check storeFile in the properties file or pass --allow-unsigned for a local test build',
    );
  }

  const zipalign = verifyZipalign(tools, apkPath);
  const apksigner = unsigned ? null : verifyApksigner(tools, apkPath);
  const badging = verifyBadging(tools, apkPath);

  const bytes = statSync(apkPath).size;
  const sizeDeltaBytes = bytes - BASELINE_BYTES;
  if (bytes > SIZE_BUDGET_BYTES) {
    throw new CliError(
      `release APK size ${bytes} bytes exceeds budget ${SIZE_BUDGET_BYTES} bytes ` +
      `(delta ${sizeDeltaBytes >= 0 ? '+' : ''}${sizeDeltaBytes} vs ${BASELINE_VERSION_NAME} ${BASELINE_BYTES})`,
    );
  }
  const zipEntries = listZipEntries(apkPath);
  const libEntries = zipEntries.filter((entry) => entry.startsWith('lib/'));
  if (libEntries.length > 0) {
    throw new CliError(`release APK must not contain native lib/ entries: ${libEntries.join(', ')}`);
  }
  const sha256 = createHash('sha256').update(readFileSync(apkPath)).digest('hex');
  const outDir = path.resolve(opts.outDir ?? path.join(ROOT, 'dist'));
  mkdirSync(outDir, { recursive: true });

  const stem = unsigned
    ? `rosebuttonapk-${EXPECTED_VERSION_NAME}-unsigned`
    : `rosebuttonapk-${EXPECTED_VERSION_NAME}-release`;
  const apkName = `${stem}.apk`;
  const shaName = `${stem}.sha256`;
  const metaName = `${stem}.json`;
  const targetApk = path.join(outDir, apkName);
  copyAtomic(apkPath, targetApk);
  writeAtomic(path.join(outDir, shaName), `${sha256}  ${apkName}\n`);

  const metadata = {
    schema: 'rosebutton.release.v1',
    package: badging.package,
    version_code: badging.version_code,
    version_name: badging.version_name,
    min_sdk: badging.min_sdk,
    target_sdk: badging.target_sdk,
    launchable_activity: badging.launchable_activity,
    debuggable: badging.debuggable,
    artifact: apkName,
    bytes,
    size_bytes: bytes,
    size_budget: SIZE_BUDGET_BYTES,
    baseline_0_2_2_bytes: BASELINE_BYTES,
    size_delta_vs_0_2_2_bytes: sizeDeltaBytes,
    size_delta_vs_0_2_2_percent: Number(((sizeDeltaBytes / BASELINE_BYTES) * 100).toFixed(3)),
    permissions: badging.permissions,
    lib_entries: libEntries,
    zip_entry_count: zipEntries.length,
    sha256,
    signed: !unsigned,
    signature: apksigner
      ? {
          verified: true,
          schemes: apksigner.schemes,
          signer_dn: apksigner.signer_dn,
          signer_sha256: apksigner.signer_sha256,
        }
      : { verified: false, reason: 'unsigned build permitted by --allow-unsigned' },
    verification: {
      zipalign: {
        passed: true,
        alignment_bytes: zipalign.alignment_bytes,
        page_size_kb: zipalign.page_size_kb,
      },
      apksigner: apksigner
        ? { passed: true, min_sdk_version: apksigner.min_sdk_version, schemes: apksigner.schemes }
        : { passed: false, skipped: true, reason: 'unsigned build' },
      badging: {
        passed: true,
        debuggable: badging.debuggable,
        package: badging.package,
        version_code: badging.version_code,
        version_name: badging.version_name,
      },
      build_tools_version: tools.version,
    },
    generated_at: new Date().toISOString(),
  };
  writeAtomic(path.join(outDir, metaName), `${JSON.stringify(metadata, null, 2)}\n`);

  console.log(unsigned ? 'Packaged unsigned test build (not a sideload release):' : 'Packaged signed release:');
  console.log(`  apk:     ${targetApk}`);
  console.log(`  sha256:  ${sha256}`);
  console.log(`  checksum: ${path.join(outDir, shaName)}`);
  console.log(`  metadata: ${path.join(outDir, metaName)}`);
  if (apksigner) {
    const activeSchemes = Object.entries(apksigner.schemes)
      .filter(([, enabled]) => enabled)
      .map(([name]) => name)
      .join(', ');
    console.log(`  signer:  ${apksigner.signer_dn} (SHA-256 ${apksigner.signer_sha256}; schemes: ${activeSchemes || 'none'})`);
  }
}

try {
  main();
} catch (error) {
  const message = error instanceof CliError ? error.message : (error?.message ?? String(error));
  console.error(`package-release: ${message}`);
  process.exit(1);
}
