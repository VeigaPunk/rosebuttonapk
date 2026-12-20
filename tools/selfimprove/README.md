# Recursive self-improvement (A3)

Bounded, guarded self-improvement over frozen parser strategies. There is no runtime code
generation or dynamic eval in the APK: `web/self-improve/engine.mjs` evaluates prepackaged
strategies against guards computed from the injected `rosebuttonxxt` color core, and the host
driver `tools/selfimprove/run.mjs` benchmarks isolated candidate parser files against committed
fixtures/goldens.

## Engine API — `web/self-improve/engine.mjs`

Pure ESM, browser + Node compatible (no Node built-ins, no DOM dependency, no network, no dynamic
eval). Contract §3 mentions `createSelfImprove`; this slice finalizes the public surface as exactly
four named exports instead, and WebSurfaces calls them directly:

```js
import {
  ENGINE_VERSION,          // "rosebutton.selfimprove.v1"
  listStrategies,          // -> [{id, target, label, description}]
  runSelfImprove,          // async ({color, fixtures?, rounds?, iterations?, now?, history?})
  adversarialSelfTest,     // async ({color, fixtures?})
} from "../self-improve/engine.mjs";
```

### `listStrategies(options?)`

Returns a fresh array of four frozen descriptors by default (mutating the result cannot poison later
calls). `listStrategies({extended: true})` returns all six descriptors, appending the additive
`cover-grid-v1` (`cover`) and `palette-extract-v1` (`palette`) strategies after the base four:

| id | target | summary |
|---|---|---|
| `color-memo-v1` | `color` | Value-keyed parse/format memo that clones returned colors and all 43 rows before returning them. |
| `pixel-cache-v1` | `pixel` | Decodes the base64 RGBA buffer once and samples whole-pixel coordinates with bounds checks instead of re-decoding per sample. |
| `pixel-slice-v1` | `pixel` | Validates the buffer length once and lazily decodes only the base64 quanta covering each requested pixel, caching four RGBA bytes per coordinate. |
| `pixel-sextet-v1` | `pixel` | Validates the buffer length once, decodes only the two base64 quanta covering each requested pixel through a 128-entry sextet table, and caches packed RGBA words in a fixed 1024-slot direct-mapped table (no Map, no per-entry array, no full-buffer decode). |
| `cover-grid-v1` | `cover` | Decodes the RGBA cover fixture once, computes the deterministic 8×8 integer cell-mean grid (canonical JSON digest) and returns fresh cell rows; only eligible when `fixtures.cover` is supplied. |
| `palette-extract-v1` | `palette` | Decodes the coverage RGBA fixture once and extracts the deterministic exact-byte top-8 palette ordered by count descending then packed RGBA ascending; returns fresh entries; only eligible when `fixtures.palette` is supplied. |

### `runSelfImprove({color, fixtures?, rounds?, iterations?, now?, history?})`

`color` is the injected `rosebuttonxxt` color core module/object (`parseColor`, `formatAll`,
`fromRgba8`). Optional fields:

- `fixtures.color` — `{colors?: (string|{text})[], invalid?: string[], rgba8?: number[][], goldenSha256?: string}`.
  Defaults to a built-in deterministic corpus covering all 37 parseable notations, invalid inputs,
  `lab(50 1e200 0)`, 1025-character/long-input rejection and `fromRgba8` clamp/rounding cases.
- `fixtures.pixel` — `{width, height, encodedRgba: "<strict base64 RGBA bytes>" | rgba: bytes[], points: [{x,y,rgba:[r,g,b,a]}], invalid?: [{x,y,kind?}]}`.
  The pixel strategies are evaluated only when `fixtures.pixel` is supplied; malformed fixtures,
  mismatched golden points or bad base64 fail closed. `invalid` defaults to out-of-bounds and
  fractional probes; `kind` (or `expectedKind`) is `out_of_bounds` or `invalid_coordinate`.
  `pixel-slice-v1` validates the encoded length (or raw `rgba` length) up front, decodes only the
  base64 quanta touched by requested coordinates, returns fresh `rgba.slice()` arrays (internal
  cache stays private) and mirrors the baseline coordinate/bounds error objects exactly.
  `pixel-sextet-v1` validates the same way, decodes the two quanta covering each requested pixel
  with a combined sextet lookup, caches packed RGBA words in a fixed 1024-slot direct-mapped table
  (collisions simply fall back to re-decoding), and returns fresh `rgba` arrays, mirroring the
  same coordinate/bounds and base64/padding error messages.
- `fixtures.cover` / `fixtures.palette` — RGBA cover fixtures
  `{width, height, encodedRgba | rgba, goldenSha256?}`. `cover` requires at least 8×8 pixels and
  computes the 8×8 integer cell-mean grid; `palette` extracts the exact-byte top-8 palette
  (count descending, packed RGBA ascending tie-break). Both are opt-in: when supplied, the
  matching strategy is appended to the eligible list and `rounds` accepts `1..6`; when absent,
  existing `rounds` semantics remain `1..4`.
- `rounds` — integer `1..4` (or `1..6` when cover/palette fixtures are supplied); default
  evaluates every eligible strategy in order: `color-memo-v1`, then `pixel-cache-v1`,
  `pixel-slice-v1` and `pixel-sextet-v1` when `fixtures.pixel` is supplied, then
  `cover-grid-v1` when `fixtures.cover` is supplied and `palette-extract-v1` when
  `fixtures.palette` is supplied. `rounds: 2` (with a pixel fixture) evaluates `color-memo-v1` +
  `pixel-cache-v1`, `rounds: 3` adds `pixel-slice-v1`, `rounds: 4` adds `pixel-sextet-v1`, and
  `rounds: 1` evaluates the color strategy only. Each round evaluates the next eligible strategy.
- `iterations` — integer `1..256`, default `16`; operations per timed block. Pixel rounds use
  at least 64 operations per timed block (mirroring the host driver) so fast samplers stay above
  timer noise.
- `now` — monotonic millisecond clock function; defaults to `performance.now()` (or `Date.now()`).
  Non-finite, negative, negative-zero, backwards or throwing clocks fail closed (`ok:false`,
  `E_CLOCK`).
- `history` — prior schema-valid history array; merged with this run's entries and bounded to the
  newest 64 entries. Malformed history fails closed (`E_HISTORY`).

Return value (all plain JSON-serializable):

```js
{
  ok: true,
  schema: "rosebutton.selfimprove.v1",
  baseline: { strategy: "baseline", target: "color", ms, iterations },
  best:     { strategy: "baseline" | "color-memo-v1", target: "color", ms, iterations },
  rounds: [{
    round, target, candidate, baseline_ms, best_ms, candidate_ms,
    guard_pass, guard_errors: [], kept, reason: "kept" | "no_improvement" | "guard_failed",
    timestamp // Date.now() wall milliseconds
  }],
  history, // merged, newest 64
  summary: { kept, rejected, guardFailures, baseline_ms, best_ms, speedup }
}
```

`baseline`/`best`/`summary.baseline_ms|best_ms|speedup` describe the primary `color` target;
per-target metrics are on each round (each pixel strategy has its own round, with `candidate`
equal to `pixel-cache-v1`, `pixel-slice-v1` or `pixel-sextet-v1`). Candidate guard
failure is a normal rejected round (`ok:true`, `guard_pass:false`, `kept:false`,
`summary.guardFailures++`, `best` unchanged). Baseline guard failure, tampered/hazardous guard
outputs, malformed options/fixtures/history and clock/metric fraud return
`{ok:false, schema, error:{code, message}, baseline:null, best:null, rounds:[], history, summary}`
with null metrics.

### Guards and timing

- `parseColor` results (`ok`, notation, color space/coordinates/alpha, error kind + message),
  `fromRgba8` results and every one of the 43 `formatAll` rows × 7 fields
  (`id,label,family,familyId,text,inGamut,mapped`, exact registry order) are canonicalized and
  compared against the baseline golden.
- Canonical JSON rejects non-finite numbers, negative zero, `undefined`, functions, symbols,
  accessors/non-enumerable properties, holes, non-plain objects, Proxy objects/arrays (including
  nested proxies) and cycles. JSON digest is SHA-256.
- Mutation safety: returned rows, returned parse results and colors are mutated between calls, and
  input colors are mutated between calls; stale cache hits, shared mutable rows or input mutation
  fail the guard. Guard input fixtures are also checked for mutation.
- Timed blocks compute a deterministic type-tagged fingerprint over every output field; integer
  coordinates and byte RGBA values are packed into fixed 32-bit words on an inline fast path,
  other values are IEEE-754 bit-pattern or length-framed string tagged in a slow fallback. Color
  folding hashes each length-framed string once (FNV-1a) and mixes one word per field into a dual
  state with distinct boolean tags, avoiding per-field temporary strings; every timed block must
  equal the expected fingerprint or the candidate is rejected/fails closed (stateful fakes,
  boundary-shifted fields or split coordinates cannot collide).
- Measurement: one warmup block per side, then three interleaved pairs `AB, BA, AB`; baseline and
  candidate metrics are the median of their 3 block durations. A candidate is kept iff all guards
  pass and `candidate_ms < baseline_ms * 0.95` (5% noise margin). Rejected candidates revert to
  baseline (`best_ms = baseline_ms`).
- Timed workload cycles over the first 8 parseable corpus colors. The color workload constructs a
  fresh memo instance inside each timed block; pixel blocks construct the fresh candidate sampler
  just before the timer starts (matching the host driver), so the caches start empty and are
  populated only by repetition within that block (no cross-block prewarm). Guard checks semantics
  on the entire corpus.
- Pixel guards compare every golden point and invalid-coordinate probe against the parent golden
  (equal coordinate error objects included) and check mutation safety by mutating returned
  `rgba` arrays between samples for the cached, slice and sextet samplers.

### `adversarialSelfTest({color, fixtures?})`

Returns `{ok, checks:[{id, ok, detail}]}` and never throws. Checks cover strategy catalog,
canonical-JSON hazards, SHA-256 vectors, baseline guard, wrong-row/error-message tampering,
non-finite and negative-zero outputs/metrics, shared-mutable cache, stateful timed output,
throwing candidate, input mutation, clock fraud (NaN/Infinity/-0/throw/backwards), history bounds
and validation, option/fixture rejection, pixel guards/invalid coordinates/tamper for cached,
slice and sextet samplers, bad pixel candidate rejection (shared-mutable, wrong output,
lenient invalid and stateful timed output) plus 2/3/4-round selection (when `fixtures.pixel` is
given; otherwise reported as skipped), `fixtures.color.goldenSha256` pinning against the computed
baseline golden (wrong pins fail closed), and fake-clock no-false-keep.

## Host driver — `tools/selfimprove/run.mjs`

Node 24, npm-free, zero dependencies. Run with fnm Node:

```sh
node tools/selfimprove/run.mjs --out /path/to/selfimprove-out
node tools/selfimprove/run.mjs --candidate tools/selfimprove/candidates/<file>.mjs --out <dir>
node tools/selfimprove/run.mjs --selftest --out <dir>
node tools/selfimprove/run.mjs --require-isolation --out <dir>
node tools/selfimprove/run.mjs --extended --rounds 6 --out <dir>
node tools/selfimprove/gen-golden.mjs --check
```

`--extended` derives the cover and palette RGBA fixtures from the verified committed `sample.png`
(PNG sha256 and pixel points checked against `sample-golden.json`) and adds `cover-grid-v1` and
`palette-extract-v1` to the four default rounds; `--rounds` then accepts `1..6`. The default run
without `--extended` remains the original four strategies and summary keys, plus `cover: null`,
`palette: null`, `extended: false` and the two golden digest fields under `fixtures`.

`--out <dir>` is required; there is no default output directory and the driver refuses to write
into the repository (missing `--out` exits 4 with `E_ARGUMENT`). Other defaults: synced
`app/src/main/assets/rosebuttonxxt/src/color/index.js`, committed
`app/src/main/assets/rosebuttonxxt/sample.png`, `--iterations 24`, `--timeout 5000` ms.

### What a host run does

1. Loads committed fixtures: `fixtures/color-guard-corpus.json`,
   `fixtures/color-golden.json` (pinned baseline SHA-256 golden computed by `gen-golden.mjs`) and
   `fixtures/sample-golden.json` (sample.png sha256 + golden pixel points/invalid coordinates).
2. Parent computes the baseline color guard digest from the unmodified color core and compares it
   to the committed golden (tamper/baseline drift fails closed). Parent also decodes `sample.png`
   with `tools/selfimprove/png.mjs`, verifies its sha256/dimensions/points and builds the pixel
   fixture.
3. Prepares a read-only sandbox copy (worker, protocol, primitives snapshot module, copied color
   core tree including vendor, candidate file capped at 64 KiB, symlinks rejected). Runs the worker under `bwrap --unshare-all
   --die-with-parent --new-session --cap-drop ALL --clearenv` with `/usr`, `/lib`, `/lib64`,
   `/bin`, the fnm Node install root and the sandbox only; no repo path is mounted. If bwrap is
   missing or its capability probe fails, a separate child process with a minimal env is used
   unless `--require-isolation` (then exit 3).
4. Parent generates a 16-byte nonce and owns all goldens and the clock. Worker stdout must be
   exactly nonce-prefixed JSON frames (blank lines included); stray output, malformed frames,
   oversized frames, extra frames, nonzero exit or trailing bytes fail closed. Block timing is
   parent `hrtime` from sending the `go` handshake (after `block-start`) to receiving
   `block-done`; the worker waits for `go` before running, and never reports a metric. Before
   candidate import the worker snapshots full property descriptors (keys, order, values,
   accessors, prototype, attributes) of `Object`/`Function`/`Array`/`Number`/`String`/`Boolean`/
   `Symbol`/`BigInt`/`Math`/`JSON`/`Reflect`/`RegExp`/`Date`/`Map`/`Set`/`WeakMap`/`WeakSet`/
   `Promise`/error types/typed arrays/`DataView`/`ArrayBuffer`/`Buffer`/`performance`/crypto
   (`crypto`, `createHash`, `Hash`, `Hash.prototype`) and their prototypes plus Node module
   bindings (`fs.readSync`/`writeSync`, `process.exit`) and the listed globals. Protocol digest
   helpers also snapshot `crypto.createHash` and the probe hash's original `update`/`digest`
   methods at module load so post-import crypto monkey-patching cannot affect SHA-256 guards.
   Replaced values, added or removed properties, descriptor/accessor changes and
   prototype swaps fail closed after init, after every guard, before `block-start` and after
   `block-done` (outside the parent-timed window so snapshot overhead never inflates a block).
5. Parent asserts the committed corpus covers all 37 parseable notations (missing or unexpected
   notations fail baseline guard with `E_BASELINE_GUARD`). Color strategy: isolated baseline
   guard + candidate guard (including mutation second-pass digest) must both equal the parent
   golden; warmup and every AB/BA block output fingerprint must
   equal the parent-computed expected fingerprint. Each timed candidate block runs a fresh
   `wrap(base)` instance (no cross-block cache prewarm). Pixel strategies run parent-side with the
   same per-block fresh sampler, AB/BA median and 5% margin against the baseline per-sample-decoding
   sampler: `pixel-cache-v1` decodes the buffer once, `pixel-slice-v1` lazily decodes only the
   base64 quanta covering each requested pixel, and `pixel-sextet-v1` decodes the two covering
   quanta through the direct sextet table and caches packed RGBA words in a fixed 1024-slot
   direct-mapped table. Pixel rounds run at least 64 operations per timed block (even if
   `--iterations` is lower) so sampler differences stay above timer noise. The default host run
   executes color + `pixel-cache-v1` + `pixel-slice-v1` + `pixel-sextet-v1` (`kept: 4` for the
   built-in candidate); `--rounds 2` keeps color + `pixel-cache-v1`, `--rounds 3` stops at
   `pixel-slice-v1`, and `--no-pixel` runs color only.
6. Writes `summary.json` and `history.json` atomically under `--out` (history merged and bounded to
   64). `summary.json` follows the engine shape plus `isolation`, `pixel` (the `pixel-cache-v1`
   metrics), `pixelSlice` (the `pixel-slice-v1` metrics, or `null` when that round did not run),
   `pixelSextet` (the `pixel-sextet-v1` metrics, or `null` when that round did not run),
   `fixtures`, `candidate` (`id`, `source`, `sha256`) and `artifact` (`engine_sha256`,
   `candidate_sha256`, `color_core_sha256` over the color directory tree, `node_version`,
   `bwrap_version` when bwrap isolation ran), plus `strategies`.

Candidate module contract (`--candidate <file>`): a single regular file ≤64 KiB exporting either
`export function wrap(base)` returning `{parseColor, formatAll, fromRgba8}`, or direct
`parseColor`/`formatAll`/`fromRgba8` exports (default export accepted too). Functions must be
synchronous; Promise results are rejected. Built-ins under `tools/selfimprove/candidates/`:
`good-memo.mjs` (default), `slow-pass.mjs`, `bad-guard.mjs`, `bad-cache.mjs`, `bad-timed.mjs`,
`throwing.mjs`, `hang.mjs`, `spoof-stdout.mjs`, `spoof-blank.mjs`, `proxy-result.mjs`,
`tamper-primitive.mjs`, `tamper-late.mjs`, `tamper-add-prop.mjs`, `tamper-unlisted.mjs`,
`tamper-crypto.mjs`, `forge-digest.mjs` (test-only).

Exit codes: `0` clean (candidate may be kept or rejected for no improvement), `1` guard failure /
tamper / malformed protocol / corrupt history / baseline golden mismatch, `2` worker timeout, `3`
required isolation unavailable, `4` usage, fixture I/O or output I/O error. Any failure still
writes `summary.json` when possible (`--selftest` writes `selftest.json`).

### Host selftest (`--selftest`)

Runs the engine adversarial suite, engine/host golden parity, clean good-candidate keep (all four
strategies kept, with `pixel-slice-v1` faster than `pixel-cache-v1` and `pixel-sextet-v1` kept
against baseline), wrong
guard golden rejection, guard-passing slow candidate reversion, mutation-unsafe cache rejection,
stateful timed-output rejection, fingerprint boundary-shift sensitivity, fake-frame and blank-line
stdout spoof rejection, import-time and call-time worker primitive tampering rejection
(including added-property and unlisted-builtin mutations), throwing candidate rejection, timeout
kill, 37-notation corpus coverage rejection for partial corpora, tampered color-core golden
mismatch, missing required isolation, `isolation_mode_reported` (the clean run's reported
`isolation` matches the resolved mode and is `bwrap` when `--require-isolation` is set),
non-finite/negative-zero metric rejection, pixel fixture tamper/empty-probe rejection, corrupt
history fail-closed, an extended six-round run keeping both `cover-grid-v1` and
`palette-extract-v1`, and cover/palette golden-digest parity/tamper rejection (protocol digests
accepted by the engine; wrong pins and malformed fixtures fail closed). The selftest JSON (and
`selftest.json`) includes `isolation` (resolved mode, or `null` when required isolation could not
resolve), `isolation_required`, `bwrap_version` (string under bwrap, else `null`) and `exitCode`;
an `E_ISOLATION` resolution failure records a failed `isolation_mode_reported` check instead of
crashing and exits 3 (`--require-isolation` without usable bwrap). Exits 0 only when every check
passes.

## Tests

```sh
node --test tools/selfimprove/test/png.test.mjs \
  tools/selfimprove/test/engine.test.mjs \
  tools/selfimprove/test/run.test.mjs \
  tools/selfimprove/test/guards.test.mjs
```

Tests use Node's built-in test runner and keep temporary output under `tools/selfimprove/` then
remove it; no npm dependencies.
