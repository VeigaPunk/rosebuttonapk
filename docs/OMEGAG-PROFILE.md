# omegaG-referenced Android shortcut profile (`profiles/android.toml`)

This document describes `profiles/android.toml`: the rosebuttonapk DualSense shortcut profile
modeled on the omegaG (ds4cc) `config.toml` schema, with an Android-specific action grammar
resolved by the Android bridge.

Evidence legend used in this document:

- **[SOURCE]** — read directly from `CONTRACT.md`, the omegaG sources
  (`/home/vgpnk/Projects/omegag`), or the recon notes under
  `/fast/scratch/rosebuttonapk/recon/`.
- **[MEASURED]** — observed by running a read-only command during this documentation pass.
- **[INFERENCE]** — derived from the cited sources, not independently verified.

---

## 1. Overview

`profiles/android.toml` declares three profiles using the same table layout and 21-control key
set as omegaG (`[buttons]` = P1, `[profile_1]` = P2, `[profile_2]` = P3, and optionally
`[profile_3]` = P4, `[profile_4]` = P5). Values are Android input commands, Android intents,
bridge force commands, or profile/pointer actions instead of PC key/macro/tmux actions.
[SOURCE: CONTRACT.md §4; profiles/android.toml:1-20]

`profiles/android.toml` is the single source of truth: `tools/sync-assets.mjs` copies it to
`app/src/main/assets/profiles/android.toml` (and `--check` verifies the bundled copy), and
`BridgeRuntime` prefers that asset when loading the profile. `DefaultProfile.kt` keeps an
equivalent built-in fallback (identical mappings/sections; only the header comments differ).
[MEASURED: worktree diff of `DefaultProfile.TOML` vs `profiles/android.toml`; sync-assets --check]

Header settings in `profiles/android.toml`:

| Key | Value in `profiles/android.toml` | Meaning |
|---|---|---|
| `profiles` | `3` | Active slots P1–P3 (schema allows 1..5, default 2). |
| `long_press_ms` | `750` | Hold threshold for `<control>_long` (default 750). |
| `profile_lightbar` | `[[255, 140, 0], [0, 120, 255], [150, 70, 240]]` | Per-profile RGB, zero-based (P1 first): orange, blue-violet, purple. |

[SOURCE: profiles/android.toml:18-20; CONTRACT.md:421-422; `src/config.rs:8-15,518-519`;
`docs/MAPPING.md:630-634,653-666`]

### 1.1 TOML subset

Both parsers (Android bridge and checker) are specified to support the following subset
[SOURCE: CONTRACT.md:416-419]:

| Element | Supported form |
|---|---|
| Comments / blank lines | `#` line comments and blank lines. |
| Top-level keys | `key = value` above the first `[table]` header. |
| Table headers | `[buttons]`, `[profile_1]`..`[profile_4]`, `[launchers.<name>]`, `[lightbar]`, `[rumble]`, `[touchpad]`, `[stick_mouse]`, `[scroll]`, `[gyro]`. |
| Strings | Basic strings (`"..."`) with `\"`, `\\`, `\n`, `\t` escapes; literal strings (`'...'`) have no escapes. CONTRACT §2 lists strings without this distinction; checker implements both as strict TOML [SOURCE: CONTRACT.md:416-419; checker MEASURED]. |
| Integers / floats | Decimal integers; floats for sensitivity and `gyro.dead_zone` (`float` fields: `touchpad.sensitivity`, `stick_mouse.sensitivity`, `scroll.sensitivity`, `gyro.sensitivity`, `gyro.dead_zone`). CONTRACT §2's subset list mentions integers but the section defaults (`1.0`, `7.0`, `1.5`) require float support; checker accepts decimal floats [SOURCE: CONTRACT.md:416-422,452-458; checker MEASURED]. |
| Booleans | `true` / `false`. |
| Arrays | Arrays of arrays of integers for `profile_lightbar` (`[[r,g,b], ...]`). |

Top-level keys must appear above the first table header [SOURCE: `docs/MAPPING.md:16`;
`packaging/linux/config.toml:54-59`]. In omegaG, an omitted field takes its struct default, while
`[lightbar]` requires all three of `r`, `g`, `b` once the table appears [SOURCE:
`ShortcutTesting.md` §7; `src/config.rs:166-179`].

---

## 2. Schema reference

The schema mirrors omegaG's `Config` / `ButtonsConfig` structs [SOURCE: `src/config.rs:8-41,
157-262,395-486`; `OmegaConfig.md` §2].

### 2.1 Top-level keys

| Key | Type | Default (omegaG) | Range / semantics |
|---|---|---|---|
| `profiles` | integer | `2` on Linux (`4` non-Linux) | Active slots 1..5; omegaG clamps out-of-range values with a warning. `[buttons]` is P1; `[profile_1]`..`[profile_4]` are P2..P5. |
| `long_press_ms` | integer | `750` | Hold threshold for `_long` actions. |
| `profile_lightbar` | array of `[u8;3]` | `[]` | Zero-based per-profile RGB overrides; a missing entry falls back to `[lightbar]`. |

[SOURCE: `src/config.rs:8-15,518-519`; `docs/MAPPING.md:614-626,653-666`; CONTRACT.md:421-422]

### 2.2 Button tables: 21 controls + 21 `_long` keys

`[buttons]` and each present `[profile_N]` table accept the exact same 42 string keys: 21 base
controls plus `<control>_long` for each [SOURCE: CONTRACT.md:423-426; `src/config.rs:219-262`;
`src/mapper.rs:250-271`; `docs/MAPPING.md:45-70`].

| # | Control key | `_long` key | Physical condition | Evidence |
|---:|---|---|---|---|
| 1 | `l1` | `l1_long` | L1 digital button down | `docs/MAPPING.md:51` |
| 2 | `r1` | `r1_long` | R1 digital button down | `docs/MAPPING.md:51` |
| 3 | `l2` | `l2_long` | L2 digital trigger button down | `docs/MAPPING.md:52` |
| 4 | `r2` | `r2_long` | R2 digital trigger button down | `docs/MAPPING.md:52` |
| 5 | `l2_full` | `l2_full_long` | Analog L2 >= 250/255; re-arms below 230 (hysteresis, 230..249 holds state) | `docs/MAPPING.md:53`; `src/mapper.rs:1156-1159`; `OmegaMapper.md` §1.4 |
| 6 | `r2_full` | `r2_full_long` | Analog R2 >= 250/255; re-arms below 230 | `docs/MAPPING.md:54`; `src/mapper.rs:1161-1164` |
| 7 | `square` | `square_long` | Square down | `docs/MAPPING.md:55` |
| 8 | `share` | `share_long` | Create (DualSense) / Share (DS4) down | `docs/MAPPING.md:56` |
| 9 | `options` | `options_long` | Options down | `docs/MAPPING.md:57` |
| 10 | `cross` | `cross_long` | Cross down | `docs/MAPPING.md:58` |
| 11 | `circle` | `circle_long` | Circle down | `docs/MAPPING.md:59` |
| 12 | `triangle` | `triangle_long` | Triangle down | `docs/MAPPING.md:60` |
| 13 | `l3` | `l3_long` | Left stick click down | `docs/MAPPING.md:61` |
| 14 | `r3` | `r3_long` | Right stick click down | `docs/MAPPING.md:62` |
| 15 | `ps` | `ps_long` | PlayStation button down | `docs/MAPPING.md:63` |
| 16 | `touchpad` | `touchpad_long` | Physical touchpad click switch (distinct from finger motion) | `docs/MAPPING.md:64` |
| 17 | `mute` | `mute_long` | DualSense mute button down (Linux reads hidraw only when mapped) | `docs/MAPPING.md:65`; `src/config.rs:492-505` |
| 18 | `dpad_up` | `dpad_up_long` | D-pad up, including diagonals | `docs/MAPPING.md:66`; `src/mapper.rs:298` |
| 19 | `dpad_down` | `dpad_down_long` | D-pad down, including diagonals | `docs/MAPPING.md:66`; `src/mapper.rs:299` |
| 20 | `dpad_left` | `dpad_left_long` | D-pad left, including diagonals | `docs/MAPPING.md:66`; `src/mapper.rs:300` |
| 21 | `dpad_right` | `dpad_right_long` | D-pad right, including diagonals | `docs/MAPPING.md:66`; `src/mapper.rs:301` |

Notes:

- `l2_full` and `r2_full` are additional controls, not replacements for digital `l2`/`r2`; both
  the digital and full-pull actions can fire while squeezing the same trigger [SOURCE:
  `docs/MAPPING.md:68`; `src/mapper.rs:296-297,1156-1164`].
- The exact `_long` key list is `l1_long, r1_long, l2_long, r2_long, l2_full_long, r2_full_long,
  square_long, share_long, options_long, cross_long, circle_long, triangle_long, l3_long,
  r3_long, ps_long, touchpad_long, mute_long, dpad_up_long, dpad_down_long, dpad_left_long,
  dpad_right_long` [SOURCE: `docs/MAPPING.md:70`; `src/config.rs:250-261`].

### 2.3 Sections and defaults

| Section | Key | Type | omegaG default | Value in `profiles/android.toml` |
|---|---|---|---|---|
| `[lightbar]` | `r`, `g`, `b` | int 0..255 | `255`, `140`, `0` (orange) | `255`, `140`, `0` |
| `[rumble]` | `on_profile_switch` | bool | `false` | `true` |
| `[touchpad]` | `enabled` | bool | `true` | `true` |
| | `sensitivity` | float | Linux `1.0` (Windows `10.0`) | `1.0` |
| | `acceleration` | bool | Linux `true` (Windows `false`) | `true` |
| `[stick_mouse]` | `enabled` | bool | `true` | `true` |
| | `sensitivity` | float | `7.0` | `7.0` |
| | `dead_zone` | int | `6` | `6` |
| `[scroll]` | `dead_zone` | int | `20` | `20` |
| | `sensitivity` | float | `1.0` | `1.0` |
| | `horizontal` | bool | `true` | `true` |
| `[gyro]` | `enabled` | bool | `false` | `false` |
| | `sensitivity` | float | `12.0` | `12.0` |
| | `dead_zone` | float | `1.5` | `1.5` |
| | `activate` | string | `""` (always active) | `""` |
| | `invert_x` | bool | `false` | `false` |
| | `invert_y` | bool | `false` | `false` |
| `[launchers.<name>]` | `text` | string | — | `[launchers.godspeed]` `text = "\| godspeed"` |
| | `enter` | bool | `false` | `true` |

[SOURCE: profiles/android.toml:139-172; CONTRACT.md:416-422,440,452-458;
`src/config.rs:157-203,395-486,507-550`; `OmegaConfig.md` §2.3-2.9;
`packaging/linux/config.toml:110-150`]

`[launchers.<name>]` defines `launcher:<name>` targets (`text` must be non-empty). omegaG ships a
built-in `godspeed` launcher with `text = "| godspeed"`, `enter = true`, inserted only if the user
did not define `godspeed` [SOURCE: `src/config.rs:157-163,507-516,543-550`; `OmegaConfig.md`
§2.3]. `profiles/android.toml` declares `[launchers.godspeed]` explicitly with the same values.

---

## 3. Long-press semantics

Long press is configured per control via `<control>_long` and the top-level `long_press_ms`
(750 ms in this file). The Android contract norm matches omegaG's documented behavior [SOURCE:
CONTRACT.md:446-448; `docs/MAPPING.md:588-610`; `OmegaMapper.md` §3.2, §4.2-4.3;
`src/mapper.rs:1018-1110`]:

| Situation | Behavior |
|---|---|
| No `_long` (empty string) | Base action fires on press (one-shot, no repeat while held). |
| `_long` present, released before `long_press_ms` | Short/base action fires **on release**, not on press (a `mouse:` click goes down+up on release). |
| `_long` present, held to `long_press_ms` | `_long` action fires **once** at threshold while still held; the subsequent release does nothing. |
| Base is `repeat:` or `hold:` | `_long` is ignored (omegag logs a warning); base behavior is unchanged. |
| `_long` value is `profile:`, `repeat:`, or `hold:` | Not a valid long action: omegaG ignores it with a warning and keeps the base; the Android checker rejects it. |
| `_long` value is invalid | In omegaG the whole control becomes unmapped (base is not a fallback); the Android checker rejects it. |

Additional timing and validation details:

- Repeated controls (`repeat:...`) mark the press pending on the first input frame; if still held
  on the second frame the action fires immediately, then fires once more at 300 ms from the
  original press and every 100 ms while held [SOURCE: CONTRACT.md:442;
  `src/mapper.rs:173-174,172-221`; `docs/MAPPING.md:378-382`; `OmegaMapper.md` §4.3].
- In omegaG, valid `_long` actions are fire-once actions (including `text:`, `line:`, `macro:`,
  `rumble:`, `seq:`, `launcher:`, `mic:toggle`, etc.) and mouse clicks; `profile:`/`hold:`/
  `repeat:` targets are rejected as long actions [SOURCE: `docs/MAPPING.md:598-600`;
  `src/mapper.rs:691-718`]. The Android profile grammar adds `android:*` and `bridge:*` fire-once
  actions, which the checker also allows as `_long` (except recursive `profile:`/`repeat:`/
  `hold:` inside `seq:`) [SOURCE: CONTRACT.md:446-448; checker MEASURED].
- [SOURCE nuance] In omegaG's Rust source, a `profile:` **base** combined with a valid `_long`
  is wrapped in `Long`, and the release-time `fire_resolved` does not execute a `Profile` base
  (`OmegaMapper.md` §3.2, §4.2; `src/mapper.rs:993-1016`). `profiles/android.toml` sets
  `ps_long` on all three profiles (fire-once bridge actions); the Android implementation follows
  CONTRACT §2 (short action fires on release when `_long` is present, so a short PS press still
  switches profiles). `tools/profile-check.mjs` accepts this combination because it only rejects
  `profile:`/`repeat:`/`hold:` **as the `_long` action**, not as the base action; the bridge
  resolver must implement the CONTRACT release behavior for a `profile:` base [SOURCE:
  CONTRACT.md:446-448; checker behavior MEASURED].

In `profiles/android.toml`, every `_long` value is an `android:*` command, `bridge:*` command,
`rumble:`, `mouse:`, or `launcher:` action valid as a fire-once action. All D-pad bases
are `repeat:android:key:*` and have no `_long` (omitted = unmapped).

---

## 4. Profiles, player LEDs, lightbar, and switch rumble

### 4.1 Profile switching

- Starting profile is P1 when a session/mapper is created; profile switching happens on the
  press edge of a control mapped to `profile:next`, `profile:prev`, or `profile:1..5` [SOURCE:
  `src/mapper.rs:870,1029-1031`; `OmegaConfig.md` §6.1].
- `profile:next` and `profile:prev` wrap modulo the active `profiles` count. `profile:N` is
  one-based; selecting `N` outside `1..=profiles` logs a warning and does nothing. Selecting the
  already-active profile is a no-op (no LED rewrite, no rumble) [SOURCE:
  `src/mapper.rs:908-919,969-991`; `docs/MAPPING.md:487-491`; CONTRACT.md:438,449-451].
- In this file `ps = "profile:next"` in all three profiles, so PS cycles P1 -> P2 -> P3 -> P1.
  `ps_long` is profile-specific: `bridge:stop-all` (P1), `bridge:lightbar 0 120 255` (P2),
  `bridge:lightbar 150 70 240` (P3).

### 4.2 Player LED masks

On a profile switch the player-indicator mask is `PROFILE_PLAYER_LEDS[active]` (index clamped to
`min(active, profile_count - 1)`), and the lightbar RGB is emitted together with it
[SOURCE: `src/mapper.rs:25-29,921-935`; `docs/MAPPING.md:644-657`; `OmegaConfig.md` §6.2-6.3]:

| Profile | LED mask | Pattern |
|---|---|---|
| P1 | `0x04` | Center dot |
| P2 | `0x0A` | Inner pair |
| P3 | `0x1B` | Outer four |
| P4 | `0x1F` | All five |
| P5 | `0x15` | Alternating `x-x-x` |

The Android bridge reproduces the same masks and lightbar colors, outputting them via the bridge
force commands (`player-leds <mask>`, `lightbar <r> <g> <b>` — the concrete encoding is an
implementation choice consistent with CONTRACT's force state) [SOURCE: CONTRACT.md:449-451,
232-233; `OmegaLinuxIO.md` §4.1, §6; force-command encoding INFERENCE].

### 4.3 Per-profile lightbar

The active lightbar is `profile_lightbar[active]` if present, otherwise `[lightbar]` (`r`, `g`,
`b`; default orange `[255,140,0]`) [SOURCE: `src/mapper.rs:929-935`; `docs/MAPPING.md:653-666`;
CONTRACT.md:450]. In `profiles/android.toml`:

| Profile | Lightbar RGB |
|---|---|
| P1 | `[255, 140, 0]` (orange) |
| P2 | `[0, 120, 255]` (blue) |
| P3 | `[150, 70, 240]` (purple) |

Fallback if a profile index has no `profile_lightbar` entry is `[255, 140, 0]` from
`[lightbar]` [SOURCE: profiles/android.toml:20,143-146; `docs/MAPPING.md:656`].

### 4.4 Rumble on profile switch

`[rumble] on_profile_switch` defaults to `false`. When `true`, every actual profile change adds a
rumble pulse with `left=0`, `right=96`, `ms=60` (in bridge grammar:
`rumble 0 96 60`); same-profile and out-of-range selections do not fire it [SOURCE:
CONTRACT.md:449-451; `src/mapper.rs:984-991,1143-1152`; `docs/MAPPING.md:667-674`;
`OmegaConfig.md` §6.4]. `profiles/android.toml` sets `on_profile_switch = true`.

---

## 5. Touchpad, stick mouse, scroll, and gyro math

`[touchpad]`, `[stick_mouse]`, `[scroll]`, and `[gyro]` are parsed and validated against the
omegaG Linux defaults shown in §2.3 [SOURCE: CONTRACT.md:452-458]. The Android bridge implements
the same math as omegaG's Linux mapper; the algorithm below is sourced from
`OmegaTouchpadMath.md` (read-only recon of `src/mapper.rs:1236-1475`) [SOURCE:
`OmegaTouchpadMath.md` §1-§4; CONTRACT.md:452-458].

### 5.1 Touchpad cursor (`[touchpad]`, enabled=true, sensitivity=1.0, acceleration=true)

- **Coordinates**: raw DualSense touchpad space X `0..1919` (left to right), Y `0..1079` (top to
  bottom); mapper uses raw integer deltas directly in pad units, no normalization [SOURCE:
  `OmegaTouchpadMath.md` §1.1; `src/mapper.rs:1303-1375`].
- **Slot tracking**: tracks two MT slots; prefers the previously tracked slot while it is active,
  otherwise the lowest-index active slot. When no contact is active, or the selected slot
  changes, state resets. The first frame of a contact only records the baseline position — no
  motion is emitted [SOURCE: `OmegaTouchpadMath.md` §1.2; `src/mapper.rs:1314-1326,1373-1375`].
- **Click suppression**: a physical touchpad click frame sets `touch_suppression_frames = 3`; each
  non-click frame decrements it (saturating). Motion is computed only when the counter is `0`,
  so the press frame and the next two frames (3 processed frames total) suppress cursor motion.
  While suppressed, `prev_touch` and `touch_last` still update, so resumption does not include
  the swallowed displacement [SOURCE: `OmegaTouchpadMath.md` §1.3; `src/mapper.rs:1309-1313,
  1336-1338`]. CONTRACT §2 phrases this as "click suppression 2 frames"; reading that as the two
  frames *after* the press frame matches omegaG's 3 processed frames (press + next 2), while a
  literal total-of-2 interpretation would differ by one frame — the Android bridge should match
  omegaG's counter (`3` on the click frame, motion resumes on the 4th processed frame) or the
  contract wording should be clarified [SOURCE: CONTRACT.md:454; `OmegaTouchpadMath.md` §1.3;
  resolution INFERENCE].
- **Accelerated path** (`acceleration = true`):
  1. `dt = now - touch_last` in seconds; if `dt > 0`:
     - `distance = hypot(raw_dx, raw_dy)` (f64);
     - `speed = distance / dt` in raw pad units/second;
     - fixed EMA: `touch_speed = speed` if it was `0.0`, else `0.5 * speed + 0.5 * touch_speed`.
  2. `t = clamp((touch_speed - 300.0) / (4000.0 - 300.0), 0.0, 1.0)`;
     `smoothstep = t * t * (3.0 - 2.0 * t)`;
     `gain = sensitivity * (0.35 + 1.25 * smoothstep)` — i.e. `0.35x..1.60x` sensitivity over
     `300..4000` raw units/s.
  3. `touch_accel_x += raw_dx * gain`, `touch_accel_y += raw_dy * gain` (f64 accumulators).
  4. `dx = trunc(touch_accel_x)`, `dy = trunc(touch_accel_y)` (truncate toward zero); subtract
     the emitted whole pixels from the accumulators so fractional remainders carry forward.
  5. Emit only if `dx != 0 || dy != 0` [SOURCE: `OmegaTouchpadMath.md` §1.4-1.5;
     `src/mapper.rs:1293-1298,1342-1362`; `docs/MAPPING.md:688`].
- **Unaccelerated path** (`acceleration = false`): linear
  `dx = trunc(raw_dx * sensitivity)`, `dy = trunc(raw_dy * sensitivity)` toward zero, with no
  fractional accumulator [SOURCE: `OmegaTouchpadMath.md` §1.4; `src/mapper.rs:1363-1368`;
  `docs/MAPPING.md:690`].

`OmegaTouchpadMath.md` §5 lists the APK bridge checklist for reproducing this exact behavior;
this profile sets the Linux defaults (`enabled = true`, `sensitivity = 1.0`,
`acceleration = true`) [SOURCE: profiles/android.toml:151-154; CONTRACT.md:452-455].

### 5.2 Left stick cursor (`[stick_mouse]`, enabled=true, sensitivity=7.0, dead_zone=6)

- Per-axis dead zone: `raw_dx = lx - 128`, `raw_dy = ly - 128`; each axis with
  `abs(raw) < dead_zone` is zeroed (`abs == dead_zone` passes). With default `6`, raw values
  123..133 are zeroed. If both axes are zero, the fractional accumulators reset to 0 [SOURCE:
  `OmegaTouchpadMath.md` §2; `src/mapper.rs:1399-1411`; `docs/MAPPING.md:705`].
- Normalize: `nx = clamp(raw_dx / 127.0, -1, 1)`, `ny = clamp(raw_dy / 127.0, -1, 1)`.
- Curve: `curve(n) = sign(n) * |n|^1.7` (preserves sign; exponent 1.7).
- Accumulate `stick_acc_x += curve(nx) * sensitivity`, likewise Y (`f32` accumulators).
- Emit `dx = trunc(stick_acc_x)`, `dy = trunc(stick_acc_y)` toward zero; subtract emitted whole
  pixels and carry the remainder. Default sensitivity 7.0 gives max nominal 7 px/frame at full
  deflection [SOURCE: `OmegaTouchpadMath.md` §2, §5; `src/mapper.rs:1378-1425`;
  `docs/MAPPING.md:699-714`].

### 5.3 Right stick scroll (`[scroll]`, dead_zone=20, sensitivity=1.0, horizontal=true)

- Per-axis dead zone: `dx = rx - 128`, `dy = ry - 128`; an axis with `abs(delta) < dead_zone`
  is ignored (`abs == dead_zone` passes). If `horizontal = false`, `dx` is zeroed [SOURCE:
  `OmegaTouchpadMath.md` §3; `src/mapper.rs:1238-1250`; `docs/MAPPING.md:716-731`].
- If both deltas are zero, reset `last_scroll_at` and return.
- `max_deflection = min(max(|dx|, |dy|) / 127.0, 1.0)`;
  `interval_ms = 200 - floor(170 * max_deflection)` (range 30..200 ms). A new scroll fires only
  when elapsed time since the last emitted scroll is `>= interval_ms` (at full deflection 30 ms;
  at the default dead-zone edge about `200 - floor(170*20/127) = 174 ms`) [SOURCE:
  `OmegaTouchpadMath.md` §3; `src/mapper.rs:177-179,1252-1260`; `docs/MAPPING.md:724`].
- Amounts use a standard wheel delta of **120**:
  - `vertical = trunc(clamp(dy / -127.0, -1, 1) * sensitivity * 120.0)` — **inverted Y**
    (stick up -> positive/wheel up);
  - `horizontal = trunc(clamp(dx / 127.0, -1, 1) * sensitivity * 120.0)` — right -> positive.
  - Emit only if at least one amount is non-zero, and update `last_scroll_at` [SOURCE:
    `OmegaTouchpadMath.md` §3; `src/mapper.rs:1261-1281`; `docs/MAPPING.md:720-724`].

### 5.4 Gyro cursor (`[gyro]`, enabled=false, sensitivity=12.0, dead_zone=1.5, activate="", invert_x=false, invert_y=false)

- **Units/axes**: calibrated angular velocity in degrees/second `[pitch, yaw, roll]` [SOURCE:
  `OmegaTouchpadMath.md` §4.1].
- **Active condition**: `enabled` && gyro present && at least one of pitch/yaw has
  `|axis| >= dead_zone` (equal passes; zero never) && (`activate == ""` or the named control is
  held). An unknown `activate` name warns and behaves always active [SOURCE:
  `OmegaTouchpadMath.md` §4.2; `src/mapper.rs:1427-1438`; `docs/MAPPING.md:739-745`].
- **Reset / baseline**: when inactive (or gyro missing), `gyro_last` and both fractional
  accumulators reset. The first active frame only stores the timestamp (`gyro_last = now`) and
  emits no motion; subsequent frames integrate `dt = now - previous` [SOURCE:
  `OmegaTouchpadMath.md` §4.3; `src/mapper.rs:1439-1449`].
- **Per-axis dead zone**: `yaw_eff = 0` if `|yaw| < dead_zone`, else `yaw`;
  `pitch_eff = 0` if `|pitch| < dead_zone`, else `pitch`. `roll` is always ignored.
- **Integration and signs**:
  - `sign_x = if invert_x { +1.0 } else { -1.0 }` (default `invert_x=false` => `-1`, so negative
    physical yaw turns right);
  - `sign_y = if invert_y { -1.0 } else { +1.0 }` (default `invert_y=false` => `+1`, positive
    pitch moves down);
  - `gyro_acc_x += yaw_eff * dt * sensitivity * sign_x`;
  - `gyro_acc_y += pitch_eff * dt * sensitivity * sign_y` (`f64`);
  - `dx = trunc(gyro_acc_x)`, `dy = trunc(gyro_acc_y)` toward zero; subtract whole pixels and
    carry fractional remainder; emit only when `dx != 0 || dy != 0` [SOURCE:
    `OmegaTouchpadMath.md` §4.3-4.4; `src/mapper.rs:1440-1475`; `docs/MAPPING.md:733-755`].

`profiles/android.toml` ships `[gyro] enabled = false` [SOURCE: profiles/android.toml:166-172].
Because the andypip vanilla ROM reports `hw.gyroscope=no` and `hw.accelerometer=no`, gyro cursor
input must come from the bridge motion source [SOURCE: CONTRACT.md:30-31,498-499].

---

## 6. Action grammar for the Android profile

Resolution order for a mapping value: `""` is unmapped; explicit prefixes are resolved
[SOURCE: CONTRACT.md:427-445]. Every value in `profiles/android.toml` is one of the forms below.
`tools/profile-check.mjs` accepts explicit prefixes only; bare Android aliases/combos are not
accepted. CONTRACT's resolution-order sentence mentions "bare Android aliases" but defines no
alias strings anywhere in §2, so this is a contract gap: implementers should not guess aliases,
and the checker rejects bare tokens with `E_ACTION` until CONTRACT defines them [SOURCE:
CONTRACT.md:427-445; checker behavior MEASURED].

### 6.1 Android input and intents

| Form | Semantics / validation | Source |
|---|---|---|
| `android:key:<name>` | Maps a key name to a keycode; emits `input keyevent <keycode>`. Names and keycodes below. | CONTRACT.md:428-431 |
| `android:keycode:<0..360>` | Numeric Android keycode in `0..360`; emits `input keyevent <code>`. | CONTRACT.md:431 |
| `android:text:<literal>` | Literal non-empty text; emits `input text <escaped>`; spaces become `%s`. | CONTRACT.md:432 |
| `android:tap:<x>,<y>` | Tap at integer coordinates `x,y` in `0..100000`; `input tap x y`. | CONTRACT.md:433; checker range unified with host/Kotlin `0..100000` |
| `android:swipe:<x1>,<y1>,<x2>,<y2>,<ms>` | Swipe from `(x1,y1)` to `(x2,y2)` over `ms`; coordinates `0..100000`, `ms` `1..60000`; `input swipe x1 y1 x2 y2 ms`. | CONTRACT.md:433; checker/host/Kotlin ranges unified (`0..100000` coordinates, `1..60000` ms) |
| `android:am:start -n <pkg>/<activity>` | Start an explicit activity; tokens must match `^[A-Za-z0-9_.$-]+$`; note `$` is in the allowlist, so the executor must shell-quote tokens (`--resolve` does). | CONTRACT.md:434-435; checker MEASURED |
| `android:am:broadcast <action>` | Broadcast an action; action token must match `^[A-Za-z0-9_.$-]+$`. | CONTRACT.md:434-435 |

**Key name -> keycode map** [SOURCE: CONTRACT.md:428-431]:

| Name | Keycode | Name | Keycode |
|---|---:|---|---:|
| `back` | 4 | `home` | 3 |
| `recents` | 187 | `app-switch` | 187 |
| `enter` | 66 | `escape` | 111 |
| `del` | 67 | `tab` | 61 |
| `space` | 62 | `up` | 19 |
| `down` | 20 | `left` | 21 |
| `right` | 22 | `volume-up` | 24 |
| `volume-down` | 25 | `volume-mute` | 164 |
| `power` | 26 | `menu` | 82 |
| `search` | 84 | `media-play` | 126 |
| `media-next` | 87 | `media-prev` | 85 |
| `media-pause` | 127 | | |

### 6.2 Bridge and rumble actions

- `bridge:<command>` forwards the remainder as a bridge command in the strict bridge command
  grammar (ASCII lowercase keywords, decimal integers, space/tab-separated tokens, entire line
  must match; invalid commands return `{ok:false, code, message}` with code in
  `E_EMPTY|E_SYNTAX|E_UNKNOWN|E_RANGE|E_ARGUMENT`) [SOURCE: CONTRACT.md:219-240,436]. The Android
  profile exposes the bridge command forms:

```text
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
mic toggle
mic mute
mic unmute
stop-all
```

[SOURCE: CONTRACT.md:223-240,436; `mic` added by the integration slice: strict grammar in host
`tools/dualsense-bridge/src/commands.mjs` and Android `CommandParser`]

- `mic toggle|mute|unmute` toggles/sets the output mic mute state: `power_save_control` bit4
  (`0x10` mic mute), `mic_volume` (`0` when muted, `64` when unmuted), valid-flag
  `valid_flag1` bit1 (`0x02` power-save enable) and `valid_flag0` bit6 (`0x40` mic-volume
  enable). The command interpretation has `kind: "mic"` with `muted` state (and `mic_volume`)
  in `detail`; the force view exposes `mic: {muted, mic_volume, power_save_control}`.
  [MEASURED: JS/Kotlin tests for `mic` commands]

- Bridge command semantics: `rumble` drives `motor_left`/`motor_right` (strong/weak);
  `trigger` applies DualSense adaptive-trigger effect blocks; `lightbar` sets RGB;
  `player-leds` sets the 5-dot mask; `haptic-power` sets level 0..7; `audio` selects the path
  and levels; `stop-all` clears motors and trigger blocks while preserving lightbar/audio
  [SOURCE: CONTRACT.md:257-264].
- `rumble:<left>,<right>,<ms>` is the omegaG-compatible shorthand (`0..255` motors,
  `ms` `0..65535`) converted to the bridge `rumble` command [SOURCE: CONTRACT.md:437,
  224-225,241]. [SOURCE nuance] The bridge grammar's `rumble` form requires
  `duration_ms` `1..65535` (CONTRACT.md:224), while the shorthand's `ms` range is stated as
  `0..65535` (CONTRACT.md:437); the checker accepts `ms = 0` and the `--resolve` dry-run maps
  `rumble:<l>,<r>,0` to the valid bridge command `rumble stop` (zero duration = stop motors)
  [checker behavior MEASURED; mapping convention INFERENCE].
- Examples used in `profiles/android.toml`: `bridge:trigger r2 feedback 512 4`,
  `bridge:trigger r2 off`, `bridge:trigger l2 feedback 1023 5`,
  `bridge:trigger l2 vibration 1023 6 80`, `bridge:trigger l2 weapon 0 9 6`,
  `bridge:lightbar 0 120 255`, `bridge:audio path speaker`, `bridge:stop-all`,
  `bridge:audio path headphones`, `bridge:lightbar 150 70 240`, `rumble:0,96,60`.
  The profile action `mic:toggle` resolves to `bridge_command: "mic toggle"` (not the
  ungrammatical `"mic:toggle"`) in both the host JS resolver and Kotlin `ActionResolver`.

### 6.3 Profiles, launchers, text, pointer, and misc actions

| Form | Semantics | Source |
|---|---|---|
| `profile:next`, `profile:prev`, `profile:1..5` | Switch active profile (one-based `N`; wrapping next/prev among `profiles`). | CONTRACT.md:438,449 |
| `launcher:<name>` | Look up `[launchers.<name>]`; requires non-empty, single-line `text`; emits text and, when `enter = true`, Enter after 16 ms. omegaG ships a built-in `godspeed` (`"\| godspeed"` + Enter), and `profiles/android.toml` declares `[launchers.godspeed]` explicitly; the Android checker requires the explicit table (no implicit builtin fallback). | CONTRACT.md:439; `src/config.rs:157-163,543-550`; `packaging/linux/config.toml:110-112`; checker MEASURED |
| `text:<literal>` | Literal text, no Enter (omegaG-compatible). | CONTRACT.md:440; `docs/MAPPING.md:346-354` |
| `line:<literal>` | Literal text followed by Enter (16 ms then Enter; omegaG `line:`). | CONTRACT.md:440; `docs/MAPPING.md:356-364` |
| `mouse:left\|right\|middle` | Mouse button click (down+up immediately). | CONTRACT.md:441; `docs/MAPPING.md:466-473` |
| `hold:mouse:left\|right\|middle` | Hold mouse button on press, release on release. | CONTRACT.md:441; `docs/MAPPING.md:366-376` |
| `repeat:<android action>` | Repeating Android action: two-frame confirmation, first repeat at 300 ms from press, then every 100 ms while held; `_long` is ignored (checker `--resolve` returns `long: null` when base is `repeat:`/`hold:`). Checker requires the inner action to resolve to an Android action (`android:*`, bare key, `text:`, `line:`, or `launcher:`) and forbids `repeat:` as a `_long` action. | CONTRACT.md:442,446-448; `src/mapper.rs:173-174,172-221` |
| `seq:<action> <action> ...` | Sequence of 2+ whitespace-separated actions; each element is one whitespace-free action token (e.g. `seq:android:key:up android:key:down`); nested `seq:` is rejected. Actions whose syntax contains spaces (e.g. `android:am:start -n ...`, `bridge:` with arguments) cannot appear as `seq:` elements under the strict whitespace-token grammar. | CONTRACT.md:443; checker behavior MEASURED |
| `macro:<steps>` | Steps: `+<key>` (down), `-<key>` (up), `~<ms 0..5000>` (wait), `"<text>"` (text, only `\"` and `\\` escapes). Checker `<key>` resolves like the runtimes: canonical Android key name, macro alias (`return`, `esc`, `delete`, `backspace`, `contextmenu`, `apps`, `ctrl`, `control`, `shift`, `alt`, `super`, `meta`, `win`), or single ASCII letter/digit (case-insensitive). | CONTRACT.md:444; `docs/MAPPING.md:310-331`; `OmegaMapper.md` §5 |
| `mic:toggle` | Toggle bridge audio input mute; resolves to `bridge_command: "mic toggle"` (strict bridge grammar) in JS and Kotlin. | CONTRACT.md:445; checker/JS/Kotlin MEASURED |

### 6.4 Forbidden / unsupported omegaG actions

The Android action grammar replaces PC key injection and deliberately does not accept these
omegaG forms (mappings using them are not valid Android profile actions) [SOURCE:
CONTRACT.md:427-445; profiles/android.toml:11-12; `docs/MAPPING.md:228-290`]:

- `exec:`, `sh:`, `hypr:`, `tmux:`, `workspace:`;
- tmux/Claude-style bare action names (e.g. `next-window`, `new-window -c ~`,
  `kill-window`, `chat:cycleMode`);
- bare PC key combos/sequences (e.g. `ctrl+shift+b`, `enter`, `super+space`);
- PC-only keyboard grammar variants not listed in §6.1-§6.3 (e.g. `hold:<combo>`,
  `repeat:<combo>` with PC keys).

There is no shell/exec action in this profile; Android input commands are constructed from the
allowlisted grammar only (see §8).

---

## 7. Full Android button mappings (P1, P2, P3)

Source: `profiles/android.toml` lines 23-59 (P1 `[buttons]`), 62-98 (P2 `[profile_1]`), and
101-137 (P3 `[profile_2]`). An em dash `—` in the Long column means the `_long` key is omitted in
the file (empty string -> unmapped). All 21 base controls are present in every profile table.

### 7.1 P1 — `[buttons]` (Android / rosebutton bridge)

Role: default Android navigation and force bridge control: Android keys on face/shoulders,
adaptive trigger effects on L2/R2 (feedback on press, full-pull weapon, long-press vibration),
`launcher:godspeed` on Triangle-long/L3-long/Options, swipe/tap on Share, `profile:next` on PS
with `bridge:stop-all` on PS-long, touchpad click = `mouse:left`, Mute = `mic:toggle`, repeating
D-pad arrows, and `rumble:0,96,60` on R3-long, `bridge:lightbar 0 120 255` on Options-long
[SOURCE: profiles/android.toml:22-59].

| Control | Base action | Long action (`_long`) |
|---|---|---|
| `cross` | `android:key:enter` | `bridge:trigger r2 feedback 512 4` |
| `circle` | `android:key:back` | `bridge:trigger r2 off` |
| `square` | `android:key:recents` | `android:key:home` |
| `triangle` | `android:key:search` | `launcher:godspeed` |
| `l1` | `android:key:volume-down` | `android:key:volume-mute` |
| `r1` | `android:key:volume-up` | `android:key:menu` |
| `l2` | `bridge:trigger l2 feedback 1023 5` | `bridge:trigger l2 vibration 1023 6 80` |
| `l2_full` | `bridge:trigger l2 weapon 0 9 6` | — |
| `r2` | `bridge:trigger r2 feedback 1023 5` | `bridge:trigger r2 vibration 1023 6 80` |
| `r2_full` | `bridge:trigger r2 weapon 0 9 6` | — |
| `l3` | `android:key:home` | `launcher:godspeed` |
| `r3` | `android:key:app-switch` | `rumble:0,96,60` |
| `share` | `android:swipe:540,1500,540,600,250` | `android:tap:540,960` |
| `options` | `launcher:godspeed` | `bridge:lightbar 0 120 255` |
| `ps` | `profile:next` | `bridge:stop-all` |
| `touchpad` | `mouse:left` | `android:key:back` |
| `mute` | `mic:toggle` | `bridge:audio path speaker` |
| `dpad_up` | `repeat:android:key:up` | — |
| `dpad_down` | `repeat:android:key:down` | — |
| `dpad_left` | `repeat:android:key:left` | — |
| `dpad_right` | `repeat:android:key:right` | — |

### 7.2 P2 — `[profile_1]` (media playback and volume)

Role: media transport and volume controls: face/shoulder buttons map to media play/pause,
next/prev, volume up/down/mute; L2/R2 are page-up/page-down style swipes; L2/R2-long search;
L2-full/R2-full prev/next; R3-long switches audio path to headphones; Options-long and
Mute-long switch audio path to speaker; PS `profile:next` with `bridge:lightbar 0 120 255`
long; touchpad click left with back-long; repeating D-pad arrows [SOURCE:
profiles/android.toml:61-98].

| Control | Base action | Long action (`_long`) |
|---|---|---|
| `cross` | `android:key:media-play` | `android:key:media-pause` |
| `circle` | `android:key:media-next` | `android:key:media-prev` |
| `square` | `android:key:volume-down` | `android:key:volume-mute` |
| `triangle` | `android:key:volume-up` | `android:key:media-play` |
| `l1` | `android:key:media-prev` | `android:key:volume-mute` |
| `r1` | `android:key:media-next` | `android:key:volume-mute` |
| `l2` | `android:swipe:540,1500,540,600,250` | `android:key:search` |
| `l2_full` | `android:key:media-prev` | — |
| `r2` | `android:swipe:540,600,540,1500,250` | `android:key:search` |
| `r2_full` | `android:key:media-next` | — |
| `l3` | `android:key:volume-mute` | `launcher:godspeed` |
| `r3` | `android:key:media-play` | `bridge:audio path headphones` |
| `share` | `android:key:media-prev` | `android:key:volume-down` |
| `options` | `android:key:media-next` | `bridge:audio path speaker` |
| `ps` | `profile:next` | `bridge:lightbar 0 120 255` |
| `touchpad` | `mouse:left` | `android:key:back` |
| `mute` | `mic:toggle` | `bridge:audio path speaker` |
| `dpad_up` | `repeat:android:key:up` | — |
| `dpad_down` | `repeat:android:key:down` | — |
| `dpad_left` | `repeat:android:key:left` | — |
| `dpad_right` | `repeat:android:key:right` | — |

### 7.3 P3 — `[profile_2]` (text entry, pointer and system shortcuts)

Role: text entry, pointer, and system shortcuts: Enter/Space/Del/Escape/Tab keys, literal
`text:hello` and `line:ok` on Square/Square-long, mouse buttons and `hold:mouse:left` on
trigger full-pull, launcher `godspeed` on Triangle-long/Options, `android:am:start` Settings on
L3-long, `android:am:broadcast dev.rosebutton.apk.PROFILE` on R3-long, tap on Share-long,
`android:key:menu` on Options-long, `bridge:lightbar 150 70 240` on PS-long, touchpad click
left with back-long, `mic:toggle` with volume-mute long, repeating D-pad arrows [SOURCE:
profiles/android.toml:100-137].

| Control | Base action | Long action (`_long`) |
|---|---|---|
| `cross` | `android:key:enter` | `android:key:space` |
| `circle` | `android:key:del` | `android:key:escape` |
| `square` | `text:hello` | `line:ok` |
| `triangle` | `android:key:search` | `launcher:godspeed` |
| `l1` | `android:key:tab` | `android:key:escape` |
| `r1` | `android:key:space` | `android:key:enter` |
| `l2` | `android:key:volume-down` | `mouse:right` |
| `l2_full` | `hold:mouse:left` | — |
| `r2` | `mouse:left` | `mouse:middle` |
| `r2_full` | `android:key:enter` | — |
| `l3` | `android:key:home` | `android:am:start -n com.android.settings/.Settings` |
| `r3` | `android:key:recents` | `android:am:broadcast dev.rosebutton.apk.PROFILE` |
| `share` | `android:key:tab` | `android:tap:540,960` |
| `options` | `launcher:godspeed` | `android:key:menu` |
| `ps` | `profile:next` | `bridge:lightbar 150 70 240` |
| `touchpad` | `mouse:left` | `android:key:back` |
| `mute` | `mic:toggle` | `android:key:volume-mute` |
| `dpad_up` | `repeat:android:key:up` | — |
| `dpad_down` | `repeat:android:key:down` | — |
| `dpad_left` | `repeat:android:key:left` | — |
| `dpad_right` | `repeat:android:key:right` | — |

### 7.4 Mapping completeness check

All 21 base controls appear in P1, P2, and P3; 15 `_long` keys are set in each profile, and the
6 omitted `_long` keys per profile are `l2_full_long`, `r2_full_long`, `dpad_up_long`,
`dpad_down_long`, `dpad_left_long`, and `dpad_right_long` [SOURCE: profiles/android.toml:23-137;
MEASURED parity check in §10].

---

## 8. Android command execution notes

### 8.1 Resolved action JSON

`press(control, event, durationMs)` / `POST /press` returns resolved action JSON. Contract
shape [SOURCE: CONTRACT.md:400,407,460-473]:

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

Field semantics [SOURCE: CONTRACT.md:460-473]:

- `android_command` — exact Android shell command to run via `su -c` (or to return/log when `su`
  is unavailable). Examples from the grammar:
  `input keyevent 66`, `input text hello%sworld` (spaces become `%s`), `input tap x y`,
  `input swipe x1 y1 x2 y2 ms`, `am start -n <pkg>/<activity>`, `am broadcast -a <action>`
  (the optional `--resolve` dry-run in `tools/profile-check.mjs` emits `am broadcast -a`).
- `bridge_command` — bridge command string for `bridge:` and `rumble:` actions (e.g.
  `trigger r2 feedback 512 4`, `lightbar 0 120 255`, `rumble 0 96 60`).
- `pointer` — `{dx, dy, button?, wheel?}` for `mouse:` / `hold:mouse:` / touchpad / stick /
  scroll / gyro pointer actions.
- Profile actions (`profile:next|prev|N`) update the bridge's active profile state and trigger
  the associated LED/lightbar/rumble behavior (§4) rather than producing an Android command
  [SOURCE: CONTRACT.md:438,449-451].

### 8.2 Execution path

- The APK executes resolved `android_command` via `su -c` when `su` is available; otherwise it
  returns/logs the resolved command [SOURCE: CONTRACT.md:408-411,471-472,500-501]. On the
  andypip vanilla ROM, the owner app uid has prompt-free `su` (Magisk allow policy for
  `10000..19999`, SELinux permissive), so resolved actions can run `su -c 'input keyevent ...'`
  [SOURCE: `AndypipBridge.md` §6.1; CONTRACT.md:500-501].
- `bridge_command` values are delivered to the native bridge / its loopback HTTP `/command`
  endpoint (and host bridge `POST /command`), which parses the strict command grammar and builds
  DualSense output frames [SOURCE: CONTRACT.md:219-264,403-407,320].
- Input path note: hardware `UsbManager` HID support and the host loopback transport supply
  frames/commands in the emulator setup (`hw.gyroscope=no`, `hw.accelerometer=no`); the bridge
  is the component source [SOURCE: CONTRACT.md:408-412,490-501].

### 8.3 Shell safety

The action grammar emits only allowlisted tokens: key names from the fixed table or numeric
keycodes `0..360`, integer coordinates/durations, `am` tokens validated against
`^[A-Za-z0-9_.$-]+$` (no characters outside the allowlist; `$` is shell-special and must be
quoted by the executor), and enumerated literals (`l2|r2`, trigger effect
names, audio paths) [SOURCE: CONTRACT.md:223-240,428-445]. There is no `exec:`, `sh:`, `hypr:`,
`tmux:`, or arbitrary shell/exec action in the Android profile (§6.4), so no raw shell string or
untrusted argument is passed to the shell beyond the validated/constructed command tokens
[SOURCE: profiles/android.toml:11-12; CONTRACT.md:427-445].

Literal-text actions (`android:text:`, `text:`, `line:`, and launcher `text`) intentionally carry
arbitrary literal text (CONTRACT requires non-empty text and maps spaces to `%s`; the checker
additionally rejects `\r`, `\n`, and NUL, i.e. single-line) [SOURCE: CONTRACT.md:432,439-440;
checker MEASURED]. The execution layer must shell-quote that literal argument when constructing
a `su -c` command line; the checker's optional `--resolve` dry-run single-quotes text arguments
that contain shell-special characters (and leaves simple `hello%sworld` unquoted) [SOURCE:
checker `shellQuoteArg`; MEASURED in `profiles/test/profile-check.test.mjs`]. The same POSIX
quoting must be applied by the Android executor to `macro:"..."` text steps, `repeat:`/`seq:`
inner text actions, launcher `text` (its Enter key event is `input keyevent 66`, no text
argument), and all `android:am:` tokens: CONTRACT's `am` allowlist `^[A-Za-z0-9_.$-]+$` includes
`$`, so `--resolve` also shell-quotes `$`-bearing package/activity/action tokens (e.g.
`com.$HOME` → `'com.$HOME'`); `am` tokens without shell-special characters stay unquoted
[MEASURED in `profiles/test/profile-check.test.mjs`].

- Adaptive-trigger mappings in P1 (`l2`/`r2` feedback, `l2_full`/`r2_full` weapon, `l2_long`/
  `r2_long` vibration) write persistent trigger effect blocks into the bridge's accumulated
  output state [SOURCE: CONTRACT.md:257-264]. Because the profile schema has only press actions,
  these effects latch: in P1, `circle_long` clears R2 only (`bridge:trigger r2 off`) and
  `ps_long` clears both sides plus force flags (`bridge:stop-all`); L2 effects therefore persist
  until P1 `ps_long` or an external bridge `trigger l2 off`/`stop-all`. P2/P3 repurpose both
  long presses (`circle_long` is media-prev/escape, `ps_long` is lightbar), so latched effects
  persist across profile switches until cleared in P1 or externally; this is documented in the
  `profiles/android.toml` header comment [INFERENCE from CONTRACT trigger-block semantics +
  profile mappings].

---

## 9. Differences and limits vs omegaG

| Area | omegaG (ds4cc) | Android profile in `profiles/android.toml` |
|---|---|---|
| Action grammar | PC key injection (`uinput`/`SendInput`), tmux/Claude detection, Hyprland workspace, `exec:`/`sh:`/`hypr:`/`tmux:`, bare PC combos | Android-specific `android:*`, `bridge:*`, `rumble:`, `profile:`, `launcher:`, `text:`, `line:`, `mouse:`, `hold:mouse:`, `repeat:`, `seq:`, `macro:`, `mic:toggle`; PC/tmux/Claude/Hyprland/workspace/exec/sh and bare combos are unsupported [SOURCE: CONTRACT.md:427-445; profiles/android.toml:11-12] |
| Profile fallback | Present `[profile_N]` inherits missing keys from omegaG `classic()`; absent tables resolve `classic()`; `[buttons]` inherits P1 default (`omp` on Linux / `classic` elsewhere) | Present profile tables are self-contained for Android (no classic fallback); checker requires `[buttons]` and `[profile_1]`..`[profile_{N-1}]` tables, accepts sparse tables with defaults (`ps=profile:next`, others unmapped) and `W_SPARSE_TABLE`; unknown button keys are rejected (`E_BUTTON`); inactive `[profile_N]` tables beyond `profiles` get `W_PROFILE_INACTIVE` [SOURCE: profiles/android.toml:5; CONTRACT.md:414-425; `docs/MAPPING.md:614-626`; `src/config.rs:348-366`; checker MEASURED] |
| LEDs / lightbar / switch rumble | Player LED masks, per-profile `profile_lightbar` with `[lightbar]` fallback, switch rumble `0/96/60` when `on_profile_switch = true` (Linux) | Same behavior/masks/colors/rumble, emitted through bridge force commands (`player-leds`, `lightbar`, `rumble 0 96 60`) [SOURCE: CONTRACT.md:449-451; `OmegaConfig.md` §6.2-6.4] |
| Gyro source | Linux evdev motion node; gyro ignored/unsupported on Windows | Same integration math, but requires the bridge motion source; andypip vanilla ROM has `hw.gyroscope=no`, `hw.accelerometer=no` [SOURCE: CONTRACT.md:30-31,452-458,498-499; `OmegaTouchpadMath.md` §4] |
| Touchpad click vs cursor | Physical `touchpad` control mapping is separate from pointer motion; click suppresses motion for press frame + 2 frames; empty mapping falls back to left click while cursor enabled | `touchpad` control key maps the physical click (here `mouse:left` + `touchpad_long = android:key:back`); `[touchpad]` controls cursor motion; click suppression applies to cursor motion [SOURCE: CONTRACT.md:452-458; `docs/MAPPING.md:64,680-697`; `OmegaTouchpadMath.md` §1.3] |
| Rumble duration range nuance | `rumble:<left>,<right>,<ms>` accepts non-negative ms; Linux kernel caps at 65535 | Android shorthand `rumble:` allows `ms 0..65535` (CONTRACT.md:437), while the bridge `rumble` grammar requires `duration_ms 1..65535` (CONTRACT.md:224) [SOURCE nuance; INFERENCE on `ms=0` mapping] |
| Profile base + `_long` nuance | omegaG source drops a `profile:` base when wrapped in `Long` on release (`OmegaMapper.md` §3.2/§4.2) | CONTRACT §2 norm: short action fires on release before `long_press_ms`; all three profiles set `ps_long` [SOURCE: CONTRACT.md:446-448; `OmegaMapper.md` §3.2/§4.2] |

### 9.1 Checker tool contract

The profiles slice provides `tools/profile-check.mjs` for validating a profile file
[SOURCE: CONTRACT.md:52-54; profiles slice checker contract]:

```sh
node tools/profile-check.mjs profiles/android.toml --json
node tools/profile-check.mjs profiles/android.toml --resolve cross --profile 1 --json
```

- Output is a JSON summary `{ok, profiles, tables, buttons_per_profile, warnings}` plus
  `errors` when invalid; exit code `0` valid, `2` invalid/missing file (`E_FILE`) or CLI usage
  error (unknown option, invalid `--profile`, missing `--resolve` argument — usage errors print
  to stderr, not JSON), `1` unexpected internal error. `--json` is accepted explicitly;
  `--resolve <control>` (optional) adds a `resolution` object with `press`/`long` dry-runs
  (`action`, `android_command`, `bridge_command`, `pointer`) and `--profile N` selects P1..PN.
- Typed error codes: `E_SYNTAX`, `E_DUPLICATE`, `E_ORDER`, `E_TABLE`, `E_KEY`, `E_TYPE`,
  `E_RANGE`, `E_BUTTON`, `E_ACTION`, `E_LONGPRESS`, `E_LAUNCHER`, `E_PROFILE`, `E_FILE`;
  warnings use `W_PROFILE_INACTIVE`, `W_EMPTY_BUTTON`, `W_LONG_IGNORED`, `W_SPARSE_TABLE`.
- Strict checks enforced by the checker (round-4 parity update, aligned with host
  `profile.mjs` and Kotlin `ProfileParser`/`ActionResolver`):
  top-level `profiles` 1..5 (checker/host/Kotlin all reject out-of-range), `long_press_ms`
  **0..600000**, `profile_lightbar` arrays of three 0..255 ints with length <= `profiles`;
  required `[buttons]` and `[profile_1]`..`[profile_{N-1}]` tables; 21 base controls + 21
  optional `_long` keys per active table (42 allowed keys; unknown key -> `E_BUTTON`).
  Sparse tables are accepted in all three implementations: missing base controls default to
  unmapped, `ps` defaults to `profile:next`, and the checker emits `W_SPARSE_TABLE`; action
  grammar/ranges above including bare canonical key actions accepted, macro aliases / single
  letters / digits accepted (case-insensitive; canonical keys plus
  `contextmenu/apps/return/esc/delete/backspace/ctrl/control/shift/alt/super/meta/win`),
  leading-zero keycodes rejected, nested `seq:` rejected, and `android:am:` leading
  whitespace rejected; `profile:1..5` single digit, `android:am:` space/tab separators, bridge
  space/tab separators without newlines/NBSP; `_long` cannot be or contain
  `profile:`/`repeat:`/`hold:` recursively through `seq:` (`E_LONGPRESS`); `_long` on base
  `repeat:`/`hold:` warns `W_LONG_IGNORED`; `[lightbar]` missing fields default
  `r=255, g=140, b=0` (present fields must be 0..255); sensitivity bounds enforced identically
  in checker/host/Kotlin: `[touchpad]` sensitivity 0.05..20, `[stick_mouse]` sensitivity
  0.1..50 / dead_zone 0..127, `[scroll]` sensitivity 0.1..20 / dead_zone 0..127, `[gyro]`
  sensitivity 0.1..100 / dead_zone 0..100, `activate` empty or one of the 21 controls
  (normalized lowercase); `[launchers.<name>]` name `[A-Za-z0-9_-]+`, non-empty single-line
  text, boolean enter; unknown tables/keys rejected (`E_TABLE`/`E_KEY`); top-level keys after
  the first table rejected (`E_ORDER`); malformed/unknown table headers suppress their
  following keys to avoid cascading errors.
- Kotlin `ActionResolver` rejects CR/LF/NUL in `text:`/`launcher:`/etc. literal text, matching
  the checker's single-line rule.
- `--resolve` dry-run emits: `line:` / launcher Enter as `sleep 0.016; input keyevent 66`;
  `repeat:` emits the repeated inner command; `macro:` emits the joined commands; `all-android`
  / `all-bridge` emit `seq:`-joined commands. Shell quoting of text/am arguments is preserved
  (see §8.3); `seq:` joins all-android or all-bridge steps with `; `, while mixed seq has both
  top-level commands null and exposes per-step `steps`.
- Runtime differences kept intentionally and documented in §3: the Kotlin/host runtime ignores
  forbidden `_long` (`profile:`/`repeat:`/`hold:`) and unmaps controls with invalid `_long`,
  while the strict checker reports `E_LONGPRESS`/`E_ACTION`; missing `[profile_N]` tables are
  rejected by the checker (`E_PROFILE`) but filled as empty/default tables by the runtime.
- [MEASURED] `node tools/profile-check.mjs profiles/android.toml --json` exits `0` with
  `profiles: 3`, `buttons_per_profile: [21, 21, 21]`, `warnings: []`, and the 10 tables listed
  above. [MEASURED] `node --test profiles/test/profile-check.test.mjs` passes 20/20 tests;
  `node --test tools/dualsense-bridge/test/profile.test.mjs` passes 11/11 tests (including
  cross-implementation checker/host acceptance and `--resolve` command parity);
  `./gradlew :app:testDebugUnitTest --offline --tests '*Profile*' --tests '*ForceCommand*'`
  passes (ProfileTest 17/17, ForceCommandTest 9/9).

---

## 10. Citations and evidence index

### 10.1 Contract and profile file

| Topic | Reference |
|---|---|
| TOML subset, top-level keys, button keys, grammar, long press, profiles/LED/rumble, guidance | `CONTRACT.md` §4 (profile grammar; historical line anchors in this doc are stale) |
| Resolved action JSON | `CONTRACT.md:460-473` |
| Bridge command grammar and ranges | `CONTRACT.md:219-264` |
| Host bridge `POST /command` | `CONTRACT.md:315-324` |
| APK JS/HTTP endpoints and `su -c` execution | `CONTRACT.md:380-412` |
| andypip vanilla hardware gaps, prompt-free `su`, transport topology | `CONTRACT.md:30-31,490-501` |
| Profile file header and settings | `profiles/android.toml:1-20,139-172` |
| P1/P2/P3 mapping tables | `profiles/android.toml:22-137` |

### 10.2 omegaG sources

| Topic | Reference |
|---|---|
| `Config` top-level fields and defaults | `src/config.rs:8-41,507-539` |
| `ButtonsConfig` 42 fields / classic / omp defaults | `src/config.rs:219-340` |
| Profile classic overlay deserialization | `src/config.rs:348-366` |
| `LauncherAction`, `ColorConfig`, `ScrollConfig`, `StickMouseConfig`, `TouchpadConfig`, `RumbleConfig`, `GyroConfig` | `src/config.rs:157-203,395-486` |
| Built-in `godspeed` launcher merge | `src/config.rs:507-516,543-550` |
| `mute_mapped` scan | `src/config.rs:492-505` |
| 21 controls, conditions, `l2_full`/`r2_full` thresholds | `src/mapper.rs:225-330,296-297,1156-1164` |
| Player LED masks and lightbar selection | `src/mapper.rs:23-29,921-935` |
| Grammar resolution (`macro`, `workspace`, `text`, `line`, `hold`, `repeat`, `seq`, `exec`, `sh`, `hypr`, `tmux`, `mouse`, `rumble`, `profile`, `mic`, bare combos) | `src/mapper.rs:406-469,495-582` |
| Mapping resolution order, launchers, unknown handling | `src/mapper.rs:587-680` |
| `_long` resolution/filtering and invalid-long kill | `src/mapper.rs:691-718` |
| Profile switching / rumble on switch | `src/mapper.rs:902-991,1143-1152` |
| Long-press state machine / release | `src/mapper.rs:1018-1110` |
| Repeat timing constants and timer | `src/mapper.rs:172-221` |
| Touchpad, stick mouse, scroll, gyro math | `src/mapper.rs:1236-1475` |
| `docs/MAPPING.md` sections: controls, long press, profiles/LEDs, cursor/scroll/gyro | `docs/MAPPING.md:45-70,588-674,676-755` |
| Linux config template | `packaging/linux/config.toml:1-150` |

### 10.3 Recon notes

| Topic | Reference |
|---|---|
| omegaG config schema/defaults/fallback/long press/LED/rumble | `OmegaConfig.md` §1-§6 |
| omegaG grammar/mapper/long press/repeat/macro | `OmegaMapper.md` §1-§5 |
| omegaG touchpad/stick/scroll/gyro math | `OmegaTouchpadMath.md` §0-§5 |
| omegaG Linux IO/output/profile behavior | `OmegaLinuxIO.md` §1-§6 |
| omegaG dry-run/config parser behavior | `ShortcutTesting.md` §5-§7 |
| andypip vanilla ROM root/su/input/transport facts | `AndypipBridge.md` §0, §5-§7 |
| Android profile design/recon notes (design draft; CONTRACT §2 is normative where they differ) | `OmegaAndroidProfile.md` §1-§4 |

### 10.4 Measured parity check

[MEASURED] A read-only parse of `profiles/android.toml` (Python `tomllib`, no files modified)
confirmed:

- top-level `profiles = 3`, `long_press_ms = 750`,
  `profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240]]`;
- P1 (`[buttons]`), P2 (`[profile_1]`), P3 (`[profile_2]`) each define all 21 base controls and
  the same 15 `_long` keys (omitting `l2_full_long`, `r2_full_long`, `dpad_up_long`,
  `dpad_down_long`, `dpad_left_long`, `dpad_right_long`);
- every base and `_long` value listed in §7 matches the TOML byte-for-byte;
- the remaining tables parse with the values listed in §2.3 and `[launchers.godspeed]` has
  `text = "| godspeed"`, `enter = true`.

Additional checker/test verification was run separately during integration: see §9.1 for the
measured `tools/profile-check.mjs` and `node --test profiles/test/profile-check.test.mjs`
results.
