# rosebuttonapk contract — v1

Owner: the coordinating parent. Slices implement against this file; they do not edit it.
Source of truth for byte layouts: `/home/vgpnk/Projects/rosebutton/docs/recon/07-dualsense-reports.md`
and `/home/vgpnk/Projects/rosebutton/src/capture/hid/dualsense.ts`.

> **Status (round 3/4/5/6 + Round 4 / 0.3.1, verified against merged `main` 2026-12-20):** this
> file is the round-1 v1 baseline. Round-2 additions and later deltas live in
> [`docs/CONTRACT-ROUND2.md`](docs/CONTRACT-ROUND2.md) (§0–§10). The Android APK section below is
> updated to the current merged tree: **4 tabs** (direction is a same-origin sub-page linked from
> Studio), **43 `@JavascriptInterface` annotations / 41 unique JS names** (round 4 adds
> `openDesignStageReference`; supersedes older 28/30/42 counts below), **24 loopback
> method+path pairs / 23 distinct paths** = 15
> legacy (10 GET + 5 POST) + 4 read-only `/direction/*` / `/media/*` GET routes + 2 IR
> (`GET /ir/status`, `POST /ir/transmit`) + **3 protocol GET routes** (`/clock`, `/events`,
> `/tmux/dictionary`); supersedes the "21 legacy" wording below and in
> `docs/CONTRACT-ROUND2.md`. Where documents differ, the round-2 contract and later deltas take
> precedence.

> **After 0.3.1 (unreleased):** `profileText()` and `resetProfile()` bring the JS interface to
> **45 annotations / 43 unique names**; loopback routes are unchanged. See "Controller output and
> saved profile" at the end of §2.

## Product

`rosebuttonapk` is the Android baseline for:

1. **rosebutton** (universal input inspector, built web app) and **rosebuttonxxt** (fonts & colors
   core + panel), both packaged offline into one APK (`dev.rosebutton.apk`).
2. **rosebutton dualsense integration bridge** — a host-side Node tool and an in-APK native
   bridge that parse DualSense reports, interpret physics and force-driven outputs, and supply
   the components absent from the andypip vanilla ROM/emulator front:
   - **motion**: accelerometer + gyroscope axes, derived motion axes, pitch/roll/tilt/still;
   - **force**: rumble (classic motors), adaptive trigger effects, haptic power, lightbar,
     player LEDs, audio path/volume;
   - **audio / stereo**: DualSense audio/stereo treated as derived motion axes, parsed with
     AFT (`aft extract`) and correlated against rumble/motion;
   - **touchpad**: DualSense touchpad surface (2 contact slots 1920x1080, click) + pointer motion;
   - **commands**: strict bridge command grammar and an omegag-referenced shortcut profile that
     maps DualSense buttons/long-press/touchpad/triggers/profile switching to Android inputs and
     bridge commands.
3. **Correlation measurement**: send a rumble schedule, observe the response on native DualSense
   measurement components (motion axes and stereo audio channels), compute windowed envelopes,
   pulse-vs-baseline means, Pearson r and lag scan.

`andypip` vanilla ROM facts driving this (`andypip/rom/config/hardware.ini`,
`features-off.list`): `hw.accelerometer=no`, `hw.gyroscope=no`, `hw.audioInput=no`,
`hw.audioOutput=no`, sensors/microphone features declared unavailable. The APK bridge supplies
these without modifying the ROM.

## Repository layout and ownership

```
CONTRACT.md                 parent
settings.gradle.kts         parent
build.gradle.kts            parent
gradle.properties           parent
gradle/libs.versions.toml   parent
gradle/wrapper/*, gradlew*  parent
fixtures/**                 parent (DualSense hex fixtures)
app/build.gradle.kts        android slice
app/src/main/AndroidManifest.xml, app/src/main/res/**, app/src/main/java/**
                            android slice
app/src/test/**             android slice
app/src/main/assets/**      web-assets slice (synced copies; do not hand-edit)
web/**                      web-assets slice (Android WebView pages + bridge dashboard)
tools/sync-assets.mjs       web-assets slice
tools/dualsense-bridge/**   bridge-tool slice (host CLI, HTTP server, AFT, correlation, tests)
profiles/**                 profiles slice (android.toml + checker + tests)
docs/OMEGAG-PROFILE.md,
docs/MEASUREMENT.md         profiles slice
docs/CONTRACT-ROUND2.md,
docs/AXES-ROUND2.md,
docs/RELEASE.md             parent (round-2 contract, axes and round-3/4 deltas; release slice)
README.md                   parent (final)
```

## 1. DualSense wire format (normative summary)

Vendor `0x054c`; PIDs: DualSense `0x0ce6`, Edge `0x0df2`.
CRC-32 IEEE reflected (poly `0xEDB88320`, init `0xFFFFFFFF`, final xor) over `[seed, ...bytes]`;
seeds: input `0xA1`, output `0xA2`, feature `0xA3`.

### Input reports (report id is wire byte 0)

| Framing | Wire | Payload after id |
|---|---|---|
| USB `0x01` | 64 B | 63 B common block (offsets P0..62) |
| BT full `0x31` | 78 B | 77 B: `[0]`=bt_header, `[1..63]`=63 B common, `[64..72]`=9 B extra, `[73..76]`=CRC32le(seed 0xA1, id 0x31 + payload[0..72]) |
| BT simple `0x01` | 10 B | 9 B: LX,LY,RX,RY,buttons0,buttons1,buttons2,L2,R2 (no IMU/touch) |

Common block offsets (P = payload offset in the 63 B common block; USB payload offset = P):

| P | Field | Type |
|---:|---|---|
| 0..3 | left_stick_x, left_stick_y, right_stick_x, right_stick_y | u8 (128 centre) |
| 4,5 | left_trigger (L2), right_trigger (R2) | u8 |
| 6 | seq_number | u8 |
| 7 | buttons0: hat bits3:0 (8=released), bit4 square, bit5 cross, bit6 circle, bit7 triangle | u8 |
| 8 | buttons1: b0 L1, b1 R1, b2 L2 digital, b3 R2 digital, b4 create/share, b5 options, b6 L3, b7 R3 | u8 |
| 9 | buttons2: b0 PS, b1 touchpad click, b2 mute, b4 Fn1, b5 Fn2, b6 left paddle, b7 right paddle (Edge) | u8 |
| 10 | buttons3 | u8 |
| 11..14 | packet_sequence | u32le |
| 15..20 | gyro_x, gyro_y, gyro_z | s16le |
| 21..26 | accel_x, accel_y, accel_z | s16le |
| 27..30 | sensor_timestamp (1/3 µs ticks) | u32le |
| 31 | sensor_temp | u8 |
| 32..35 | touch0: byte0 bit7 inactive + bits6:0 id; byte1 x_lo; byte2 x_hi(bits3:0) + y_lo(bits7:4); byte3 y_hi | 4 B |
| 36..39 | touch1 (same layout) | 4 B |
| 40 | touch_packet_counter | u8 |
| 41,42 | r2_trigger_status, l2_trigger_status | u8 |
| 43..46 | trigger_reserved | 4 B |
| 47 | trigger_effect_type_pair | u8 |
| 48..51 | timer2 | u32le |
| 52 | status0: low nibble capacity 0..10, high nibble state (0 discharging,1 charging,2 full,0xa/b not-charging) | u8 |
| 53 | status1: b0 headphone, b1 mic, b2 mic_muted, b3 charging | u8 |
| 54 | status2 | u8 |
| 55..62 | reserved4 | 8 B |

BT simple `0x01` payload: 0 LX,1 LY,2 RX,3 RY,4 buttons0,5 buttons1,6 buttons2,
7 left_trigger, 8 right_trigger.

Normalisation exactly as rosebutton:
`stick(v) = v >= 128 ? (v-128)/127 : (v-128)/128`; `trigger(v) = v/255`.
Hat: 0=N,1=NE,2=E,3=SE,4=S,5=SW,6=W,7=NW, 8..15 released; diagonals set both booleans.
Touch: `active = (byte0 & 0x80) === 0`, `id = byte0 & 0x7f`,
`x = byte1 | ((byte2 & 0x0f) << 8)`, `y = (byte2 >> 4) | (byte3 << 4)`.
Battery (kernel/SDL): discharging/charging `min(capacity*10+5,100)`, full=100, 0xa/b=0 not-charging.

Decoded input view (`input`):
```json
{
  "decoder": "dualsense-usb-0x01|dualsense-bt-0x31|dualsense-bt-simple-0x01",
  "model": "dualsense|dualsense-edge",
  "transport": "usb|bt",
  "seq": 0, "timestamp_ticks": 0, "timestamp_us": 0.0,
  "sticks": {"lx":0.0,"ly":0.0,"rx":0.0,"ry":0.0,"ly_up":0.0,"ry_up":0.0},
  "triggers": {"l2":0.0,"r2":0.0},
  "dpad": {"up":false,"down":false,"left":false,"right":false},
  "buttons": ["cross"],
  "touch": [{"slot":0,"active":true,"id":0,"x":960,"y":540,"nx":0.5,"ny":0.5}],
  "touchpad_click": false,
  "status": {"battery_percent":100,"battery_status":"full","headphone":false,"mic":false,"muted":false},
  "raw": {"gyro":[0,0,0],"accel":[0,0,0],"sensor_timestamp":0},
  "fields": {}
}
```
`buttons` canonical names: `cross,circle,square,triangle,l1,r1,l2,r2,create,options,l3,r3,ps,touchpad,mute,fn1,fn2,paddle-left,paddle-right,dpad-up,dpad-down,dpad-left,dpad-right`.
`controls` map uses rosebutton canonical ids (`face.bottom`, `face.right`, `face.left`, `face.top`,
`shoulder.l1`, `shoulder.r1`, `trigger.l2`, `trigger.r2`, `meta.create`, `meta.options`,
`stick.l3`, `stick.r3`, `dpad.up/down/left/right`, `meta.ps`, `touchpad.click`, `mute`,
`axis.lx/ly/rx/ry`, `trigger.l2.value`, `trigger.r2.value`, `touch.0.*`, `touch.1.*`,
`imu.gyro.*`, `imu.accel.*`) with numeric 0/1 or axis values. Include `"controls": {...}` in `input`.

### Feature report 0x05 calibration

41 wire bytes including id 0x05; accept with or without leading id (length 41 or 40).
s16le fields in order at offsets (with id): 1 gyroPitchBias, 3 gyroYawBias, 5 gyroRollBias,
7 gyroPitchPlus, 9 gyroPitchMinus, 11 gyroYawPlus, 13 gyroYawMinus, 15 gyroRollPlus,
17 gyroRollMinus, 19 gyroSpeedPlus, 21 gyroSpeedMinus, 23 accXPlus, 25 accXMinus,
27 accYPlus, 29 accYMinus, 31 accZPlus, 33 accZMinus.

Calibration math exactly as rosebutton `calibrateImu`:
- gyro kernel: `denom = |plus-bias| + |minus-bias|`, `raw * (speedPlus+speedMinus) / denom`
  if denom != 0 else `raw * (2048/32767)`; bias is NOT subtracted (kernel semantics).
- gyro SDL: `((raw - bias) * (speedPlus+speedMinus)) / (plus - minus)` if denom != 0 else null.
- accel: `range = plus - minus`; `bias = plus - trunc(range/2)`; `((raw - bias) * 2) / range`
  if range != 0 else `raw * (4/32767)`.

### Physics component

Exact formulas from `rosebutton-agent/src/pad/measure.ts`:
- `rate_hz = (count-1) * 3_000_000 / ((lastTicks - firstTicks) >>> 0)` (when count>1 and span>0).
- `accelVarianceG2 = max(0, mean(|a|²) - |mean(a)|²)` (population variance summed over axes).
- `still = gyroMagnitudeDps < 1.0 && accelVarianceG2 < 0.001`.
- `pitchRollDeg(accelMeanG)`: front hemisphere `y >= 0`: `pitch = atan2(-z,y)*180/π`,
  `roll = atan2(x,y)*180/π`; back hemisphere `y < 0`: folded projections
  `atan2(-z,-y)` / `atan2(x,-y)`, dominant axis (ties within 1e-6° go to roll) reports total
  tilt `folded>=0 ? 180-folded : -180-folded`, the other folded in [-90,90]; at the south pole
  (horizontal <= 1e-9*max(1,|y|)) return `pitch=-180, roll=180`.
- `tiltWords(pitch,roll,upY)`: `upY <= -0.7` -> `"upside down"`; both abs <= 15 -> `"flat face up"`;
  absRoll+1e-6 >= absPitch: absRoll+1e-6 >= 60 -> `"on its side <round(|roll|)> deg"` else
  `"tilted right|left <round(|roll|)> deg"`; else `"nose up|down <round(|pitch|)> deg"`.
- `physics` view:
```json
{
  "window_ms": 200, "count": 50, "rate_hz": 250.0, "still": true,
  "accel_g": [0,0,0], "accel_magnitude_g": 0.0, "accel_variance_g2": 0.0,
  "gyro_dps": [0,0,0], "gyro_magnitude_dps": 0.0,
  "pitch_deg": 0.0, "roll_deg": 0.0, "tilt": "flat face up",
  "derived_axes": {
    "vertical_g": 0.0, "lateral_g": 0.0, "fore_aft_g": 0.0,
    "pitch_rate_dps": 0.0, "yaw_rate_dps": 0.0, "roll_rate_dps": 0.0,
    "motion_energy_g2": 0.0, "angular_energy_dps2": 0.0
  }
}
```
`derived_axes`: vertical=accel y, lateral=accel x, fore_aft=accel z; pitch_rate=gyro x,
yaw_rate=gyro y, roll_rate=gyro z; motion_energy=accelVarianceG2;
angular_energy=|gyro|².

### Output reports and force component

Common block 47 B:
0 `valid_flag0`, 1 `valid_flag1`, 2 `motor_right` (weak), 3 `motor_left` (strong),
4 `headphone_volume` (0..127), 5 `speaker_volume` (0..255), 6 `mic_volume` (0..64),
7 `audio_control` (bits5:4: 0=HP L+R, 3=speaker R), 8 `mute_button_led` (0 off/1 solid/2 pulse),
9 `power_save_control` (b4 mic mute), 10..20 `r2_trigger_effect` (11 B),
21..31 `l2_trigger_effect` (11 B), 32..35 reserved, 36 `haptic_power_level` (0..7),
37 `audio_control2` (b2:0 preamp gain), 38 `valid_flag2`, 39..40 reserved,
41 `lightbar_setup` (bit1 out/fade = 0x02), 42 `led_brightness` (0 high,1 mid,2 low),
43 `player_leds` (b4:0 mask, b5 instant), 44..46 `lightbar_red, green, blue`.

Valid flags:
- flag0: b0 compatible vibration v1, b1 haptics select/rumble, b2 R2 trigger valid,
  b3 L2 trigger valid, b5 speaker volume enable, b6 mic volume enable, b7 audio control enable.
- flag1: b0 mic mute LED, b1 power save, b2 lightbar control, b3 release LEDs, b4 player
  indicator control, b6 haptic power level, b7 audio control2 enable.
- flag2: b1 lightbar setup control, b2 compatible vibration v2.

Frames:
- USB: 48 B = `[0x02] + common[0..46]` (`frame_usb`).
- BT: 78 B = `[0x31, ((seq&0x0f)<<4)|0, 0x10] + common[0..46] + 24 zero bytes + CRC32le(seed 0xA2, bytes[0..73])` (`frame_bt`).
  (`seq` increments 0..15 per built BT frame.)

Trigger effect block (11 B, index 0..10):
- `off`: mode 0x05, rest zero.
- `feedback <mask 0..1023> <strength 0..7>`: mode 0x21; bytes1..2 = mask LE (10 bits);
  bytes3..6 = 10 zones × 3-bit force packed LSB-first at bit `3*i`; zone in mask gets strength else 0.
- `vibration <mask 0..1023> <amplitude 0..7> <frequency 0..255>`: mode 0x26; same mask/3-bit
  packing for amplitude; byte9 = frequency.
- `weapon <start 0..9> <end 0..9> <strength 1..8>`: mode 0x25; byte1 = start; byte2 = end;
  byte3 = strength-1.
- `simple-feedback <position 0..9> <strength 0..7>`: mode 0x01; byte1 = position; byte2 = strength.
- `simple-weapon <start 0..9> <end 0..9> <strength 0..7>`: mode 0x02; byte1 = start; byte2 = end; byte3 = strength.
- Interpretation decoder must accept any 11-byte block (incl. unknown modes -> `{mode:"unknown", raw_hex}`)
  and output frames of 48..63 B USB / 78 B BT.

Command grammar (strict; ASCII lowercase keywords; decimal integers; tokens separated by
whitespace; entire line must match; invalid -> `{ok:false, code, message}` where code is
`E_EMPTY|E_SYNTAX|E_UNKNOWN|E_RANGE|E_ARGUMENT`):

```
rumble <left 0..255> <right 0..255> <duration_ms 1..65535> [v1|v2]   (default v2)
rumble stop
trigger <l2|r2> off
trigger <l2|r2> feedback <mask 0..1023> <strength 0..7>
trigger <l2|r2> weapon <start 0..9> <end 0..9> <strength 1..8>
trigger <l2|r2> vibration <mask 0..1023> <amplitude 0..7> <frequency 0..255>
trigger <l2|r2> simple-feedback <position 0..9> <strength 0..7>
trigger <l2|r2> simple-weapon <start 0..9> <end 0..9> <strength 0..7>
lightbar <r 0..255> <g 0..255> <b 0..255>
player-leds <mask 0..31> [instant]
haptic-power <level 0..7>
audio path <headphones|speaker>
audio speaker-volume <0..255>
audio headphone-volume <0..127>
audio preamp <gain 0..7>
mic toggle|mute|unmute
stop-all
```
`left` = motor_left (strong/heavy), `right` = motor_right (weak/light).
Each successful command returns:
```json
{
  "ok": true,
  "command": {"name": "rumble", "args": {...normalized...}, "duration_ms": 250},
  "interpretation": {
    "kind": "rumble|trigger|lightbar|player-leds|haptic-power|audio|mic|stop-all",
    "summary": "human readable force-driven interpretation",
    "detail": {"...": "..."}
  },
  "wire_hex": "<USB 48 B hex, lowercase>",
  "wire_bt_hex": "<BT 78 B hex, lowercase>",
  "valid_flags": {"flag0": 0, "flag1": 0, "flag2": 0}
}
```
Valid-flag rules: each command unions only the bits for the fields it writes into the bridge's
accumulated valid flags (rumble: flag0 b1 + (v1?b0:0), flag2 b2 for v2; trigger: flag0 b2 for r2,
b3 for l2; lightbar: flag1 b2 + flag2 b1 + common[41]=0x02; player-leds: flag1 b4 and b5 if
instant; haptic-power: flag1 b6; audio path: flag0 b7 + audio_control bits5:4
(0x00 headphones, 0x30 speaker); speaker-volume: flag0 b5; headphone-volume: flag0 b7;
preamp: flag1 b7 + audio_control2). Other bytes keep the bridge's last output state (zero
initially). `stop-all` sets motors 0, both trigger blocks 0x05, clears flag0 bits 0/1/2/3 and
flag2 bit2, preserving lightbar/audio/other fields.
`mic toggle` flips the bridge's mic-muted state (default unmuted); `mic mute` sets muted,
`mic unmute` clears it. Muted writes common[9] (`power_save_control`) bit4 `0x10` with
common[6] (`mic_volume`) 0; unmuted clears bit4 with common[6] = 64 (`0x40`). Both set flag1
bit1 (`0x02`) and flag0 bit6 (`0x40`). Interpretation kind `"mic"` with detail
`{muted, mic_volume}`; the force view exposes `mic: {muted, mic_volume, power_save_control}`.
`force` view:
```json
{
  "valid_flags": {"flag0": 0, "flag1": 0, "flag2": 0},
  "motors": {"left": 0, "right": 0},
  "triggers": {"l2": {"mode": "off|feedback|weapon|vibration|simple-feedback|simple-weapon|unknown", "...": "..."},
               "r2": {"...": "..."}},
  "lightbar": {"red": 255, "green": 140, "blue": 0},
  "player_leds": {"mask": 4, "instant": false},
  "haptic_power_level": 1,
  "audio": {"path": "headphones|speaker", "speaker_volume": 100, "headphone_volume": 0, "preamp_gain": 0},
  "frame_usb": "<hex>", "frame_bt": "<hex>",
  "last_command": { "ok": true, "...": "..." },
  "history": [{"command": "...", "wire_hex": "...", "timestamp_ms": 0}]
}
```

## 2. Bridge state and HTTP/JS APIs

State JSON (host `GET /state` and APK `state()`):
```json
{
  "schema": "rosebutton.bridge.v1",
  "updated_ms": 0,
  "input": null,
  "physics": null,
  "force": null,
  "touchpad": {"contacts": [], "click": false},
  "components": [{"id": "motion", "provides": ["accelerometer","gyroscope","derived_axes"], "...": "..."}],
  "profile": {"name": "android", "profiles": 2, "active": 0, "buttons": 21},
  "correlation": null,
  "host_state": null
}
```
`components` lists the introduced components: `motion`, `force`, `audio`, `touchpad`, `commands`,
`profile`, each with `provides`, `replaces` (andypip vanilla ROM gaps), and `available` (bool).

### Host bridge tool (`tools/dualsense-bridge`)

Node 24 ESM, zero npm runtime deps. Executable entry
`tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs`.

Commands:
- `parse-input <hex|@file> [--calibration <hex|@file>] [--json]`
- `parse-output <hex> [--json]`
- `command "<line>" [--json]` (builds frames; no device write unless `--send --device PATH`)
- `serve [--port 5189] [--host 127.0.0.1] [--device auto|PATH] [--fixture FILE] [--token-file PATH]`
- `measure correlate --left N --right N --cycles N --on-ms N --off-ms N [--audio <media>] [--reports <hexfile>] [--simulate] [--device auto|PATH] [--pre-ms N] [--post-ms N] [--json]`
  (`--device auto|PATH` runs the live loop: Sony hidraw discovery/verification, feature 0x05,
  scheduled v2 rumble frames written while input reports are polled at 4 ms, optional AFT audio
  correlation; `auto` without a device reports a non-crashing empty/live-absent report with
  notes, an explicit unusable PATH returns typed errors `E_DEVICE_NOT_FOUND`,
  `E_DEVICE_NOT_SONY`, `E_DEVICE_IO`)
- `aft status [--json]`

HTTP endpoints (host bridge, default port 5189, loopback only; bearer token via
`Authorization: Bearer <token>` or `?token=` when `--token-file` is set; CORS loopback origins):
- `GET /health` -> `{ok:true, bridge:"rosebutton-dualsense-bridge", version:"0.1.0", hardware:{connected, path, transport}, fixture:bool, aft:{installed, state}}`
- `GET /state` -> state JSON above
- `GET /components` -> `{ok:true, components:[...]}`
- `POST /command` body text/plain command line (or JSON `{command}`) -> command result JSON + updated state summary
- `POST /frame` body JSON `{reportId, payload(hex), vendorId?, productId?}` or raw hex line -> `{ok:true, input, physics}` (updates state)
- `POST /calibration` body hex (41/40 B feature 0x05) -> `{ok:true}`
- `GET /correlation`, `POST /correlation` (JSON report) -> latest correlation report
- `GET /stream` SSE `state` events (optional)

Host hardware (`--device auto`): discover `/sys/class/hidraw/hidraw*/device/uevent`
`HID_ID=0003:0000054C:00000CE6|0DF2`; read/write hidraw with plain file I/O (Node `fs`),
feature 0x05 via Python3 ioctl helper (`HIDIOCGFEATURE(41)`); if absent, `--fixture` replays hex
lines (one wire report per line: 64/78/10 B). Live output write sends `frame_usb` (48 B incl id
0x02) over hidraw. Never write to non-Sony devices.

### AFT integration (host tool)

Use the installed `aft` CLI (`/home/vgpnk/.local/bin/aft`, 0.1.0):
- `aft status --json` for health/state.
- `aft extract <media> <out>` (never overwriting; use unique path under
  `${RBAPK_TMP:-/fast/scratch/rbx-r4/tmp}/...`; exit codes: 0 ok, 1 failure, 2 usage,
  5 missing dependency, 6 media not found, 75 busy). Map errors to typed errors.
- Then decode the extracted audio to stereo PCM: strict WAV/RIFF parser for `.wav`
  (PCM16/24/32/F32, 1 or 2 channels, interleaved, validate block align/data size) and ffmpeg
  fallback (`ffmpeg -v error -i <file> -f f32le -ac 2 -ar 48000 -`) for non-WAV/unsupported.
  Report `{via:"aft", extracted, source_channels, sample_rate, channels, frames}`.
- Stereo channels are derived axes: `left_rms`, `right_rms`, `mid_rms`, `side_rms` per window,
  correlated against rumble drive and motion axes.

### Correlation report (`rosebutton.correlation.v1`)

```json
{
  "schema": "rosebutton.correlation.v1",
  "source": "live|fixture|simulate",
  "rumble": {"left": 200, "right": 120, "cycles": 2, "on_ms": 300, "off_ms": 300},
  "motion": {
    "samples": 0,
    "components": {
      "accel_magnitude_g": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "accel_variance_g2": {"...": "..."},
      "gyro_magnitude_dps": {"...": "..."},
      "pitch_deg": {"...": "..."}, "roll_deg": {"...": "..."}
    }
  },
  "audio": {
    "via": "aft|none", "media": "path", "sample_rate": 48000, "frames": 0,
    "components": {
      "left_rms": {"r": 0.0, "lag_ms": 0, "pulse_mean": 0.0, "baseline_mean": 0.0},
      "right_rms": {"...": "..."}, "mid_rms": {"...": "..."}, "side_rms": {"...": "..."}
    },
    "stereo_balance": 0.0
  },
  "derived_axes": {
    "<audio axis>": {"vs_rumble": {"r": 0.0, "lag_ms": 0}, "vs_<motion axis>": {"r": 0.0, "lag_ms": 0}}
  },
  "notes": []
}
```
Window hop default 20 ms (motion window 50 ms). Pearson r over drive envelope vs component
envelope across the measurement timeline; lag scan -100..+100 ms step 5 ms (choose max |r|).
`pulse_mean`/`baseline_mean` are means of the raw component metric in on/off windows.

### Android APK (`dev.rosebutton.apk`, namespace `dev.rosebutton.apk`)

> **Round-2/3 supersession (historical baseline):** the APK then had **4 tabs** and **28
> `RosebuttonNative` methods**, with **15 loopback HTTP routes** (`10 GET + 5 POST`); current
> merged-tree counts are in the header (42 annotations / 40 unique JS names, 24 route pairs). The detailed round-2/3 contract and
> deltas are in `docs/CONTRACT-ROUND2.md`; the summary below is re-verified against the merged
> tree at base `6011b86` (`MainActivity.kt`, `RosebuttonNative.kt`, `BridgeHttpServer.kt`,
> `BridgeRuntime.kt`, `ProfileEngine.kt`, `AndroidBridgeBackends.kt`).

- minSdk 29, targetSdk/compileSdk 36, AGP 9.5.2 built-in Kotlin, framework views (no Compose),
  WebView + one native bridge core. Package `dev.rosebutton.apk`.
- Assets served at `https://appassets.androidplatform.net/<path>` mapped 1:1 to
  `app/src/main/assets/<path>` via `MainActivity.interceptRequest` / `AssetRequestMapping`
  (explicit MIME table for html/js/mjs/css/json/webmanifest/svg/png/jpg/jpeg/gif/webp/ico/
  woff2/woff/ttf/otf/wasm/txt/hex/xml, UTF-8 charset for text types; GET/HEAD only; path
  traversal and non-appassets hosts rejected), supporting ES modules and relative URLs offline.
  Generated images are served on the same origin at `/opendesign/generated/<id>` by
  `GeneratedImageRoute` (id `[A-Za-z0-9._-]{1,80}`, GET/HEAD, `Cache-Control: no-store`;
  missing/invalid -> 404/403).
- `MainActivity`: top tab strip with **4 tabs** — labels `rosebutton`, `xxt`, `bridge`,
  `studio` (the `xxt` tab loads `/rosebuttonxxt/index.html`) — + full-screen WebView. URLs:
  `/rosebutton/index.html`, `/rosebuttonxxt/index.html`, `/bridge/index.html`,
  `/studio/index.html`. Each tab maps to a real `assets/<dir>/index.html`.
  `shouldOverrideUrlLoading` blocks non-appassets navigation; predictive back uses
  `OnBackInvokedCallback` (manifest `enableOnBackInvokedCallback="true"`).
- `window.RosebuttonNative` JS interface: **28 methods** (registered with
  `addJavascriptInterface(RosebuttonNative(), "RosebuttonNative")`), every method returns a JSON
  string and never throws (`safe {}` maps unexpected `Throwable` to `E_INTERNAL`; null/required
  missing arguments return `E_ARGUMENT`). Never echoes secrets or signed URLs.
  - Round-1 (13):
    - `status()` -> `{ok, name:"rosebutton", version:"0.1.0", bridgePort:5190, profile:{...}, hardware:{...}}`
    - `state()` -> state JSON (contract §2; includes `"spatial": <snapshot|null>` for the default 200 ms window)
    - `components()` -> `{ok:true, components:[...]}` (six ids unchanged: `motion`, `force`, `audio`, `touchpad`, `commands`, `profile`)
    - `command(text)` -> command result JSON (executed on the bridge output state)
    - `feedFrame(hex)` -> `{ok:true, input, physics}` (accepts 64/78/10-byte wire hex; CRC/frame errors typed)
    - `calibration(hex)` -> `{ok:true}` (feature `0x05`, 41/40 B)
    - `correlation()` -> latest report JSON or `null`
    - `setCorrelation(json)` -> `{ok:true}`
    - `loadProfile(toml)` -> `{ok:true, profile:{...}}` or error JSON
    - `profile()` -> `{ok:true, profile:{...}, mappings:[...]}`
    - `press(control, event, durationMs)` -> resolved profile action JSON (`event` =
      `press|release`) **and executes the resolved action** — see below; this is **not** a dry
      run.
    - `measureDemo()` -> deterministic simulated correlation report JSON
    - `syncHost(url?)` -> optional host-state pull; see below.
  - Round-2/3 (15): `spatial()`, `spatialWindow(windowMs)`, `settings()`,
    `saveSettings(json)`, `openDesignCatalog(refresh)`, `openDesignDryRun(requestJson)`,
    `openDesignSubmit(requestJson)`, `openDesignTaskStatus(taskId)`,
    `openDesignImageList()`, `openDesignImageMeta(id)`, `openDesignExportImage(id, action)`,
    `openDesignOpenExternal(id)`, `probeServices()`, `selfImproveHistory()`,
    `saveSelfImproveHistory(json)`. Shapes and error codes are specified in
    `docs/CONTRACT-ROUND2.md` §2.
  - `press(control, event, durationMs)`: resolves the active profile action and **executes it**.
    Android actions run via `su -c <android_command>` when `su -c id` succeeds
    (`AndroidActionExecutor`, in order on a background thread, 3 s per-command timeout; `press`
    returns once the command is queued; without `su` the command is recorded and
    logged and still returned), bridge commands are applied through `ForceController` (incl.
    `mic:toggle`), profile switches change the active profile, and `mic` actions toggle the
    output mic-mute state. `POST /press` and the bridge UI "Resolve press" call the same
    `ProfileEngine.press` path. It is not a dry run; loopback has no bearer auth on
    `127.0.0.1:5190`, but round-4 hardening requires a loopback `Host` header, an allowlisted
    Origin and JSON `Content-Type` on state-changing POSTs (including `/press`).
  - `syncHost(url?)`: `null`/blank uses the configured `hostRelay.url`; otherwise the trimmed,
    trailing-slash-stripped URL must start with `http://` or `https://` (else
    `{ok:false,code:"E_ARGUMENT",...}`). GETs `<base>/state` with 3 s connect/read timeouts and
    `Accept: application/json`. A stored `hostRelay.token` is sent as
    `Authorization: Bearer <token>` only when `<base>` is the same origin (scheme, host, effective
    port) as the configured `hostRelay.url` — never to an arbitrary URL. On 2xx the parsed JSON is
    stored as state `host_state` and `{ok:true}` is returned; non-2xx or transport failure returns
    `{ok:false,code:"E_HOST",message}`.
  - `spatial()` returns `{ok:true,text,spatial}` for the default 200 ms window (or
    `{ok:false,code:"E_NO_DATA",message}` before usable IMU frames). `spatialWindow(windowMs)`
    returns the same envelope using the requested window, rounded and clamped to 20..2000 ms
    (non-finite input defaults to 200 ms). `text` is the bounded one-line `rb_spatial` format
    (≤600 chars); JSON-only `extensions` stay inside `spatial`.
  - `settings()` / `saveSettings(json)`: schema `rosebutton.settings.v1`; fields
    `openDesign.{baseUrl,model,apiKey}`, `hostRelay.{url,token}`, `localModel.url`,
    `probeTimeoutMs` (default 2000, clamp 500..5000). `openDesign.apiKey` and
    `hostRelay.token` are **write-only secrets**: stored encrypted with Android KeyStore
    AES-256-GCM (`AndroidSettingsBackend`), omitted/`null` on save keeps the stored value, `""`
    clears it, and responses/logs/HTTP never echo them — only `hasApiKey` / `hasToken` booleans
    and the sanitized non-secret fields are returned. Round-4 credential-origin binding clears
    the stored API key when `openDesign.baseUrl` origin changes and the relay token when
    `hostRelay.url` origin changes, fail-closed, returning `secretCleared`/`ok`; tokens are
    sent only to the configured origin.
  - Self-improvement: `selfImproveHistory()` / `saveSelfImproveHistory(json)` persist bounded
    (≤64 KiB, `rosebutton.selfimprove` SharedPreferences) non-secret history. The bundled engine
    (`web/self-improve/engine.mjs`, synced to `assets/self-improve/engine.mjs`) evaluates
    **six frozen strategies** — base `color-memo-v1` (target `color`), `pixel-cache-v1`,
    `pixel-slice-v1`, `pixel-sextet-v1` (target `pixel`) plus extended `cover-grid-v1` and
    `palette-extract-v1` — against canonical-JSON/SHA-256 guards, mutation-safety/tamper checks,
    a committed colour golden pin and a 5% noise margin (rounds ≤4, ≤6 with extended fixtures).
    The colour guard corpus is **77 texts** plus 5 `fromRgba8` cases; host golden digest
    `94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35`, canonical bytes `506724`.
    Studio and Direction persist bounded native history (`si-history`/`si-storage`).
- Native loopback HTTP server on `127.0.0.1:5190` (`BridgeHttpServer`, started in
  `BridgeRuntime.init`; 4 worker threads, 5 s socket timeout, 1 MiB body cap, `OPTIONS` → 204,
  no bearer auth by contract, `Cache-Control: no-store`; GET/POST only, other methods → 405
  `E_METHOD`). Round-4 hardening: every request must carry exactly one loopback `Host` header
  (`127.0.0.1[:port]`, `localhost[:port]`, `[::1][:port]`; else 403 `E_HOST`); state-changing
  POSTs require an allowlisted Origin (absent, `https://appassets.androidplatform.net`, or
  loopback http; else 403 `E_ORIGIN`) and JSON `Content-Type` (else 415 `E_CONTENT_TYPE`);
  GET `/settings` and `/services` echo only allowlisted Origins with `Vary: Origin` (no
  wildcard `*`); other legacy GET routes remain loopback-only/unauthenticated with wildcard
  CORS. WebView `shouldInterceptRequest` exempts exact `http://127.0.0.1:5190/...` and
  `http://localhost:5190/...` (GET/POST/HEAD/OPTIONS) with
  `MIXED_CONTENT_COMPATIBILITY_MODE`. **15 endpoints**:
  - GET (10): `/health`, `/state`, `/components`, `/profile`, `/correlation`,
    `/spatial` (optional `?window_ms=N`, alias `?windowMs=N`: positive numeric window rounded and
    clamped to 20..2000 ms; plain GET uses the 200 ms default; non-numeric/non-finite/non-positive
    -> 400 `E_ARGUMENT`), `/settings` (sanitized), `/services`, `/openDesign/catalog`
    (offline bundled catalog), `/self-improve` (history).
  - POST (5, JSON `Content-Type` required): `/command` (JSON `{command}`), `/frame` (JSON
    `{hex}`/`{reportId,payload}`), `/calibration` (JSON `{hex}`), `/correlation` (JSON),
    `/press` (JSON `{control,event,duration_ms}` or `durationMs` — resolves **and executes** the
    action).
  - POST to the 5 GET-only round-2 paths (`/spatial`, `/settings`, `/services`,
    `/openDesign/catalog`, `/self-improve`) → 405 `E_METHOD`; unknown paths and POST to the
    round-1 GET-only paths (`/health`, `/state`, `/components`, `/profile`) → 404 `E_NOT_FOUND`.
    No HTTP routes for secret writes, paid OpenDesign submit/task/export/external opens,
    `selfImproveHistory` save, or `spatialWindow` other than the `/spatial` query.
  - Round-4 read-only host-bridge protocol GET routes (separate strict Origin policy: no Origin,
    `https://appassets.androidplatform.net` or loopback http Origin only; echoed with
    `Vary: Origin`, `Access-Control-Allow-Headers: Authorization, Content-Type`,
    `Access-Control-Allow-Private-Network: true`; other Origins 403 without ACAO; legacy GET
    routes stay loopback-only/unauthenticated with wildcard CORS, while POSTs and
    `/settings`/`/services` follow the round-4 hardening above): `/clock` (clock JSON), `/events?session=…&token=…` (SSE
    `event: observation`, `rosebutton.observation/1` `native-tap`, 15 s keepalive, per-subscriber
    thread/queue, invalid session 400), `/tmux/dictionary` (valid `TmuxRaw`, comment-only
    non-empty `listKeys`). `POST` to these paths → 405. `MainActivity.onPageFinished` injects
    `RosebuttonBridgeHint` on `/rosebutton/index.html` to pre-fill `127.0.0.1:5190` + placeholder
    token in the Connect local bridge form; the bundle is unchanged.
- Asset whitelist (`tools/sync-assets.mjs`, managed dirs `rosebutton`, `rosebuttonxxt`, `bridge`,
  `studio`, `profiles`, optional `self-improve`):
  - `rosebutton`: fresh Vite production build of the sibling repo (`tsc --noEmit && vite build`
    in scratch), filtered to exclude `*.map` and `.DS_Store`, plus generated `PROVENANCE.md`.
  - `rosebuttonxxt`: only `icons/icon32.png`, `src/color/`, `src/font/`, `src/ui/render.js`,
    `src/ui/dom.js`, `src/assets/`, `src/panel.css`, the repository-owned page
    (`web/xxt-android.html` → `index.html`, `web/xxt-android.js`, `web/xxt-png.mjs`), and
    `sample.png`; extension-only files, tests, tools, `src/lib/pixel.js` and the type-only
    JSDoc `src/color/schema.js` are excluded. At sync time the three shared text woff2 weights
    are deterministically subset (printable ASCII, Latin-1, General Punctuation, Arrows,
    Mathematical Operators, Box Drawing, Geometric Shapes plus characters used by the synced
    bundle; hinting and OFL name records retained), and non-rosebutton `.js`/`.mjs` assets are
    minified per file with rolldown (relative imports kept external; `src/color/index.js` stays
    readable for the self-improve tamper selftest).
  - `bridge`: all files under `web/bridge/**` (`index.html` and `bridge.js` required);
    `studio`: required `web/studio` files (minus `*.map`/`.DS_Store`) plus deterministically
    generated `models-data.js` (28-model all-kind catalog); `direction`: `web/direction/{index.html,
    direction.js,direction.css,platforms.json}` plus generated `platforms-data.js`;
    `self-improve`: only `web/self-improve/engine.mjs`; `profiles`: `profiles/android.toml`.
  - Synced tree (round-4 / 0.3.1): **52 files / 1,124,566 bytes** (`node tools/sync-assets.mjs --check`
    clean; round-4 `tools/sync-assets.mjs` strips trailing `sourceMappingURL` comments and
    behavior-safe CSS/HTML comments, then L3 web additions were synced; the 0.3.0 tree was
    52 files / 1,106,173 bytes).
    Corrected 0.2.2 baseline: **47 files / 958,021 bytes** (earlier docs repeated stale
    884,411 bytes; round-4 recorded 48 files / 1,295,942 bytes and post-tag sync 1,299,484
    bytes; round-3 base was 58 files / 2,469,308 bytes; icon font subset to 54 PUA glyphs, xxt
    text fonts/OFL deduped against the rosebutton build, inert PWA manifest/icons stripped,
    deterministic text-font subsetting 184,868 -> 82,120 B raw, per-file rolldown JS
    minification 26 files 577,010 -> 299,999 B, and type-only `schema.js` removed).
    `tools/verify/verify-assets.mjs` requires the **5** pages (`rosebutton`, `rosebuttonxxt`,
    `bridge`, `studio`, `direction`), rejects external URL literals (allowed hosts:
    `appassets.androidplatform.net`, `127.0.0.1`, `localhost`, `10.0.2.2`, `[::1]`,
    `www.w3.org`), and checks local references, MIME types and JS syntax.
- Android USB host support (`UsbManager`) for Sony 054c:0ce6/0df2 HID interface (interrupt IN
  read, control GET_REPORT 0x05, interrupt OUT/control SET_REPORT 0x02) when attached; otherwise
  inactive with a clear status.
- Manifest: minSdk 29, targetSdk/compileSdk 36; permissions exactly `android.permission.INTERNET`
  and `android.permission.TRANSMIT_IR` (round-6 Consumer IR; earlier prose listed only INTERNET);
  `<uses-feature android:name="android.hardware.usb.host" android:required="false"/>`;
  `usesCleartextTraffic=false` with `res/xml/network_security_config.xml` allowing cleartext only
  to `127.0.0.1`, `localhost`, `10.0.2.2` (`::1` is accepted by Kotlin URL policy but is not in
  the platform cleartext config); `allowBackup=false` plus data-extraction rules.

### omegag-referenced Android shortcut profile (`profiles/android.toml`)

The bundled copy lives at `app/src/main/assets/profiles/android.toml` (synced from
`profiles/android.toml`; the APK prefers it at startup and keeps `DefaultProfile.kt` as fallback).
TOML subset supported by both parsers: comments `#`, blank lines, `key = value` top-level,
table headers `[buttons]`, `[profile_1]`..`[profile_4]`, `[launchers.<name>]`, `[lightbar]`,
`[rumble]`, `[touchpad]`, `[stick_mouse]`, `[scroll]`, `[gyro]`; values: basic/literal strings
(escapes `\" \\ \n \t`), integers, booleans, arrays of arrays of integers (`profile_lightbar`).

Top-level: `profiles` (1..5, default 2), `long_press_ms` (default 750),
`profile_lightbar` (RGB per profile).
Button keys = omegag 21 controls + `_long` suffix: `l1,r1,l2,r2,l2_full,r2_full,square,share,
options,cross,circle,triangle,l3,r3,ps,touchpad,mute,dpad_up,dpad_down,dpad_left,dpad_right`,
as in omegag (`[buttons]` = P1, `[profile_1]` = P2 ...). `l2_full`/`r2_full` arm at raw trigger
>= 250 and re-arm below 230 (omegag).
Action grammar (resolution order: `""` unmapped; explicit prefixes; bare Android aliases):
- `android:key:<name>` -> keycode map (back=4, home=3, recents/app-switch=187, enter=66,
  escape=111, del=67, tab=61, space=62, up=19, down=20, left=21, right=22, volume-up=24,
  volume-down=25, volume-mute=164, power=26, menu=82, search=84, media-play=126,
  media-next=87, media-prev=85, media-pause=127); or `android:keycode:<0..360>`.
- `android:text:<literal>` -> `input text <escaped>` (literal non-empty; spaces -> `%s`).
-- `android:tap:<x>,<y>`; `android:swipe:<x1>,<y1>,<x2>,<y2>,<ms>` (coordinates `0..100000`,
  swipe duration `ms` `1..60000`, validated identically by checker/host/Kotlin).
- `android:am:start -n <pkg>/<activity>` or `android:am:broadcast <action>` (tokens validated
  `^[A-Za-z0-9_.$-]+$`, no shell metacharacters).
- `bridge:<command>` -> bridge command grammar (e.g. `bridge:rumble 0 96 60`).
- `rumble:<left>,<right>,<ms>` (omegag grammar, 0..255, ms 0..65535) -> `bridge:rumble`.
- `profile:next|prev`, `profile:1..5`.
- `launcher:<name>` -> `[launchers.<name>]` text + optional enter (16 ms then Enter).
- `text:<literal>`, `line:<literal>`.
- `mouse:left|right|middle`; `hold:mouse:left|right|middle`.
- `repeat:<android action>` (two-frame confirm, first repeat at 300 ms, then every 100 ms).
- `seq:<action> <action> ...` (2+ actions).
- `macro:<steps>`: `+<key>`, `-<key>`, `~<ms 0..5000>`, `"<text>"` (only `\"` and `\\` escapes).
-- `mic:toggle` (resolves to bridge command `mic toggle`, toggling the DualSense mic mute fields).
Long press: `_long` present -> short fires on release before `long_press_ms`; long fires once at
threshold while held; release after long does nothing; base `repeat:`/`hold:` ignore `_long`;
`_long` cannot be `profile:`/`repeat:`/`hold:`.
Profiles: PS default `profile:next`, wrapping among `profiles`; profile switch updates player
LEDs mask (`[0x04,0x0A,0x1B,0x1F,0x15]`) and lightbar RGB (`profile_lightbar` else `[lightbar]`),
and when `[rumble] on_profile_switch = true` fires `rumble 0 96 60`.
Touchpad: `[touchpad] enabled=true sensitivity=1.0 acceleration=true`; pointer motion uses
omegag Linux algorithm (speed smoothing, multiplier 0.35x..1.6x over 300..4000 raw units/s,
fractional pixel carry, first contact no motion, click suppression 2 frames). `[stick_mouse]`
(enabled,sensitivity=7.0,dead_zone=6; normalized deflection^1.7), `[scroll]`
(dead_zone=20,sensitivity=1.0,horizontal=true), `[gyro]` (enabled=false,sensitivity=12.0,
dead_zone=1.5,activate="",invert_x=false,invert_y=false) parsed and validated; touchpad
button mapping is the 21-control `touchpad` key.

Resolved action JSON:
```json
{
  "ok": true,
  "control": "cross", "event": "press|release", "profile": 1,
  "action": {"raw": "android:key:enter", "type": "android", "kind": "key", "keycode": 66, "name": "enter"},
  "android_command": "input keyevent 66",
  "bridge_command": null,
  "pointer": null
}
```
For an executed press, `android_command` is the exact command to run via `su -c` (or return when
no su); `bridge_command` is the bridge command string for bridge/rumble actions; `pointer` is
`{dx,dy,button?,wheel?}` for touchpad/mouse actions.

### Controller output and saved profile (after 0.3.1)

- While a DualSense is attached over USB, every change of the output state is written to it, whether
  `command`, a profile action (`bridge:`, `rumble:`, `mic:toggle`) or a profile switch caused it. The
  first input frame after connecting delivers the current lightbar, LEDs and triggers. `rumble` ends
  after its `duration_ms`. A failed write returns `E_SEND` for `command` only.
- `stop-all` still reports the frame above. If force flags were set in the previous frame, a copy with
  those flags still set goes out first, because the controller ignores fields whose flag is clear.
- `loadProfile(toml)` also saves the text in app-private storage and adds `saved` to its reply; the
  saved profile is loaded at the next start. `profileText()` returns `{ok, saved, toml}`;
  `resetProfile()` deletes the saved text, loads the bundled profile and returns the same shape.
  A saved text that no longer parses is ignored in favour of the bundled profile.

## 3. Verification gates

- Host tool: `node --test tools/dualsense-bridge/test/*.test.mjs` — report parser (fixtures +
  golden vectors), physics (rest/pitch-roll/touch fixtures), output frames/CRC/interpretation,
  command grammar valid/invalid cases, profile parser/resolver (if in host tool), correlation
  synthetic + stereo WAV through AFT, HTTP server endpoints, AFT error mapping.
- Android: `./gradlew :app:testDebugUnitTest` (pure bridge core parity with fixtures and strict
  command/profile tests), `./gradlew :app:assembleDebug` -> APK at
  `app/build/outputs/apk/debug/app-debug.apk`.
- Web assets: xxt Android page imports real rosebuttonxxt modules; bridge, studio and direction
  dashboards call `RosebuttonNative`; `node tools/sync-assets.mjs --check` clean; the 5 required
  pages (`rosebutton`, `rosebuttonxxt`, `bridge`, `studio`, `direction`) verify offline with no
  external URL literals (`node tools/verify/verify-assets.mjs`).
- Emulator: on andypip vanilla ROM, install APK, launch, verify activity resumed, WebView loads
  all 4 tabs (rosebutton/xxt/bridge/studio) and the direction sub-page, loopback API
  `/health`/`/state`/`/frame`/`/command`/`/spatial`/`/settings`/`/services`/
  `/openDesign/catalog`/`/self-improve`/`/direction/platforms`/`/direction/plan`/`/media/list`/
  `/media/meta` respond, profile resolution works, screenshots saved under
  `/fast/scratch/rbx-r4/evidence/` (gate defaults now `rbx-r4`).
- Round 4 (0.3.1, versionCode 6) release gate [MEASURED 2026-12-20]: signed APK
  `dist/rosebuttonapk-0.3.1-release.apk` **668,386 bytes** (sha256
  `0328dfae8362ef1ee2fe2227cfc95604f92d47b06b766d834b2804399f9fff22`, budget ≤ 700,000 B,
  headroom 31,614 B, delta +145,117 B / +27.733% vs 0.2.2 523,269 B; 63 ZIP entries, 0 `lib/`,
  v3 signature, `zipalign -P 16`, permissions `INTERNET`+`TRANSMIT_IR`, minSdk 29 / targetSdk 36,
  debuggable=false; built reproducibly from merged `main` with the same sha256 as the L6 build).
  `verify-host.mjs REQUIRE_RELEASE=1` **30 PASS / 0 FAIL / 0 SKIP**
  (`/fast/scratch/rbx-r4/integration/host-verify-final.json`: bridge 130 tests, self-improve 61
  tests, selftest **21/21** under bwrap `--require-isolation`, Gradle 34 suites / **325 tests**,
  fixtures 40, spatial 39/39, spatial-direction 15, image 13, assets 17, xxt browser 21,
  direction/media 5 incl. `imageEditsDryRun`/`signedUploadLoopback`, release checks).
  Live andypip `emulator-5590` (0.3.1 installed over 0.3.0, sha match) **20/20 interaction steps
  PASS** (`/fast/scratch/rbx-r4/evidence/live-andypip-031/live-summary-031.json`); isolated
  emulator gate r21 = `88 PASS / 1 FAIL / 1 SKIP (single FAIL bridgeUiSpatial UI poll timed out under 42 MB host memory pressure; bridgeUiSpatial PASS in r16; /spatial HTTP PASS in r21)` (`/fast/scratch/rbx-r4/evidence/emulator-verify-r21.json`,
  0 FAIL expected; `liveDualsense` SKIP acceptable without hardware, replay covered by
  `spatialReplay`). `bridgeUiPress` root cause/fix: injected Enter from `android:key:enter`
  re-activated the focused `press-run` button, producing a duplicate release with null action;
  fixed by `blurActiveElement()` before native actions in `web/bridge/bridge.js` (commit
  `4545651`), gate stays strict and now passes. Round-4 implemented surfaces: 43/41 native
  methods incl. `openDesignStageReference`; image edits/upscale/refs UI (`gen-edit-toggle`,
  `gen-ref-file`, `gen-ref-list`, `gen-mask-file`, `gen-markup-file`, `gen-task`); RSI 6
  strategies + golden pin + direction history; spatial staleness 1000 ms, yaw gap guard,
  feature CRC, direction DualSense replay; loopback hardening; credential-origin binding;
  services `motion` probe (6 probes); profile parity; `verify-image.mjs` 13 checks,
  `verify-direction-media.mjs` 5 checks, `verify-assets.mjs` 17, `verify-xxt-browser.mjs` 21.
- Round 3 (0.3.0) previous release gate [MEASURED 2026-12-18]: signed APK **652,390 bytes** (sha256
  `c2c5b774c4b488ea125ee3b83b2ca23df38f2c44c5d3ab182aec5ee59bf5199d`, versionCode 5, 63 ZIP
  entries, 0 `lib/`, permissions INTERNET+TRANSMIT_IR, v3, zipalign -P 16, debuggable=false,
  ≤700,000 B budget, delta +129,121 B / +24.676% vs corrected 0.2.2 baseline 523,269 B / 47
  assets 958,021 B). `verify-host.mjs REQUIRE_RELEASE=1` **26/26 PASS** (adds
  `directionCatalog`, `mediaMockMatrix`, `mediaParity`, `spatialDirectionTests`, release
  size/entries/metadata/badging); Gradle 252 tests / 32 suites; bridge 107 tests; self-improve
  48 tests + 20/20 selftest; sync assets 52 files / 1,106,173 B; `verify-assets` 17/17.
  Limits: portable verify is a subset (host `media verify` authoritative; parity compares
  overlapping checks), device video rescale/FLAC/loudnorm hand off to host, no paid AMR calls
  or uploads in default gates, isolated emulator only. Emulator gate r10 [MEASURED]:
  **78 PASS / 1 FAIL / 1 SKIP** (`/fast/scratch/rbx-r3/evidence/emulator-verify-r10.json`);
  the FAIL is the legacy `bridgeUiPress` WebView UI harness (measured detail: `arm=0`,
  `press-release.xml` ENOENT; HTTP `pressDown`/`postPress` and unit/host press resolution
  pass), SKIP is `liveDualsense`.

## 4. Transport topology (andypip vanilla ROM)

The andypip vanilla guest has no USB passthrough and no Bluetooth stack, so the live DualSense
path on the emulator is: host `tools/dualsense-bridge` reads the host DualSense hidraw (or
`--fixture` replay) and the APK consumes frames/commands over loopback HTTP — either the host
pushes into the APK server via `adb forward tcp:5190 tcp:5190` (`POST /frame`, `/command`,
`/calibration`, `/correlation`), or the APK calls `syncHost("http://10.0.2.2:5189")`
(`RosebuttonNative.syncHost` / host bridge `GET /state`; `syncHost(url?)` falls back to the
stored `hostRelay.url` when blank, sends the stored `hostRelay.token` as `Authorization: Bearer`
only to that configured origin, and stores the response as `host_state`). The APK also exposes
its own `UsbManager` path for real Android devices with USB OTG. Emulator hardware (`-no-audio`,
`hw.accelerometer=no`, `hw.gyroscope=no`) is not required: the bridge is the component source.
The owner app uid has prompt-free `su` on andypip vanilla, so resolved profile actions can run
`su -c 'input keyevent ...'` (`RosebuttonNative.press` and `POST /press` execute the resolved
action, not a dry run); without `su` the resolved command is only returned/logged.
