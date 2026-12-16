package dev.rosebutton.apk.bridge

/**
 * Built-in default Android profile (mirrors profiles/android.toml). BridgeRuntime prefers a bundled
 * assets/profiles/android.toml when present and falls back to this constant so profile resolution
 * works out of the box (HTTP /press, /profile and the WebView dashboard).
 */
object DefaultProfile {
    val TOML: String = """
# rosebuttonapk — omegag-referenced Android shortcut profile
profiles = 3
long_press_ms = 750
profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240]]

# P1 — Android / rosebutton bridge (navigation, triggers/force, touchpad cursor)
[buttons]
cross = "android:key:enter"
cross_long = "bridge:trigger r2 feedback 512 4"
circle = "android:key:back"
circle_long = "bridge:trigger r2 off"
square = "android:key:recents"
square_long = "android:key:home"
triangle = "android:key:search"
triangle_long = "launcher:godspeed"
l1 = "android:key:volume-down"
l1_long = "android:key:volume-mute"
r1 = "android:key:volume-up"
r1_long = "android:key:menu"
l2 = "bridge:trigger l2 feedback 1023 5"
l2_long = "bridge:trigger l2 vibration 1023 6 80"
l2_full = "bridge:trigger l2 weapon 0 9 6"
r2 = "bridge:trigger r2 feedback 1023 5"
r2_long = "bridge:trigger r2 vibration 1023 6 80"
r2_full = "bridge:trigger r2 weapon 0 9 6"
l3 = "android:key:home"
l3_long = "launcher:godspeed"
r3 = "android:key:app-switch"
r3_long = "rumble:0,96,60"
share = "android:swipe:540,1500,540,600,250"
share_long = "android:tap:540,960"
options = "launcher:godspeed"
options_long = "bridge:lightbar 0 120 255"
ps = "profile:next"
ps_long = "bridge:stop-all"
touchpad = "mouse:left"
touchpad_long = "android:key:back"
mute = "mic:toggle"
mute_long = "bridge:audio path speaker"
dpad_up = "repeat:android:key:up"
dpad_down = "repeat:android:key:down"
dpad_left = "repeat:android:key:left"
dpad_right = "repeat:android:key:right"

# P2 — media playback and volume
[profile_1]
cross = "android:key:media-play"
cross_long = "android:key:media-pause"
circle = "android:key:media-next"
circle_long = "android:key:media-prev"
square = "android:key:volume-down"
square_long = "android:key:volume-mute"
triangle = "android:key:volume-up"
triangle_long = "android:key:media-play"
l1 = "android:key:media-prev"
l1_long = "android:key:volume-mute"
r1 = "android:key:media-next"
r1_long = "android:key:volume-mute"
l2 = "android:swipe:540,1500,540,600,250"
l2_long = "android:key:search"
l2_full = "android:key:media-prev"
r2 = "android:swipe:540,600,540,1500,250"
r2_long = "android:key:search"
r2_full = "android:key:media-next"
l3 = "android:key:volume-mute"
l3_long = "launcher:godspeed"
r3 = "android:key:media-play"
r3_long = "bridge:audio path headphones"
share = "android:key:media-prev"
share_long = "android:key:volume-down"
options = "android:key:media-next"
options_long = "bridge:audio path speaker"
ps = "profile:next"
ps_long = "bridge:lightbar 0 120 255"
touchpad = "mouse:left"
touchpad_long = "android:key:back"
mute = "mic:toggle"
mute_long = "bridge:audio path speaker"
dpad_up = "repeat:android:key:up"
dpad_down = "repeat:android:key:down"
dpad_left = "repeat:android:key:left"
dpad_right = "repeat:android:key:right"

# P3 — text entry, pointer and system shortcuts
[profile_2]
cross = "android:key:enter"
cross_long = "android:key:space"
circle = "android:key:del"
circle_long = "android:key:escape"
square = "text:hello"
square_long = "line:ok"
triangle = "android:key:search"
triangle_long = "launcher:godspeed"
l1 = "android:key:tab"
l1_long = "android:key:escape"
r1 = "android:key:space"
r1_long = "android:key:enter"
l2 = "android:key:volume-down"
l2_long = "mouse:right"
l2_full = "hold:mouse:left"
r2 = "mouse:left"
r2_long = "mouse:middle"
r2_full = "android:key:enter"
l3 = "android:key:home"
l3_long = "android:am:start -n com.android.settings/.Settings"
r3 = "android:key:recents"
r3_long = "android:am:broadcast dev.rosebutton.apk.PROFILE"
share = "android:key:tab"
share_long = "android:tap:540,960"
options = "launcher:godspeed"
options_long = "android:key:menu"
ps = "profile:next"
ps_long = "bridge:lightbar 150 70 240"
touchpad = "mouse:left"
touchpad_long = "android:key:back"
mute = "mic:toggle"
mute_long = "android:key:volume-mute"
dpad_up = "repeat:android:key:up"
dpad_down = "repeat:android:key:down"
dpad_left = "repeat:android:key:left"
dpad_right = "repeat:android:key:right"

[launchers.godspeed]
text = "| godspeed"
enter = true

[lightbar]
r = 255
g = 140
b = 0

[rumble]
on_profile_switch = true

[touchpad]
enabled = true
sensitivity = 1.0
acceleration = true

[stick_mouse]
enabled = true
sensitivity = 7.0
dead_zone = 6

[scroll]
dead_zone = 20
sensitivity = 1.0
horizontal = true

[gyro]
enabled = false
sensitivity = 12.0
dead_zone = 1.5
activate = ""
invert_x = false
invert_y = false
    """.trimIndent()
}
