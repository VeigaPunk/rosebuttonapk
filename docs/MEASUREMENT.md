# Measurement: rumble vs. motion / stereo correlation on rosebuttonapk

> **Citation note:** stale `CONTRACT.md:<line>` anchors below refer to the historical
> `profiles-docs` worktree; use the corresponding CONTRACT section names. Dead
> `/fast/scratch/rosebuttonapk/recon*` paths were removed; surviving evidence is under
> `/fast/scratch/rbx-r3/evidence/` and `/fast/scratch/rbx-r4/`. See the measured live results
> subsection in §6.

This document specifies the exact procedure for measuring how DualSense classic rumble drives the
controller's native measurement components (motion axes + stereo audio channels) on rosebuttonapk.
Normative source: `CONTRACT.md` §1 (wire format, commands, physics), §2 (host bridge tool, AFT
integration, correlation report, Android APK), §4 (transport topology). Design reference:
old `/fast/scratch/rosebuttonapk/recon/CorrelationMath.md` (removed scratch path; surviving
evidence under `/fast/scratch/rbx-r3/evidence/`). Recon evidence:
`ProbeAftAudio.md`, `DualSenseProtocol.md`, `AndypipBridge.md`, `ProbeHostDualSense.md`,
`AndypipVanilla.md`.

Evidence grades used below:

- **[MEASURED]** — observed on this host and recorded in the cited recon note. This document does
  **not** re-run any hardware or audio probe; every `[MEASURED]` claim is attributed to the recon
  note, not re-verified here.
- **[SOURCE]** — stated in `CONTRACT.md`, in a repository source file (with path:line), or in a
  recon note that read the source.
- **[INFERENCE]** — derived from the above, not directly verified/executed.

---

## 1. Purpose and observation paths

The measurement drives the DualSense with a known rumble schedule and correlates the drive
envelope against the controller's own response so that rumble is treated as a known stimulus and
motion/audio as observed components. The product contract states the three deliverables:

- send a rumble schedule,
- observe the response on native DualSense measurement components (motion axes and stereo audio
  channels),
- compute windowed envelopes, pulse-vs-baseline means, Pearson r and a lag scan.
  [SOURCE: `CONTRACT.md:25-27`]

Two observation paths exist:

1. **Native DualSense measurement components** (live hardware or fixture replay):
   - **Motion**: calibrated accelerometer and gyroscope axes from input reports, plus derived
     magnitudes/variance and pitch/roll; these are the dualsense's native IMU, not emulator
     sensors (andypip vanilla ROM has `hw.accelerometer=no`, `hw.gyroscope=no`
     [SOURCE: `CONTRACT.md:29-32`, `AndypipVanilla.md` §3.1]).
   - **Stereo audio**: left/right channels decoded from the media file via `aft extract` + PCM
     decode (the CLI path used by `measure correlate --audio <media>`), or captured live from
     `aft_mic` in a separate manual probe (§4B), and reduced to `left_rms`, `right_rms`,
     `mid_rms`, `side_rms` and `stereo_balance`; stereo channels are treated as derived axes
     correlated against rumble and motion [SOURCE: `CONTRACT.md:19-20, 343-345`]. The host has no
     DualSense audio device in its audio graph while the controller is disconnected
     [MEASURED: `ProbeAftAudio.md` §2/§6, `pactl list | grep -i dualsense` is empty], so on the
     desktop the audio leg is exercised with the file-based `aft extract` + decode path (§4A) or
     simulated reports; a live `aft_mic` capture probe (§4B) is separate and not consumed by
     `measure correlate`, and actual DualSense audio-output capture is unavailable until a
     controller and capture device exist.
2. **Fixture / simulate fallback**: `--reports <hexfile>` replay of stored input reports, or
   `--simulate` deterministic synthetic reports; the APK exposes `measureDemo()` which returns a
   deterministic simulated correlation report [SOURCE: `CONTRACT.md:312, 401`]. These paths prove
   parsing/analysis math only. Physical motor-to-sensor coupling was measured live on
   2026-12-16 (`hidraw12`: r=0.8675 @ 100 ms accel variance, gyro r=0.422 @ 90 ms) and via the
   2026-12-19 read-only relay (`/fast/scratch/rbx-r3/evidence/live-dualsense.json`), not in the
   synthetic path; no DualSense is attached now.

---

## 2. Host bridge `measure correlate`

### 2.1 CLI and parameters

Entry point: `tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs`
[SOURCE: `CONTRACT.md:304-312`].

```
rosebutton-dualsense-bridge.mjs measure correlate \
  --left N --right N --cycles N --on-ms N --off-ms N \
  [--device auto|PATH] [--pre-ms N] [--post-ms N] \
  [--audio <media>] [--reports <hexfile>] [--simulate] [--json]
```

| Parameter | Meaning / range |
|---|---|
| `--left N` | Left motor (`motor_left`, strong/heavy, common offset 3) drive level. `0..255` u8, matching the strict command grammar `rumble <left 0..255> <right 0..255> <duration_ms 1..65535> [v1\|v2]` [SOURCE: `CONTRACT.md:241, 224-225`; report example uses `left: 200, right: 120` [SOURCE: `CONTRACT.md:352`]]. |
| `--right N` | Right motor (`motor_right`, weak/light, common offset 2) drive level, `0..255` u8 [SOURCE: `CONTRACT.md:241, 224-225, 352`]. |
| `--cycles N` | Number of ON/OFF pulse cycles (positive integer) [SOURCE: `CONTRACT.md:312, 352`]. |
| `--on-ms N` | ON duration per cycle in ms. The CLI flag list does not state a numeric bound; the protocol command grammar bounds `duration_ms` to `1..65535` [SOURCE: `CONTRACT.md:224`]; use positive integer ms within that bound [INFERENCE on the CLI-specific bound]. |
| `--off-ms N` | OFF (baseline) duration per cycle in ms, positive integer [INFERENCE; schedule field in report schema `CONTRACT.md:352`]. |
| `--device auto\|PATH` | Live hidraw target: `auto` (default) discovers a Sony `054c:0ce6/0df2` node via `src/hid.mjs`; `PATH` must exist and pass the Sony identity guard (non-Sony nodes are refused). Internal `off`/`none` disables live capture. Added by the integration slice [SOURCE: `CONTRACT.md:312` baseline flags + `CONTRACT.md:325-330` hardware rules]. |
| `--pre-ms N` | Lead-in capture time before the first ON window, ms, default `1000` (0..600000). Live capture timeline is `pre_ms + cycles*(on_ms+off_ms) + post_ms`. |
| `--post-ms N` | Tail capture time after the last cycle, ms, default `1000` (0..600000). |
| `--audio <media>` | Media file decoded by the 4A CLI path: `aft extract` + strict WAV/ffmpeg stereo PCM decode (§4A, §5). The audio timeline starts at media t=0; no `aft start`/`aft_mic` capture, no ~0.25 s offset and no 0.5585× attenuation. |
| `--reports <hexfile>` | Replay input reports from a hex file (one wire report per line, 64/78/10 B) instead of reading live hardware. |
| `--simulate` | Deterministic synthetic report stream for the measurement. |
| `--json` | Print machine-readable JSON (the correlation report). |

Source selection is reported as `"source": "live|fixture|simulate"` in the report
[SOURCE: `CONTRACT.md:351`]; `--reports` selects fixture, `--simulate` selects simulate, otherwise
live [INFERENCE from flag names + schema enum]. `--fixture FILE` is a `serve` option
(`serve [--port 5189] [--host 127.0.0.1] [--device auto|PATH] [--fixture FILE] [--token-file PATH]`,
`CONTRACT.md:311`) [SOURCE].

Live-mode behavior when neither `--reports` nor `--simulate` is given [MEASURED in
`tools/dualsense-bridge/test/live.test.mjs` with injected device callbacks]:

- Hardware present: resolves the Sony device, reads feature `0x05` calibration (fallback
  `--calibration` then `fixtures/calibration.hex` with a note if the feature read fails), writes
  the schedule frames while polling input reports every 4 ms, and returns `source: "live"`.
- No device found with `auto` (including `--device auto`): non-crashing empty report with
  `source: "live"` (contract enum), `motion.samples: 0`, and explicit notes stating that no Sony
  hidraw device was found and live capture was **not** performed. With `--audio` and no live
  capture, the source is `fixture` (audio-only decode path, as before).
- Explicit `--device PATH` missing/non-Sony/unusable: typed CLI error JSON with
  `E_DEVICE_NOT_FOUND`, `E_DEVICE_NOT_SONY`, or `E_DEVICE_IO` and exit code 1.

### 2.2 Envelope construction and statistics

Per `CONTRACT.md:346-378` and the aligned design in `CorrelationMath.md`:

- **Live capture timeline vs analysis timeline**: live capture runs for
  `pre_ms + cycles*(on_ms+off_ms) + post_ms`. Captured samples carry host-poll timestamps
  (`t_ms`) shifted so the first ON window starts at `t_ms = 0` (pre-window samples are negative,
  post-window samples exceed schedule length); the windowed envelopes, drive envelope, pulse vs
  baseline means and lag scan use the schedule timeline `cycles*(on_ms+off_ms)` at 20 ms hop /
  50 ms window, lag scan ±100 ms step 5 ms. Pre/post time provides lead-in/tail capture but is
  not part of the report windows. [MEASURED: `src/live.mjs`, `test/live.test.mjs`]
- **Drive envelope**: built from the ON/OFF schedule — each cycle is `on_ms` ON with motor levels
  `left`/`right` followed by `off_ms` OFF (zero drive). Per window, the drive envelope is the
  time-weighted average of the scheduled motor level over the window (exact overlap integration
  in `CorrelationMath.md` §3.3); Pearson r is scale-invariant, so normalizing `left/right` to
  0..1 internally does not change `r` [SOURCE: `CONTRACT.md:346-378`; design detail INFERENCE
  from `CorrelationMath.md` §3.2-3.3].
- **Single drive envelope when `left != right`** [INFERENCE; CONTRACT silent]: the report schema
  has one `r`/`lag_ms` pair per component and does not define how `left`/`right` reduce to one
  drive envelope when `left != right`. `CorrelationMath.md` §3.3 defines `drive_left`,
  `drive_right` and `drive_sum` and §6.2 scans each separately, while
  `AudioStereoDerivation.md` §5.3 uses the average `(left_norm + right_norm) / 2`. The emitted
  implementation picks the average convention `(left + right) / 510` (zero when both motors are
  0), computes exact ON-interval overlap per window over `[t0, min(t0+window_ms, schedule_total)]`
  and appends `DRIVE_CONVENTION_NOTE` to `notes` [MEASURED: `driveWindowAverage` /
  `buildCorrelationReport` in `src/correlate.mjs` and regression tests in `test/correlation.test.mjs`].
- **Window clipping**: motion and audio windows are clipped to the schedule timeline
  `cycles*(on_ms+off_ms)`, so pre-roll/post-roll live samples and media frames beyond the
  schedule end do not leak into the final windows [MEASURED: `endMs` clipping in
  `motionEnvelopes`/`audioEnvelopes` + regression test].
- **Window grid**: window hop **20 ms**; motion analysis window **50 ms** [SOURCE:
  `CONTRACT.md:376`]. Note: `CorrelationMath.md` §4.1 proposed 100 ms window / 25 ms hop and
  ±500 ms lag as a design starting point; the normative contract value is 20 ms hop, 50 ms
  motion window, and lag scan range below, which takes precedence [SOURCE: `CONTRACT.md:376`
  vs `CorrelationMath.md` §4.1/§6.2; conflict resolution INFERENCE].
- **Pearson r**: computed over the drive envelope versus each component envelope across the
  measurement timeline [SOURCE: `CONTRACT.md:376-377`]. Window statistic formulas for the motion
  components are exactly those in `CONTRACT.md` §1 "Physics component" (`CONTRACT.md:150-180`) /
  `rosebutton-agent/src/pad/measure.ts:61-96`:
  - `accel_magnitude_g = |mean(accel_g)|` (magnitude of the mean vector),
  - `accel_variance_g2 = max(0, mean(|a|²) - |mean(a)|²)`,
  - `gyro_magnitude_dps = |mean(gyro_dps)|`,
  - `pitch_deg` / `roll_deg` from `pitchRollDeg(accelMeanG)` (front hemisphere `y >= 0`:
    `pitch = atan2(-z,y)*180/π`, `roll = atan2(x,y)*180/π`; back hemisphere folded as specified in
    `CONTRACT.md:156-160` and `measure.ts:110-135`).
  - Gyro uses `calibrateImu` kernel semantics (bias is not subtracted) [SOURCE:
    `CONTRACT.md:143-148`, `CorrelationMath.md` §1].
  - `rate_hz = (count-1) * 3_000_000 / ((lastTicks - firstTicks) >>> 0)` when `count>1` and
    span > 0 [SOURCE: `CONTRACT.md:153`, `measure.ts:86`].
- **Lag scan**: `-100..+100 ms`, step **5 ms**, selecting the lag with maximum `|r|` [SOURCE:
  `CONTRACT.md:376`]. Sign convention: pair `drive(t)` with `component(t + lag_ms)`; positive
  `lag_ms` means the measured component lags the drive [INFERENCE from `CorrelationMath.md`
  §6.2; the contract states only the range/step and max-|r| selection].
- **5 ms lag step vs 20 ms hop** [INFERENCE; CONTRACT silent]: CONTRACT fixes only the range
  `-100..+100 ms` and step 5 ms, while envelopes are spaced at the 20 ms hop.
  `CorrelationMath.md` §6.2 requires lag steps to be integer multiples of the hop without
  interpolation (default ±500 ms, step = hop = 25 ms), which conflicts with the contract's 5 ms
  step. The implementation must fix a convention — e.g. compute envelopes on an internal 5 ms
  grid and resample for the reported 20 ms hop, or linearly interpolate the component envelope
  at each 5 ms lag — and document it in `notes`.
- **Zero-variance / insufficient windows** [INFERENCE; CONTRACT silent]: CONTRACT only shows
  `r: 0.0` in the schema example and does not define degenerate cases. `CorrelationMath.md`
  §6.1/§6.4 returns `r = null` (with `notes` such as `zero_variance:<name>` /
  `insufficient_windows`) when variance is zero or paired windows are below `min_windows`
  (default 8). The implementation must pick a fixed convention (`r: 0` or `null`, `lag_ms: 0`,
  plus a `notes` entry), never emit `NaN`/`Infinity`, and record the chosen convention.
- **`pulse_mean` / `baseline_mean`**: means of the raw component metric in ON windows (pulse) and
  OFF/baseline windows respectively [SOURCE: `CONTRACT.md:378`].
- **Motion components**: `accel_magnitude_g`, `accel_variance_g2`, `gyro_magnitude_dps`,
  `pitch_deg`, `roll_deg` [SOURCE: `CONTRACT.md:355-359`]. The CONTRACT report schema has
  `accel_variance_g2` but no `gyro_variance_dps2`; gyro vibration energy is not a report
  component unless an implementation adds extra keys [INFERENCE].
- **Audio components**: `left_rms`, `right_rms`, `mid_rms`, `side_rms` plus `stereo_balance`
  [SOURCE: `CONTRACT.md:362-368`].
- **Derived axes**: stereo audio channels are derived axes correlated against rumble and each
  motion axis, reported under `derived_axes` as `"<audio axis>": {"vs_rumble": {"r","lag_ms"},
  "vs_<motion axis>": {"r","lag_ms"}}` [SOURCE: `CONTRACT.md:370-372`].
- **`notes`**: string array for run caveats (e.g., fixture source, missing audio, AFT fallback,
  controller absent) [SOURCE: `CONTRACT.md:373`].

### 2.3 Exact report JSON schema (`rosebutton.correlation.v1`)

Reproduced from `CONTRACT.md:346-378`:

```json
{
  "schema": "rosebutton.correlation.v1",
  "source": "live|fixture|simulate",
  "rumble": {"left": 200, "right": 120, "cycles": 2, "on_ms": 300, "off_ms": 300},
  "motion": {
    "samples": 0,
    "components": {
      "accel_magnitude_g": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "accel_variance_g2": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "gyro_magnitude_dps": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "pitch_deg": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "roll_deg": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0}
    }
  },
  "audio": {
    "via": "aft|none",
    "media": "path",
    "sample_rate": 48000,
    "frames": 0,
    "components": {
      "left_rms": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "right_rms": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "mid_rms": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "side_rms": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0}
    },
    "stereo_balance": 0.0
  },
  "derived_axes": {
    "<audio axis>": {
      "vs_rumble": {"r": 0.0, "lag_ms": 0},
      "vs_<motion axis>": {"r": 0.0, "lag_ms": 0}
    }
  },
  "notes": []
}
```

Field notes:

- `rumble.left` / `rumble.right` are the requested u8 motor levels matching the command grammar
  (`0..255`; example 200/120) [SOURCE: `CONTRACT.md:241, 352`].
- `audio.via` is `"aft"` when the audio path ran, `"none"` when no audio was supplied;
  `audio.media` is the media path string; `audio.frames` is the decoded frame count.
- `derived_axes` keys are the audio component names (e.g. `left_rms`, `right_rms`, `mid_rms`,
  `side_rms`) [INFERENCE from "Stereo channels are derived axes ... correlated against rumble
  and motion axes", `CONTRACT.md:343-345, 370-372`]. Each entry has `vs_rumble` and one
  `vs_<motion axis>` per motion component (`vs_accel_magnitude_g`,
  `vs_accel_variance_g2`, `vs_gyro_magnitude_dps`, `vs_pitch_deg`, `vs_roll_deg`).
- `CorrelationMath.md` §8 defines a richer draft schema (`run_id`, `schedule`, `analysis`,
  `sources`, `windows`, `summaries`, `correlations` with per-lag `lag_scan`, 100/25 windows,
  normalized 0..1 motors). The normative contract report above is the wire schema for
  `measure correlate` and `GET/POST /correlation`; treat `CorrelationMath.md` as the math/design
  derivation [SOURCE: `CONTRACT.md:346-378`; difference INFERENCE].

---

## 3. DualSense protocol touchpoints

All offsets and flags below are normative from `CONTRACT.md` §1 and cross-checked in
`DualSenseProtocol.md` (§1 input framing, §2 common block, §3 feature 0x05, §4 output/valid
flags). Multi-byte fields are little-endian [SOURCE: `CONTRACT.md:69, 83-86, 94, 137-141`].

### 3.1 Input reports

| Framing | Wire length | Payload | Notes |
|---|---:|---|---|
| USB `0x01` | 64 B | 63 B common block (P0..62) | No CRC; no IMU/touch in BT simple. |
| BT full `0x31` | 78 B | 77 B: `[0]` bt_header, `[1..63]` common, `[64..72]` 9 B extra, `[73..76]` CRC32le(seed `0xA1`, id `0x31` + payload[0..72]) | Reject bad CRC. |
| BT simple `0x01` | 10 B | 9 B: LX,LY,RX,RY,buttons0,buttons1,buttons2,L2,R2 | **No IMU/touch/timestamp** — skip for motion measurement. |

[SOURCE: `CONTRACT.md:66-70, 100-101`; `DualSenseProtocol.md` §1, §2.8]

Common block offsets used by measurement (P = payload offset in the 63 B common block; USB
absolute offset = `P + 1`, BT full absolute offset = `P + 2`)
[SOURCE: `CONTRACT.md:72-98`, `DualSenseProtocol.md` §2]:

- **P4, P5**: `left_trigger` (L2), `right_trigger` (R2), u8.
- **P15..20**: `gyro_x, gyro_y, gyro_z` as 3 × s16le; raw; calibrated unit 1/1024 °/s.
- **P21..26**: `accel_x, accel_y, accel_z` as 3 × s16le; raw; calibrated unit 1/8192 g.
- **P27..30**: `sensor_timestamp` u32le in **1/3 µs ticks** (3 MHz), 32-bit wrap; used for window
  rate and timing.
- **P32..39**: `touch0` (P32..35) and `touch1` (P36..39), 4 B each; `active = (byte0 & 0x80)===0`,
  `id = byte0 & 0x7f`, `x = byte1 | ((byte2 & 0x0f) << 8)`, `y = (byte2 >> 4) | (byte3 << 4)`.
- **P32..39** touch bytes are not part of the correlation math but are parsed alongside the same
  reports when the bridge decodes the stream [SOURCE: `CONTRACT.md:106-107, 121`].

### 3.2 Feature report `0x05` calibration

41 wire bytes including ID `0x05`; accept 41 or 40 bytes (with or without leading ID). s16le fields
(with-ID offsets): 1 gyroPitchBias, 3 gyroYawBias, 5 gyroRollBias, 7 gyroPitchPlus,
9 gyroPitchMinus, 11 gyroYawPlus, 13 gyroYawMinus, 15 gyroRollPlus, 17 gyroRollMinus,
19 gyroSpeedPlus, 21 gyroSpeedMinus, 23 accXPlus, 25 accXMinus, 27 accYPlus, 29 accYMinus,
31 accZPlus, 33 accZMinus [SOURCE: `CONTRACT.md:135-148`; `DualSenseProtocol.md` §3]. BT feature
reports carry CRC32 seed `0xA3` in the tail; USB feature has no CRC
[SOURCE: `DualSenseProtocol.md` §5].

Read via hidraw using `ioctl(fd, HIDIOCGFEATURE(41), buf)` where
`HIDIOCGFEATURE_41 = 0xc0294807`, buffer 41 B with `buf[0] = 0x05`, requiring return 41
[SOURCE: `CONTRACT.md:327-328`, `ProbeHostDualSense.md` §5 citing `rosebutton-agent/src/pad/device.ts:23, 324-340`]. Reading feature
`0x05` on Bluetooth also switches the controller from BT simple `0x01` (10 B) to full `0x31`
(78 B) reports, so it must be read **before** BT full-report capture [SOURCE:
`DualSenseProtocol.md` §3, `ProbeHostDualSense.md` §6.5].

### 3.3 Output report and rumble valid flags

Common output block (47 B) [SOURCE: `CONTRACT.md:184-192`, `DualSenseProtocol.md` §4.2]:

- `0` `valid_flag0`, `1` `valid_flag1`, `2` `motor_right` (weak), `3` `motor_left` (strong),
  `4` `headphone_volume` (0..127), `5` `speaker_volume` (0..255), `6` `mic_volume` (0..64),
  `7` `audio_control` (bits5:4: `0` = HP L+R, `3` = speaker R only), `36`
  `haptic_power_level` (0..7), `37` `audio_control2` (bits2:0 preamp), `38` `valid_flag2`
  [SOURCE: `CONTRACT.md:184-192, 187`, `DualSenseProtocol.md` §4.1-§4.2,
  `AudioStereoDerivation.md` §4.1].
- Motor semantics: `left` = `motor_left` strong/heavy, `right` = `motor_right` weak/light
  [SOURCE: `CONTRACT.md:241`].
- **Audio path vs stereo derivation (hypothetical live DualSense audio-output capture
  only)**: this affects only a future experiment that captures the DualSense's own headphone or
  speaker output; it does **not** apply to `measure correlate --audio <media>`, which decodes the
  media file via `aft extract` and never sends audio through the controller. For live DualSense
  output capture, `audio_control` bits5:4 = `0` selects headphones (HP L+R, preserves stereo
  L/R) while `3` selects the controller speaker path, which outputs **R only** so stereo
  collapses to the right channel (`left_rms` and `side_rms` lose the left component; do not use
  the speaker path to validate stereo left/right separation) [SOURCE: `AudioStereoDerivation.md`
  §4.1-§4.3 citing kernel `hid-playstation-upstream.c:1366-1377`; `CONTRACT.md:187`].
- **Classic rumble vs audio haptics**: setting the rumble valid bits (`valid_flag0` bit1 plus
  v1 bit0 / v2 `valid_flag2` bit2) disables audio haptics (voice-coil) while active and switches
  to classic motor rumble; clearing those bits (`stop-all`, or not setting them) restores audio
  haptics [SOURCE: `AudioStereoDerivation.md` §4.3 citing `07-dualsense-reports.md:501-506`].
  This interaction matters only for a hypothetical live DualSense audio-haptics/output capture,
  not for `measure correlate --audio <media>` (the decoded media axis is unaffected by rumble
  valid bits). Therefore measure **motion** responses with classic rumble (the schedule in this
  document); if capturing live DualSense audio output, use the headphones path (`audio path
  headphones`, `audio_control` bits5:4 = 0) and rumble bits clear when possible, and do not
  expect simultaneous classic-rumble motion and audio-haptics voice-coil response on the same
  output state [SOURCE: `AudioStereoDerivation.md` §4.3; procedure consequence INFERENCE].

Valid flags for rumble [SOURCE: `CONTRACT.md:195-199, 257-264`]:

- `valid_flag0` bit1 = haptics select/rumble (both v1 and v2).
- v1: `valid_flag0` bit0 (compatible vibration v1) + bit1.
- v2: `valid_flag0` bit1 + `valid_flag2` bit2 (compatible vibration v2). Default command mode in
  the strict grammar is v2.

Output frames [SOURCE: `CONTRACT.md:201-204`, `DualSenseProtocol.md` §4.1]:

- **USB**: 48 B = `[0x02] + common[0..46]` (`frame_usb`), no CRC.
- **BT**: 78 B = `[0x31, ((seq & 0x0f) << 4) | 0, 0x10] + common[0..46] + 24 zero bytes +
  CRC32le(seed 0xA2, bytes[0..73])` (`frame_bt`); `seq` increments 0..15 per built BT frame.

Strict command that carries the schedule: `rumble <left 0..255> <right 0..255>
<duration_ms 1..65535> [v1|v2]` (default v2), `rumble stop`, `stop-all` [SOURCE:
`CONTRACT.md:224-239, 263-264`]. Successful commands return
`{ok, command, interpretation, wire_hex, wire_bt_hex, valid_flags}` [SOURCE:
`CONTRACT.md:242-255`].

---

## 4. AFT audio paths

AFT (`/home/vgpnk/.local/bin/aft`, version `0.1.0`) is a Linux/PipeWire bash tool used on the
host (it cannot run inside the Android APK) [MEASURED: `ProbeAftAudio.md` §0/§1]. There are two
distinct paths and they must not be conflated:

- **4A — CLI path used by `measure correlate --audio <media>`**: `aft extract <media> <out>`
  extracts the first audio track, then the host decodes the result to stereo PCM (strict WAV
  parser or ffmpeg fallback, §5). There is no `aft start`/`aft_mic`, no ~0.25 s playback offset
  and no 0.5585× attenuation; the audio timeline starts at media t=0. The result reflects the
  media stereo-derived axis correlated against the rumble schedule/motion, not an acoustic
  response of the controller.
- **4B — optional live `aft_mic` capture probe**: a manual, host-local experiment that plays a
  media file through AFT's virtual sink and records `aft_mic` with ffmpeg. `CONTRACT.md` exposes
  no raw-capture input flag for `measure correlate`, so a 4B capture file is **not** consumed by
  `measure correlate --audio` (see §4B).

### 4A. CLI path: `aft extract` + stereo decode (used by `measure correlate --audio <media>`)

#### 4A.1 `aft status --json` (health check)

```sh
aft status --json
```

JSON fields: `state`, `media`, `player_pid`, `source`, `default_source`, `version`
[MEASURED: `ProbeAftAudio.md` §5.1/§5.4, `{"state":"inactive","media":null,"player_pid":null,
"source":"aft_mic","default_source":"alsa_input.usb-Generic_USB_Audio-00.HiFi_7_1__Line__source",
"version":"0.1.0"}`]. Generic AFT exit codes [SOURCE: `ProbeAftAudio.md` §1 (`aft:13`), §6.8;
`CONTRACT.md:337-338`]: `0` ok/active, `1` failure (incl. already active / refusing overwrite),
`2` usage, `3` inactive (`status`/`stop` normal non-zero; `status` itself returns only `0` active
or `3` inactive), `4` player start failure, `5` missing dependency, `6` media missing, `75` busy
(lock contention only for `start`/`stop`/`toggle`, not `extract`). The host bridge maps these to
typed errors [SOURCE: `CONTRACT.md:337-338`].

#### 4A.2 `aft extract <media> <out>`

- Never overwrites an existing output (`rc=1`, stderr `aft: refusing to overwrite: ...`)
  [MEASURED: `ProbeAftAudio.md` §4]. Use a unique output path under
  `${RBAPK_TMP:-/fast/scratch/rosebuttonapk/tmp}/...` [SOURCE: `CONTRACT.md:336-338`].
- Takes no AFT lock (the lock is only for `start`/`stop`/`toggle`), so `extract` does not return
  `75`; its exit codes are `0/1/2/5/6` [SOURCE: `AudioStereoDerivation.md` §3.1 (`aft:431-451`);
  `CONTRACT.md:336-338`].
- Prefers `ffmpeg -c:a copy` of the first audio track. On codec/container mismatch or copy
  failure it deletes the target and re-encodes with `libopus` at `128k`, **changing the extension
  to `.opus`** (e.g. `out.m4a` produces `out.opus`), warning on stderr, `rc=0`
  [MEASURED: `ProbeAftAudio.md` §4: `aft extract stereo_test.wav out_bad.m4a` → stdout
  `out_bad.opus`, stderr `aft: stream copy failed for codec 'pcm_s16le'; re-encoding to Opus`,
  rc=0].
- **`stdout` reports the actual output path** (possibly with a changed `.opus` extension). Treat
  the stdout line as authoritative and pass that exact path to the stereo decoder; never assume
  the requested `out` path exists [SOURCE: `AudioStereoDerivation.md` §0.4/§3.1 (`aft:418-424`
  prints the final path), MEASURED: `ProbeAftAudio.md` §4].
- Missing media or no audio track → `rc=6` [MEASURED: `ProbeAftAudio.md` §4;
  `AudioStereoDerivation.md` §3.2].
- If input sits in cwd and the default out name would collide, extract refuses (`rc=1`); always
  pass an explicit output path in a different directory [MEASURED: `ProbeAftAudio.md` §4].
- `aft extract` is not a decoder: it extracts/remuxes the track, and the host then decodes the
  output to stereo 48 kHz PCM via §5 [SOURCE: `AudioStereoDerivation.md` §0.4/§2.3].

### 4B. Optional live `aft_mic` capture probe (manual experiment, NOT consumed by `measure correlate`)

This probe is a separate host-local experiment; neither `CONTRACT.md:312` (the `measure correlate`
CLI) nor the report schema has a raw-capture input field. A `capture.f32le.raw` produced here
must be analysed independently and cannot be passed to `measure correlate --audio <media>`.
Any live capture analysis must handle the measured offset/attenuation below explicitly.

#### 4B.1 Headless playback and capture

Start playback:

```sh
AFT_NOTIFY=0 aft start <media> --no-move
```

`--no-move` switches the default source to `aft_mic` without moving existing capture streams
[MEASURED: `ProbeAftAudio.md` §5.2; `aft:312-318`]. `aft start` creates `aft_sink` (null-sink) and
`aft_mic` (remap-source of `aft_sink.monitor`) and launches `ffmpeg -re -i <media> -vn -map '0:a:0'
-ac 2 -ar 48000 -f pulse ...` [MEASURED: `ProbeAftAudio.md` §1/§5.2]. A second `aft start` while
active returns `rc=1` (`aft: already active`); lock contention returns `75` [MEASURED:
`ProbeAftAudio.md` §5.2, §6.8].

Capture from `aft_mic`:

```sh
ffmpeg -nostdin -hide_banner -loglevel error -y \
  -f pulse -i aft_mic -t <sec> \
  -f f32le -ac 2 -ar 48000 out.f32le.raw
```

- Bounded capture is complete: 2.5 s request produced 2.516 s / 966144 bytes f32le 2ch 48k
  [MEASURED: `ProbeAftAudio.md` §5.3].
- Do **not** use bounded `timeout <sec> parec ...`: it exits 124 after writing only 131072 bytes
  (~0.683 s) even with `stdbuf -o0` [MEASURED: `ProbeAftAudio.md` §0.3/§5.3]. Use ffmpeg pulse
  input or `pw-record`.

#### 4B.2 Measured caveats that change analysis (4B only)

- **Node name**: `aft_mic` is stable; the source `Description`/`device.description` on this host
  is `"AFT"`, **not** `"AFT Microphone"` [MEASURED: `ProbeAftAudio.md` §0.2/§5.6]. Select the
  source by node name `aft_mic`.
- **Offset**: capture starts ~0.25–0.3 s (measured ~0.25 s) after media playback start (measured
  capture aligned to media t≈0.25 s; `aft` settles `AFT_SETTLE=0.3` plus ffmpeg/PipeWire startup
  latency) [MEASURED: `ProbeAftAudio.md` §0/§5.3]. Do **not** align captured sample 0 to media
  t=0; use explicit marker segments and/or account for the offset outside the ±100 ms lag scan.
  This offset does **not** apply to the 4A CLI path.
- **Attenuation**: `aft_mic` effective source volume is 82% / -5.06 dB
  (`channelVolumes = [0.558493, 0.558493]`), so captured amplitude is ~0.5585× the source
  (source RMS 0.3536 → capture RMS 0.1975) [MEASURED: `ProbeAftAudio.md` §0.1/§5.3/§5.6]. Use
  **normalized Pearson correlation** (scale-invariant), not absolute amplitude thresholds; if
  absolute levels matter, compensate by 0.5585 or set source volume at runtime (the latter was not
  tested for stop/restore behavior) [MEASURED: `ProbeAftAudio.md` §5.3/§6.6]. This attenuation
  does **not** apply to the 4A CLI path.
- **Resampling/channel forcing**: AFT playback always runs `-map '0:a:0' -ac 2 -ar 48000` (first
  audio track, 2 ch, 48 kHz); multichannel sources are downmixed [MEASURED:
  `ProbeAftAudio.md` §6 (`aft:296`)].
- **Real-time, not sample-accurate**: `-re` playback plus supervisor polling (1 s) and PipeWire
  buffering make AFT unsuitable for sample-accurate synchronization or very short transient phase
  measurement [MEASURED/SOURCE: `ProbeAftAudio.md` §6, `aft:296, 340-347`].
- **No DualSense audio node on host**: `pactl list | grep -i dualsense` is empty; sinks/sources/
  monitors/cards contain no DualSense while disconnected [MEASURED: `ProbeAftAudio.md` §2/§6].
- **Stop/restore**: `aft stop` restores the previous default source, removes the `aft_sink` /
  `aft_mic` modules, cleans `/run/user/1000/aft`, leaves no `ffmpeg`/supervisor processes
  [MEASURED: `ProbeAftAudio.md` §5.4]; a single media file ending naturally auto-restores via the
  supervisor [MEASURED: `ProbeAftAudio.md` §5.5].
- **AFT vs DualSense audio path**: AFT is a host virtual microphone for the media file; it does
  not capture the DualSense microphone/headphones and there is no DualSense sink/source on this
  host while the controller is disconnected [MEASURED: `ProbeAftAudio.md` §2/§6]. For a
  hypothetical live DualSense audio-output capture (requires a host/Android capture device, not
  available here), route through the headphones path (`audio path headphones`, `audio_control`
  bits5:4 = 0) to preserve L/R stereo; the speaker path (`audio path speaker`, bits5:4 = 3)
  carries R only and collapses stereo [SOURCE: `AudioStereoDerivation.md` §4.3]. None of this
  affects `measure correlate --audio <media>` (§4A).

---

## 5. Stereo PCM parsing and audio metrics

### 5.1 WAV/RIFF strict parser vs. ffmpeg fallback

For `.wav` inputs, parse RIFF/WAVE strictly [SOURCE: `CONTRACT.md:339-341`]:

- `RIFF` header + `WAVE`, iterate chunks to `fmt ` and `data`; accept PCM16 / PCM24 / PCM32 / F32
  (`audioFormat` 1 or 3, 1 or 2 channels), interleaved sample layout; validate `blockAlign`
  (`channels * bytesPerSample`) and `data` chunk size (must divide evenly into whole frames, data
  within file bounds); reject malformed WAV with a typed `E_AUDIO_WAV_*` error and do **not**
  fall back to ffmpeg — only non-WAV or unsupported WAV formats use the ffmpeg fallback [SOURCE:
  `CONTRACT.md:339-341`; validation details INFERENCE].
- **Must accept `WAVE_FORMAT_EXTENSIBLE`** (`fmt ` tag `0xFFFE`, size >= 40, `cbSize >= 22`,
  SubFormat GUID PCM `00000001-0000-0010-8000-00aa00389b71` or IEEE float `00000003-...`,
  stereo `channelMask = 0x3` FL|FR, mono `0x4` or 0): ffmpeg n9.0.2 writes PCM24/PCM32 WAVs as
  `WAVE_FORMAT_EXTENSIBLE`, so a parser that only accepts tag 1/3 will reject valid ffmpeg WAVs
  [MEASURED: `AudioStereoDerivation.md` §0.2/§1.1]. Also validate `RIFF` size + 8 == file size,
  `blockAlign == channels * bytesPerSample`, `byteRate == sampleRate * blockAlign`,
  `dataSize % blockAlign == 0` and `dataSize > 0`, and reject non-finite F32 samples
  (ffmpeg tolerates truncated/bad headers and NaN samples with rc=0, so the strict parser must
  not delegate validation to ffmpeg) [MEASURED: `AudioStereoDerivation.md` §1.2-§1.4].
- Convert to linear full-scale float32 stereo. For mono (`source_channels == 1`) upmixed to 2ch,
  the recommended convention is to multiply each channel by `0.70710678` (1/√2, -3 dB) to match
  ffmpeg `-ac 2`; if unity gain is chosen instead, use an explicit
  `pan=stereo|c0=c0|c1=c0` in the ffmpeg fallback so both paths stay consistent. The exact mono
  handling is fixed by the implementation (and should be recorded in `notes`) [INFERENCE].

For non-WAV or unsupported WAV formats only (never malformed WAV), ffmpeg fallback [SOURCE:
`CONTRACT.md:341`]:

```sh
ffmpeg -v error -i <file> -f f32le -ac 2 -ar 48000 -
```

Decode report fields [SOURCE: `CONTRACT.md:342`]:
`{via:"aft", extracted, source_channels, sample_rate, channels, frames}`. In the correlation
report's `audio` block the fields are `via` (`"aft"|"none"`), `media`, `sample_rate`, `frames`,
`components`, `stereo_balance` [SOURCE: `CONTRACT.md:362-368`].

### 5.2 Windowed stereo metrics

Per window, over stereo PCM frames `(L_i, R_i)` [SOURCE: `CONTRACT.md:343-345`;
`CorrelationMath.md` §5.2 for formulas]:

```
mid_i  = (L_i + R_i) / 2
side_i = (L_i - R_i) / 2
left_rms  = sqrt(mean(L_i^2))
right_rms = sqrt(mean(R_i^2))
mid_rms   = sqrt(mean(mid_i^2))
side_rms  = sqrt(mean(side_i^2))
```

Units are linear full-scale RMS (nominal `0..1` for normalized PCM; F32 samples and ffmpeg
multichannel downmix may exceed 1.0 and are not clamped — record `peak`/`clipped` rather than
normalizing) [SOURCE: `CONTRACT.md:343-345`; F32/downmix behavior INFERENCE from
`AudioStereoDerivation.md` §1.3/§2.2]. Optional window DC
removal (subtract per-channel window mean before RMS) is described in `CorrelationMath.md` §5.2;
the normative `CONTRACT.md` does not require it, so the emitted implementation behavior is
authoritative [SOURCE: `CONTRACT.md:343-345`; DC-removal detail INFERENCE]. `mid_rms`/`side_rms`
are computed per-sample before RMS, not from RMS values.

**`stereo_balance`**: `CONTRACT.md` only fixes the field name and example numeric value
(`"stereo_balance": 0.0`, `CONTRACT.md:368`), **not** an exact formula. The design reference
`AudioStereoDerivation.md` §5.1 proposes a whole-track balance
`(RMS(R) - RMS(L)) / (RMS(R) + RMS(L))` over all frames, with denominator `0` → `0`, range
`[-1, 1]`, positive = right-heavy, negative = left-heavy (`CorrelationMath.md` does not define
this field). Other implementations may use a per-window or per-sample `(R-L)/(R+L)` average; do
not assume which convention without reading the emitted implementation value — grade any formula
here [INFERENCE]. The emitted host implementation in `tools/dualsense-bridge/src/correlate.mjs`
uses the whole-track formula `(RMS(R) - RMS(L)) / (RMS(R) + RMS(L))` over all decoded frames with
denominator `0` → `0` (the design-reference convention) [MEASURED: `stereoBalance` in
`src/correlate.mjs` and its test]. Interpret `stereo_balance` relative to the measured
`left_rms`/`right_rms`; `left_rms` vs `right_rms` correlations in `audio.components` and
`derived_axes.vs_rumble` already encode left/right tracking without relying on
`stereo_balance`'s exact convention [INFERENCE].

---

## 6. Live hardware procedure (implemented; measured 2026-12-16 and 2026-12-19, not re-verified now — no DualSense attached currently)

> **Measured live results (2026-12-16 USB hidraw12; 2026-12-19 relay):** [MEASURED] 2026-12-16
> USB `hidraw12`: 501 reports, rumble↔motion correlation r=0.8675 @ 100 ms
> (`accel_variance_g2`), gyro r=0.422 @ 90 ms. [MEASURED] 2026-12-19 read-only relay
> `/fast/scratch/rbx-r3/evidence/live-dualsense.json`: PASS, 250 reports captured at
> 250.43 Hz, `/spatial` matches reference. `lsusb` currently shows no Sony device, so live paths
> are recorded history and are not re-verified in this round.

### 6.1 Discovery and permissions

Enumerate only Sony DualSense/Edge HID nodes [SOURCE: `CONTRACT.md:325-330`,
`ProbeHostDualSense.md` §2/§6]:

```sh
lsusb -d 054c:
for f in /sys/class/hidraw/*/device/uevent; do
  grep -qE '^HID_ID=000[35]:0000054C:00000(CE6|DF2)' "$f" && { echo "== $f"; cat "$f"; }
done
ls -l /dev/input/by-id/*DualSense* /dev/hidraw* 2>/dev/null
getfacl /dev/hidrawN 2>/dev/null
```

- Match `HID_ID=0003:0000054C:00000CE6` or `00000DF2` (USB bus `0003`), or
  `0005:0000054C:00000CE6|0DF2` (Bluetooth bus `0005`). Never open/write non-Sony HID nodes
  [SOURCE: `CONTRACT.md:325-330`, `DualSenseProtocol.md` §0].
- Permissions: udev rule `/usr/lib/udev/rules.d/60-steam-input.rules:41,44,47,50` sets
  `MODE="0660", TAG+="uaccess"` for DualSense/Edge (USB and BT); logind uaccess is expected to
  add `user:vgpnk:rw-` ACL on attach — verify with `getfacl` [SOURCE: `ProbeHostDualSense.md` §3;
  expected ACL on attach INFERENCE]. Host tool reads/writes hidraw via plain Node `fs`; feature `0x05`
  is read via Python3 ioctl helper `HIDIOCGFEATURE(41)` (`0xc0294807`)
  [SOURCE: `CONTRACT.md:327-328`].

### 6.2 Procedure when a controller is attached

1. Confirm transport (USB `0003` vs BT `0005`) and node path.
2. **On BT**, read feature `0x05` (41 B) **before** capturing full input reports so the
   controller switches from BT simple `0x01` (10 B, no IMU) to full `0x31` (78 B) [SOURCE:
   `DualSenseProtocol.md` §3, `ProbeHostDualSense.md` §6.5].
3. Live capture (`measure correlate --device auto|PATH`) opens the Sony hidraw node once with
   `O_RDWR|O_NONBLOCK` after the Sony identity guard, polls input reports every **4 ms** into
   timestamped samples, and drops 10 B BT simple reports from motion analysis (counted in notes).
   Feature `0x05` calibration is read first via the Python3 ioctl helper; if the read fails, the
   tool falls back to `--calibration` if supplied, otherwise `fixtures/calibration.hex` (noted).
4. The live loop sends the rumble output schedule as v2 frames while polling:
   - at each ON window start: `rumble <left> <right> <on_ms> v2` (valid_flag0 bit1 `0x02`,
     valid_flag2 bit2 `0x04`, motors left/right);
   - at each OFF window start: zero-motors stop frame (`rumble stop`, same v2 valid flags);
   - at schedule end: one final zero-motors stop frame.
   Both USB 48 B (`[0x02] + 47 B common`) and BT 78 B (`[0x31, seq<<4, 0x10, ...]` with
   CRC32 seed `0xA2`) frames are built; the live write sends the USB 48 B frame over hidraw
   [SOURCE: `CONTRACT.md:201-204, 329-330`; frame bytes/CRC asserted byte-for-byte in
   `test/live.test.mjs`]. BT 78 B output is the protocol frame; confirm actual BT write
   semantics/report-id handling on the attached hidraw before relying on it [INFERENCE;
   `DualSenseProtocol.md` §4.1/§6 notes BT output header conflict `[seq_tag,0x10]` vs `[0x02]`
   and that peer tools had not verified BT writes on hardware].
5. Run the live measurement with the exact command:
   ```sh
   node tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs measure correlate \
     --device auto --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 \
     --pre-ms 1000 --post-ms 1000 --audio /path/to/media.wav --json > corr-live.json
   ```
   Capture duration is `pre_ms + cycles*(on_ms+off_ms) + post_ms` = 3200 ms for the example.
   `--audio <media>` uses the 4A CLI path (`aft extract` + decode, §4A) — no `aft start`/`aft_mic`
   is needed, and the optional 4B live `aft_mic` probe is separate and not consumed by
   `measure correlate`; the decoded media axis is not a controller acoustic response.
6. **Safety**: only write Sony `054c:0ce6/0df2` nodes; never write during fixture replay; use the
   explicit command grammar/wire frames and record `wire_hex`/`valid_flags`.

### 6.3 Current hardware limitation (historical 2026-12-16/2026-12-19; no controller attached now)

Live hardware steps **cannot be executed now** and must be re-run when the controller is attached:

- `/sys/class/hidraw/*/device/uevent` has 12 nodes and none is `054C:0CE6` or `054C:0DF2`;
  `lsusb` has no `054c:` vendor device [MEASURED: `ProbeHostDualSense.md` §2].
- Bluetooth device `BC:C7:46:34:C5:66` ("DualSense Wireless Controller") is `Paired: yes`,
  `Bonded: yes`, `Trusted: yes`, but `Connected: no`; a single bounded
  `timeout 10 bluetoothctl connect BC:C7:46:34:C5:66` failed with
  `Failed to connect: org.bluez.Error.Failed br-connection-create-socket`, and bluetoothd logged
  `profiles/input/device.c:control_connect_cb() connect to BC:C7:46:34:C5:66: Host is down (112)`
  [MEASURED: `ProbeHostDualSense.md` §1].
- `hid_playstation` module is installed but unbound; udev rules are in place
  [MEASURED: `ProbeHostDualSense.md` §2-3].
- FFI/hid loadability was verified in a temporary scratch npm probe (deleted afterwards):
  `node-hid@3.4.0` and `koffi@3.5.0` load on Node 24.23.0, and Bun 1.4.4 `bun:ffi` works for
  `ioctl` [MEASURED: `ProbeHostDualSense.md` §5/§7]. These modules are **not** currently
  installed; the host tool remains zero-npm-dep (Node 24 ESM) and reads feature `0x05` via a
  Python3 ioctl helper [SOURCE: `CONTRACT.md:304, 327-328`].
- The host audio graph has no DualSense sink/source/monitor/card [MEASURED:
  `ProbeAftAudio.md` §2/§6].
- The live capture loop (`src/live.mjs`) and CLI wiring (`measure correlate --device auto|PATH
  --pre-ms --post-ms`) are implemented and fully unit-tested with injected read/write/wait/clock
  callbacks (exact v2 USB/BT frames + CRC, timing, sample counts, synthetic correlation r,
  non-Sony refusal, missing-path and auto-no-device notes) [MEASURED: `node --test
  tools/dualsense-bridge/test/*.test.mjs`, `test/live.test.mjs`]. Physical motor-to-sensor
  coupling was measured on 2026-12-16 (`hidraw12`, 501 reports, r=0.8675 @ 100 ms) and the
  read-only spatial relay passed on 2026-12-19 (`live-dualsense.json`, 250 reports at
  250.43 Hz, `/spatial` matches reference); no controller is attached now, so these are
  historical results and a fresh live hardware run is unverified until a controller is
  attached again. Round-4 emulator verification covers the hardware-free path with
  `spatialReplay` (fixture replay, 50..1000 Hz sanity band) and `directionDualsenseReplay`;
  `liveDualsense` SKIP is acceptable without hardware.
- Limitations on the live path: host-poll timestamps (4 ms cadence) align samples to the schedule
  rather than the sensor hardware clock (poll timestamps are clamped to the capture timeline);
  hidraw output writes send the USB 48 B frame for both transports (BT output frame
  built/CRC-checked but BT hidraw write semantics unverified); classic rumble disables audio
  haptics while v2 rumble bits are set; the 4A `--audio` media axis is independent of the
  controller motors. If the capture loop aborts after an ON frame, it attempts a best-effort
  zero-motor stop frame before closing the device; a hard process kill or Ctrl-C during the
  synchronous wait cannot run cleanup, so treat unexpected termination by stopping rumble
  explicitly (`measure` writes stop frames at every OFF window/end, and `stop-all`/`rumble stop`
  are available via `command`).

§6.1-§6.2 hardware procedure was measured on 2026-12-16 (USB `hidraw12`) and the read-only relay
on 2026-12-19; no DualSense is attached now, so re-run §6.2 when hardware is attached. The
round-4 0.3.1 gates cover hardware-free replay (`spatialReplay` + `directionDualsenseReplay`) and
record `liveDualsense` as an expected SKIP without hardware.

---

## 7. Fixture / simulate fallback

| Path | How it is selected | Input | What it proves | What it does not prove |
|---|---|---|---|---|
| Fixture replay | `serve --fixture FILE` (`CONTRACT.md:311`); `measure correlate --reports <hexfile>` (`CONTRACT.md:312`) | Hex lines, one wire report per line (64 B USB / 78 B BT full / 10 B BT simple). Repo input fixtures `fixtures/*.hex` (e.g. `rest.hex`) hold 50 USB reports (~200 ms at 250 Hz) — enough for parser/short-window smoke checks only, not a full 1200 ms schedule; `calibration.hex` is not an input-report stream (see bullets) [SOURCE: `CONTRACT.md:328-330`, `fixtures/README.md`] | Report parser (framing/CRC/decoding), calibration math, IMU/physics stats, correlation/statistics pipeline deterministically. Fixtures are copied from `rosebutton-agent/src/pad/fixtures/` (40 files, 50 reports each except `calibration.hex`) [SOURCE: `fixtures/README.md`] | Physical motor-to-sensor/audio coupling, real latency, real attenuation, hardware write path. |
| Simulate | `measure correlate --simulate` (`CONTRACT.md:312`) | Deterministic synthetic report stream (no device/file) | Deterministic end-to-end report shape/math and demo/regression behavior. | Any hardware behavior; synthetic motion/audio is generated by the model. |
| APK demo | `RosebuttonNative.measureDemo()` (`CONTRACT.md:401`) | No input | Deterministic simulated correlation report JSON in the Android WebView/bridge surface. | Hardware coupling; Android side does not read a controller in this path. |

- `--simulate` reports `"source": "simulate"`; `--reports` reports `"source": "fixture"`; live
  reports `"source": "live"` [SOURCE: `CONTRACT.md:351`; mapping INFERENCE from enum + flag
  semantics].
- Never write output frames to hardware while replaying fixtures [SOURCE: `CONTRACT.md:330`
  safety rule "Never write to non-Sony devices"; "avoid writing during fixture replay" INFERENCE].
- `fixtures/calibration.hex` holds the 41-byte feature `0x05` calibration hex, **not** an
  input-report stream: use it with `parse-input <hex|@file> --calibration <hex|@file>`,
  `POST /calibration`, or `RosebuttonNative.calibration(hex)` — never as `--reports` [SOURCE:
  `fixtures/README.md`, `CONTRACT.md:308, 322, 395`; `ProbeHostDualSense.md` §4]. `rest.hex`
  holds 50 × 64-byte USB input reports (first byte `0x01`, ~200 ms at 250 Hz): `--reports
  fixtures/rest.hex` with a multi-cycle ON/OFF schedule is only a short parser/smoke check; for a
  full schedule use `--simulate` or a longer synthetic hex file [SOURCE: `fixtures/README.md`].
- The synthetic model in `CorrelationMath.md` §7 (known delay, deterministic hash32 noise,
  left/right separation, null-response) is a validated reference for expected fixture numbers
  (`delay=200 ms` → best lag `+200`, etc.). Note two different parameter sets: the §7 fixture
  analysis uses `window_ms=100, hop_ms=100, lag=±500 ms step 100` (§7.1) for an aligned grid,
  while the §4.1/§6.2/§8 design defaults are `window_ms=100, hop_ms=25, lag=±500 ms step 25`;
  both differ from CONTRACT's 20 ms hop / 50 ms motion window / ±100 ms @ 5 ms lag scan
  [SOURCE: `CorrelationMath.md` §7.1/§4.1/§6.2/§8; difference INFERENCE].

---

## 8. andypip emulator transport (vanilla ROM)

Topology from `CONTRACT.md` §4 (`CONTRACT.md:490-501`) and `AndypipBridge.md`:

- andypip vanilla ROM has **no USB passthrough** and **no Bluetooth stack**; the live DualSense
  path on the emulator is: host `tools/dualsense-bridge` reads host DualSense hidraw (or
  `--fixture` replay), and the APK consumes frames/commands over loopback HTTP
  [SOURCE: `CONTRACT.md:492-495`; `AndypipVanilla.md` §3.4-5].
- Host bridge server: `serve [--port 5189] [--host 127.0.0.1] ...`, loopback only
  [SOURCE: `CONTRACT.md:311, 315`].
- APK native HTTP server: `127.0.0.1:5190`, started in `BridgeRuntime.init` on
  Application start, no token required on loopback; 10 GET + 5 POST routes (listed below)
  [SOURCE: `BridgeHttpServer.kt`, `CONTRACT.md` §2 Android APK].
- APK JS interface: `syncHost(url?)` GETs `<url>/state` (blank/`null` uses configured
  `hostRelay.url`) and stores the result as `host_state`; a stored `hostRelay.token` is sent as
  `Authorization: Bearer` only when the request base is same-origin with the configured relay
  [SOURCE: `BridgeRuntime.syncHostJson`, `CONTRACT.md` §2 Android APK].

Three supported transport paths:

1. **Host pushes into APK** via adb forward (using the private adb server): 
   `adb forward tcp:5190 tcp:5190`, then `POST http://127.0.0.1:5190/frame`, `/command`,
   `/calibration`, `/correlation` [SOURCE: `CONTRACT.md:495-497`, `AndypipBridge.md` §5.1].
2. **APK pulls host state** via emulator alias `10.0.2.2` = host `127.0.0.1`:
   `RosebuttonNative.syncHost("http://10.0.2.2:5189")` (or blank URL to use configured
   `hostRelay.url`) → host `GET /state`; the stored `hostRelay.token` is sent as
   `Authorization: Bearer` only to the configured relay origin
   [SOURCE: `BridgeRuntime.syncHostJson`, `AndypipBridge.md` §5.2]; requires cleartext HTTP
   allowance (targetSdk 36 `INTERNET`, `usesCleartextTraffic` or equivalent)
   [SOURCE: `AndypipBridge.md` §5.2].
3. **Optional `adb reverse`**: guest→host tunnel (e.g.
   `adb reverse tcp:5181 tcp:5189` or `localabstract:`), recommended in AndypipBridge/PLAN for
   security (tcp reverse ports are visible to all guest apps; `localabstract:` + bearer token
   recommended); not listed in CONTRACT §4 [SOURCE: `AndypipBridge.md` §5.1].

Private adb server discipline (`AndypipBridge.md` §0/§2/§4):

- Use `andypip-rom` with env overrides `ANDYPIP_STATE`, `ANDYPIP_INSTANCE`, `ANDYPIP_PORT`
  (even), `ANDYPIP_ADB_PORT`, or raw packaged adb `rom/out/adb/adb` with
  `HOME=$ANDYPIP_STATE/adb TMPDIR=$ANDYPIP_STATE/adb ANDROID_ADB_SERVER_PORT=$ANDYPIP_ADB_PORT ADB_EMU=0`
  [SOURCE: `AndypipBridge.md` §2/§4].
- **Never** use the shared host adb server on port `5037` [SOURCE: `AndypipBridge.md` §0/§4].
  Verify ports are free before launch; each isolated state needs its own adb port [SOURCE:
  `AndypipBridge.md` §2].
- Guest → host mapping: `10.0.2.2` = host `127.0.0.1` [SOURCE: `AndypipBridge.md` §5.2].

State shape (host `GET /state` and APK `state()`): schema `rosebutton.bridge.v1` with fields
`updated_ms`, `input`, `physics`, `force`, `touchpad`, `components`, `profile`, `correlation`,
`host_state`; APK `state()` additionally includes `spatial` (default 200 ms snapshot or null)
[SOURCE: `CONTRACT.md` §2 "Bridge state", `BridgeRuntime.stateMap`]. Host state includes
`input`/`physics`/`force`/`touchpad`/`correlation`/`host_state`.

APK native HTTP endpoints (`BridgeHttpServer.kt`; 10 GET + 5 POST = 15 routes):
GET `/health`, `/state`, `/components`, `/profile`, `/correlation`, `/spatial`
(optional `?window_ms=N`, alias `?windowMs=N`; invalid → 400 `E_ARGUMENT`), `/settings`,
`/services`, `/openDesign/catalog`, `/self-improve`; POST `/command`, `/frame`,
`/calibration`, `/correlation`, `/press` (resolves and executes the action). POST to the five
GET-only round-2 paths → 405 `E_METHOD`; unknown paths and POST to the round-1 GET-only paths
→ 404 `E_NOT_FOUND`; `OPTIONS` → 204.
Host bridge endpoints [SOURCE: `CONTRACT.md` §2 Host bridge tool]:
`GET /health`, `GET /state`, `GET /components`, `POST /command`, `POST /frame`,
`POST /calibration`, `GET /correlation`, `POST /correlation`, optional `GET /stream` SSE.
Bearer token via `Authorization: Bearer <token>` or `?token=` when `--token-file` is set.

---

## 9. Evidence interpretation

How to read a `rosebutton.correlation.v1` report:

- **`source`**: `live` (real hidraw input reports, plus the 4A decoded media audio if `--audio`
  was supplied), `fixture` (replayed stored reports), or `simulate` (synthetic). Only `live` with
  a real attached controller can demonstrate physical motor-to-sensor coupling; fixture and
  simulate validate parser/math (§7), and the 4A media-audio axis is not a controller acoustic
  response.
- **`r`**: Pearson correlation between the windowed drive envelope and the component envelope at
  the selected lag. `r` near `+1` = component rises/falls in phase with rumble drive; near `-1`
  = anti-phase (e.g. `pitch_deg` can move negatively when `accel_z` increases, as in
  `CorrelationMath.md` §7.3: pitch r = -1.0); near `0` = no linear relationship (or a constant
  channel / insufficient windows, depending on implementation notes) [SOURCE: `CONTRACT.md:376`;
  interpretation INFERENCE].
- **`lag_ms`**: selected lag among `-100..+100 ms` in 5 ms steps maximizing `|r|`; resolution is
  5 ms and range ±100 ms [SOURCE: `CONTRACT.md:376-377`]. Under the `CorrelationMath.md` pairing
  convention, positive lag = component lags the drive [INFERENCE]. A peak at the scan edge
  (`±100 ms`) means the true lag may be outside the window. For `measure correlate --audio
  <media>` (4A CLI path), audio is decoded from media t=0 with no startup offset; only a
  separate live `aft_mic` capture probe (§4B) has the ~0.25–0.3 s (measured ~0.25 s) startup
  offset, which is larger than the scan range and requires marker/segment alignment.
- **`pulse_mean` vs `baseline_mean`**: raw metric means in ON (pulse) vs OFF/baseline windows
  [SOURCE: `CONTRACT.md:378`]. Large separation supports a real response; near-equal means with
  high `r` may indicate a weak/noisy modulation or window leakage; also check that `r` is not
  driven by a trend unrelated to the schedule.
- **`stereo_balance`**: scalar summarizing L/R symmetry per implementation; exact formula is not
  fixed by the contract (§5.2; CONTRACT only fixes the field name/value `CONTRACT.md:368`). The
  design reference `AudioStereoDerivation.md` §5.1 proposes
  `(RMS(R) - RMS(L)) / (RMS(R) + RMS(L))` over the whole track, denominator `0` → `0`; treat that
  as a design reference only, not a contract guarantee [INFERENCE].
- **`derived_axes` cross-correlations**: `vs_rumble` for each audio axis (e.g. left/right RMS)
  shows whether the audio axis tracks the rumble drive envelope; per-motor attribution requires
  separate left/right drive channels, which the current single `vs_rumble` object does not
  expose (unless the implementation adds extra keys). `vs_<motion axis>` shows audio-vs-IMU
  coupling [INFERENCE]. Expected signatures:
  - A rumble ON pulse should primarily raise `accel_variance_g2` during ON windows vs OFF
    windows with positive `r`, `pulse_mean > baseline_mean`, and a lag consistent with motor
    spin-up/sensor sampling + windowing. `accel_magnitude_g` and `gyro_magnitude_dps` are the
    magnitudes of mean vectors (`|mean(accel_g)|`, `|mean(gyro_dps)|`); a zero-mean vibration
    does not necessarily raise them (a mean-vector bias shift may), so do not claim they must
    rise with vibration. Note the CONTRACT report schema has `accel_variance_g2` and no
    `gyro_variance_dps2` [SOURCE: `CONTRACT.md:355-359`; `CorrelationMath.md` §5.1/§9].
  - Audio RMS (`left_rms` / `right_rms`) rising with rumble pulses holds only when the audio is
    physically modulated by motor drive; in `measure correlate --audio <media>` (4A CLI path) the
    decoded media stereo is independent of the DualSense motors, so media RMS does not respond
    physically to rumble. With a stereo test signal modulated by motor drive (e.g. synthetic
    model fixtures), `left_rms` tracks `left` and `right_rms` tracks `right`, and
    `side_rms`/`stereo_balance` separate single-motor vs symmetric drive (left/right separation
    fixtures in `CorrelationMath.md` §7.3: `(0.8,0)` vs `(0,0.8)` vs `(0.6,0.6)`) [SOURCE:
    `CorrelationMath.md` §7.3; physical-signature expectation INFERENCE].
- **Caveats**:
  - **Live `aft_mic` capture offset & attenuation (4B only)**: a manual `aft_mic` capture probe
    (§4B) measured a ~0.25–0.3 s (measured ~0.25 s) startup offset and 0.5585× (-5.06 dB)
    amplitude scaling [MEASURED: `ProbeAftAudio.md` §0/§5.3/§5.6]; Pearson is normalized so
    scaling does not bias `r`, but `pulse_mean`/`baseline_mean` raw levels are attenuated and
    absolute thresholds must compensate; timing offsets larger than ±100 ms are not captured by
    the lag scan and require alignment to markers/media segments. Neither offset nor attenuation
    applies to `measure correlate --audio <media>` (4A CLI path), which decodes the extracted
    media from t=0 without the `aft_mic` remap gain.
  - **Audio channel handling**: `measure correlate --audio <media>` decodes the extracted track
    via strict WAV (1–2 ch; mono upmix per §5.1) or ffmpeg fallback `-ac 2 -ar 48000`, which can
    downmix multichannel sources without normalization [MEASURED: `ProbeAftAudio.md` §6,
    `AudioStereoDerivation.md` §2.2]. A 4B live `aft_mic` capture adds AFT playback's forced
    `-map '0:a:0' -ac 2 -ar 48000` downmix [MEASURED: `ProbeAftAudio.md` §6].
  - **Speaker path collapses stereo (hypothetical live DualSense audio-output capture only)**:
    on the DualSense output path, `audio path speaker` (`audio_control` bits5:4 = 3) sends R
    only, so `left_rms`/`side_rms` are not physically meaningful and `stereo_balance` saturates;
    use `audio path headphones` (path 0, HP L+R) when capturing live DualSense audio output
    [SOURCE: `AudioStereoDerivation.md` §4.3]. `measure correlate --audio <media>` decodes the
    media file via `aft extract` and is unaffected by `audio_control` or the rumble bits.
  - **Classic rumble disables audio haptics (hypothetical live DualSense audio-output capture
    only)**: while classic rumble valid bits are set, voice-coil audio haptics are disabled;
    measure motion under classic rumble, and if capturing live DualSense audio output use the
    headphones path with rumble bits clear when possible [SOURCE: `AudioStereoDerivation.md`
    §4.3]. This does not affect `measure correlate --audio <media>`.
  - **Filter/window effects**: window length (50 ms motion, 20 ms hop) and any DC removal /
    envelope overlap blur short pulses; the lag peak resolution is 5 ms; `accel_magnitude_g` is
    the magnitude of the mean vector (insensitive to zero-mean vibration), so vibration energy is
    represented by `accel_variance_g2` [SOURCE: `CONTRACT.md:150-180`;
    `CorrelationMath.md` §9 for magnitude semantics].
  - **Pitch/roll wraparound**: linear Pearson on angles that cross ±180°/folded back-hemisphere
    branches can produce artifacts; near-flat resting pose avoids this [INFERENCE;
    `CorrelationMath.md` §9].
  - **Fixture/simulate vs live**: synthetic reports show perfect/known correlations that do not
    imply real hardware coupling; no Motor-to-IMU/audio coupling measurements were possible on this
    host because no DualSense is attached [MEASURED: `ProbeHostDualSense.md` §1-2].
  - **Current hardware absence**: live path cannot be executed now; re-run §6 after attaching the
    controller.

---

## 10. Exact commands (copy-pasteable)

All scratch paths use `${RBAPK_TMP:-/fast/scratch/rosebuttonapk/tmp}` (this lane uses
`/fast/scratch/rosebuttonapk/tmp/profiles-docs` for its own temporary artifacts). Run from the
repo root/checkout that contains `tools/dualsense-bridge`.

```sh
# 0) Setup
RBAPK_TMP="${RBAPK_TMP:-/fast/scratch/rosebuttonapk/tmp}"
WORK="$RBAPK_TMP/profiles-docs"
mkdir -p "$WORK"
BRIDGE="tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs"

# 1) Fixture / simulate correlation (no hardware; proves parser/math only)
# NOTE: fixtures/rest.hex has 50 USB reports (~200 ms at 250 Hz) and cannot cover the
# 1200 ms schedule below (2 cycles x (300 ms ON + 300 ms OFF)). This command is a short
# parser/smoke check only; use --simulate or a longer synthetic hex file for full schedules.
node "$BRIDGE" measure correlate \
  --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 \
  --reports fixtures/rest.hex --json > "$WORK/corr-fixture.json"

node "$BRIDGE" measure correlate \
  --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 \
  --simulate --json > "$WORK/corr-simulate.json"

# 2) AFT status / extract helper (4A CLI path helper)
AFT_NOTIFY=0 aft status --json; echo "aft status rc=$?"
# Generic AFT exit codes (status itself returns 0 active / 3 inactive):
#   0 ok/active, 1 failure, 2 usage, 3 inactive, 4 player start failed,
#   5 missing dependency, 6 media missing, 75 busy (lock contention only for
#   start/stop/toggle; aft extract takes no lock and never returns 75)
# Extract with unique output path (aft refuses to overwrite, rc=1; may fall back
# to .opus when stream copy fails, rc=0 with warning on stderr)
AFT_NOTIFY=0 aft extract /path/to/media.m4a "$WORK/extracted-$(date +%s).m4a"
# If extract printed a different path ending in .opus, use that path in manual decoding.

# 3) Audio file leg through AFT + correlation report (4A CLI path)
# measure correlate --audio invokes aft extract + strict WAV/ffmpeg decode internally;
# the audio timeline starts at media t=0 (no aft start/aft_mic, no offset/attenuation).
node "$BRIDGE" measure correlate \
  --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 \
  --audio /path/to/media.wav --json > "$WORK/corr-audio.json"

# 3b) OPTIONAL live aft_mic capture probe (4B manual experiment; NOT consumed by
# measure correlate and cannot be passed to --audio; analyse capture.f32le.raw separately)
AFT_NOTIFY=0 aft start /path/to/media.wav --no-move
AFT_NOTIFY=0 aft status --json; echo "aft status rc=$?"

ffmpeg -nostdin -hide_banner -loglevel error -y \
  -f pulse -i aft_mic -t 8 \
  -f f32le -ac 2 -ar 48000 "$WORK/capture.f32le.raw"

# Cleanup AFT after the 4B probe (restores default source, removes modules, no leftovers)
AFT_NOTIFY=0 aft stop
AFT_NOTIFY=0 aft status --json; echo "aft status rc=$?"

# 4) Host bridge HTTP server on loopback
node "$BRIDGE" serve --port 5189 --host 127.0.0.1

# 5) Live hardware discovery and measurement (historical 2026-12-16/2026-12-19; re-run when attached)
lsusb -d 054c:
for f in /sys/class/hidraw/*/device/uevent; do
  grep -qE '^HID_ID=000[35]:0000054C:00000(CE6|DF2)' "$f" && { echo "== $f"; cat "$f"; }
done
getfacl /dev/hidrawN 2>/dev/null   # expect user:vgpnk:rw- via udev uaccess
# Feature 0x05 is read automatically by measure correlate via Python3 ioctl helper
# (HIDIOCGFEATURE(41) = 0xc0294807); if that fails it falls back to --calibration/default fixture.
# Run the live measurement (writes v2 rumble frames to the Sony hidraw node and polls input
# reports at 4 ms over pre_ms + cycles*(on_ms+off_ms) + post_ms = 3200 ms):
node "$BRIDGE" measure correlate \
  --device auto --left 200 --right 120 --cycles 2 --on-ms 300 --off-ms 300 \
  --pre-ms 1000 --post-ms 1000 \
  --audio /path/to/media.wav --json > "$WORK/corr-live.json"
# With no controller attached, --device auto (default) exits 0 with source=live,
# motion.samples=0 and notes saying live capture was not performed; an explicit missing
# --device PATH returns typed E_DEVICE_NOT_FOUND (non-Sony -> E_DEVICE_NOT_SONY), exit 1.

# 6) andypip emulator transport (private adb server only; never shared 5037)
ROM=/home/vgpnk/Projects/andypip
LANE="$RBAPK_TMP/profiles-docs-emu"
AA=(
  env ANDYPIP_STATE="$LANE/state" ANDYPIP_INSTANCE=measure \
      ANDYPIP_PORT=5740 ANDYPIP_ADB_PORT=15740 \
      "$ROM/rom/bin/andypip-rom"
)
"${AA[@]}" run
"${AA[@]}" install /path/to/app-debug.apk
# (a) host pushes frames into APK server on 127.0.0.1:5190
"${AA[@]}" adb forward tcp:5190 tcp:5190
curl -sS -X POST http://127.0.0.1:5190/frame -H 'Content-Type: text/plain' \
  --data "$(head -n1 fixtures/rest.hex)"
curl -sS http://127.0.0.1:5190/state
# (b) APK pulls host state from http://10.0.2.2:5189 (RosebuttonNative.syncHost)
curl -sS http://127.0.0.1:5189/state > /dev/null   # host bridge must be serving
# (c) optional guest->host reverse tunnel
"${AA[@]}" adb reverse tcp:5181 tcp:5189
# Cleanup emulator
"${AA[@]}" stop
```

Exit-code notes:

- `measure correlate`: exits non-zero on invalid arguments/parameters; treat the emitted report
  `schema` as `rosebutton.correlation.v1` [SOURCE: `CONTRACT.md:312, 346-378`].
- AFT exit codes are generic [SOURCE: `ProbeAftAudio.md` §1 (`aft:13`), §6.8]. `aft status
  --json`: `0` active, `3` inactive (normal after stop) [MEASURED: `ProbeAftAudio.md`
  §5.1/§5.4]. `aft extract`: `0` ok, `1` overwrite/refusal, `2` usage, `5` missing dep,
  `6` media not found — no `75` (extract takes no lock; `75` busy applies only to
  `start`/`stop`/`toggle` lock contention) [MEASURED: `ProbeAftAudio.md` §1/§4;
  `AudioStereoDerivation.md` §3.1].
- `ffmpeg` capture in the 4B `aft_mic` probe returns `0` on bounded completion [MEASURED:
  `ProbeAftAudio.md` §5.3].
- `andypip-rom` numeric env vars must be positive integers / even `ANDYPIP_PORT`; errors exit 64
  [SOURCE: `AndypipBridge.md` §2].

Cleanup checklist:

- `AFT_NOTIFY=0 aft stop`; confirm `aft status --json` returns `inactive` (rc=3), default source
  restored, no `aft_sink`/`aft_mic` modules or leftover `ffmpeg`/supervisor processes [MEASURED:
  `ProbeAftAudio.md` §5.4/§7].
- Stop the host bridge server (Ctrl-C / kill the job) and remove `adb forward`/`adb reverse`
  mappings (`adb forward --remove-all`, `adb reverse --remove-all` via the private adb server).
- Stop any emulator instance with `andypip-rom stop` (which calls `adb kill-server` for the
  private server when no instance remains) [SOURCE: `AndypipBridge.md` §3].
- Never leave shared adb 5037 touched; never write to non-Sony HID devices.

---

## Sources cited

- `CONTRACT.md` sections (historical line anchors from the `profiles-docs` worktree are stale;
  cite by section name): §1 Product/state, §2 HTTP/JS, §4 profile grammar.
- `/home/vgpnk/Projects/rosebutton-agent/src/pad/measure.ts:4-6, 61-96, 110-135`.
- `/fast/scratch/rosebuttonapk/recon/CorrelationMath.md` (§3-§9 design/math reference; note
  window/lag/schema differences from normative `CONTRACT.md`).
- `/fast/scratch/rosebuttonapk/recon/ProbeAftAudio.md` (AFT measured facts, exit codes, extract
  behavior, capture offset/attenuation, `aft_mic` description anomaly, `parec` truncation).
- Old `/fast/scratch/rosebuttonapk/recon/DualSenseProtocol.md` (removed scratch path; surviving
  recon/evidence lives under `/fast/scratch/rbx-r3/evidence/`): input/output/feature 0x05
  framing, CRC seeds, valid flags, BT header conflict, calibration math.
- `/fast/scratch/rosebuttonapk/recon/ProbeHostDualSense.md` (no attached DualSense, BT connect
  failure, udev rules, Node FFI/`node-hid`/`koffi` availability, fixtures).
- `/fast/scratch/rosebuttonapk/recon/AndypipBridge.md` and `AndypipVanilla.md` (vanilla ROM gaps,
  private adb server env, `10.0.2.2` mapping, adb forward/reverse).
- `/fast/scratch/rosebuttonapk/recon/AudioStereoDerivation.md` (audio_control path 0 vs 3 stereo
  behavior, classic rumble vs audio haptics, WAVE_FORMAT_EXTENSIBLE strict WAV parsing,
  `aft extract` stdout actual path, stereo derived-axis formulas).
- `fixtures/README.md` (fixture inventory and wire format).
