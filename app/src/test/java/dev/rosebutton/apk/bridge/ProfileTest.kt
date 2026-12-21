package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileTest {
    private val sampleToml = """
        # comment
        profiles = 3
        long_press_ms = 500
        profile_lightbar = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]

        [buttons]
        cross = "android:key:enter"
        share = 'literal \n'

        [profile_1]
        ps = "profile:prev"

        [launchers.test]
        text = "hello\nworld \"q\" \\"
        enter = true

        [lightbar]
        r = 10
        g = 20
        b = 30

        [rumble]
        on_profile_switch = true

        [touchpad]
        enabled = false
        sensitivity = 1.5
        acceleration = false

        [stick_mouse]
        enabled = true
        sensitivity = 7.0
        dead_zone = 8

        [scroll]
        dead_zone = 25
        sensitivity = 2.0
        horizontal = false

        [gyro]
        enabled = true
        sensitivity = 12.5
        dead_zone = 1.5
        activate = "L1"
        invert_x = true
        invert_y = false
    """.trimIndent()

    @Test
    fun tomlSubsetParsesAllSupportedSections() {
        val config = ProfileParser.parse(sampleToml)
        assertEquals(3, config.profiles)
        assertEquals(500, config.longPressMs)
        assertEquals(3, config.profileLightbar.size)
        assertEquals(listOf(255, 0, 0), config.profileLightbar[0].toList())
        assertEquals(listOf(0, 255, 0), config.profileLightbar[1].toList())
        assertEquals(listOf(0, 0, 255), config.profileLightbar[2].toList())
        assertEquals("android:key:enter", config.buttons[0]["cross"])
        assertEquals("literal \\n", config.buttons[0]["share"])
        assertEquals("profile:next", config.buttons[0]["ps"]) // PS default when absent
        assertEquals("profile:prev", config.buttons[1]["ps"])
        assertEquals("profile:next", config.buttons[2]["ps"])
        assertEquals(21, ProfileParser.CONTROL_KEYS.size)
        assertEquals(42, config.buttons[0].size)
        val launcher = config.launchers.getValue("test")
        assertEquals("hello\nworld \"q\" \\", launcher.text)
        assertTrue(launcher.enter)
        assertEquals(10, config.lightbar.r)
        assertEquals(20, config.lightbar.g)
        assertEquals(30, config.lightbar.b)
        assertTrue(config.rumble.onProfileSwitch)
        assertFalse(config.touchpad.enabled)
        assertEquals(1.5, config.touchpad.sensitivity, 1e-12)
        assertFalse(config.touchpad.acceleration)
        assertTrue(config.stickMouse.enabled)
        assertEquals(7.0, config.stickMouse.sensitivity, 1e-12)
        assertEquals(8, config.stickMouse.deadZone)
        assertEquals(25, config.scroll.deadZone)
        assertEquals(2.0, config.scroll.sensitivity, 1e-12)
        assertFalse(config.scroll.horizontal)
        assertTrue(config.gyro.enabled)
        assertEquals(12.5, config.gyro.sensitivity, 1e-12)
        assertEquals(1.5, config.gyro.deadZone, 1e-12)
        assertEquals("l1", config.gyro.activate)
        assertTrue(config.gyro.invertX)
        assertFalse(config.gyro.invertY)
    }

    @Test
    fun tomlDefaultsAndUnknownKeys() {
        val config = ProfileParser.parse("")
        assertEquals(2, config.profiles)
        assertEquals(750, config.longPressMs)
        assertEquals(255, config.lightbar.r)
        assertEquals(140, config.lightbar.g)
        assertEquals(0, config.lightbar.b)
        assertTrue(config.touchpad.enabled)
        assertEquals(1.0, config.touchpad.sensitivity, 1e-12)
        assertTrue(config.touchpad.acceleration)
        assertEquals(7.0, config.stickMouse.sensitivity, 1e-12)
        assertEquals(6, config.stickMouse.deadZone)
        assertEquals(20, config.scroll.deadZone)
        assertEquals(1.0, config.scroll.sensitivity, 1e-12)
        assertTrue(config.scroll.horizontal)
        assertFalse(config.gyro.enabled)
        assertEquals(12.0, config.gyro.sensitivity, 1e-12)
        assertEquals(1.5, config.gyro.deadZone, 1e-12)
        assertEquals("", config.gyro.activate)
        assertFalse(config.gyro.invertX)
        assertFalse(config.gyro.invertY)
        assertEquals("profile:next", config.buttons[0]["ps"])
        val withUnknown = ProfileParser.parse("unknown = 5\n[buttons]\nfuture_key = \"x\"\n[mystery]\na = 1\n")
        assertTrue(withUnknown.warnings.size >= 2)
        assertTrue(withUnknown.warnings.any { it.contains("future_key") })
        assertTrue(withUnknown.warnings.any { it.contains("unknown") })
    }

    @Test
    fun tomlRejectsMalformedInput() {
        val bad = listOf(
            "profiles = \"three\"",
            "profiles = true",
            "profiles = 0",
            "profiles = 9",
            "[touchpad]\nsensitivity = -1",
            "[gyro]\nactivate = \"bogus\"",
            "[buttons]\ncross = \"unterminated",
            "[buttons]\ncross = \"bad \\q escape\"",
            "[buttons]\ncross = 'a'b'",
            "[buttons]\ncross = \"android:key:enter\"\ncross = \"android:key:tab\"",
            "profiles = 2\nprofiles = 3",
            "[buttons]\ncross = \"a\"\n[buttons]\ncross = \"b\"",
            "profile_lightbar = [[1, 2]]",
            "profile_lightbar = [[1, 2, 300]]",
            "[buttons]\ncross = 5",
            "key_without_equals",
            "[lightbar\nr = 1",
            "profile_lightbar = [[1, 2, \"x\"]]",
        )
        for (toml in bad) {
            try {
                ProfileParser.parse(toml)
                throw AssertionError("expected parse failure for: $toml")
            } catch (e: ProfileParseException) {
                assertTrue(e.message!!.isNotEmpty())
            }
        }
    }

    @Test
    fun androidActionResolution() {
        val launchers = mapOf("godspeed" to LauncherConfig("| godspeed", true))
        fun resolve(raw: String) = ActionResolver.resolve(raw, launchers)

        val key = resolve("android:key:enter")!!
        assertEquals("android", key.type)
        assertEquals("key", key.kind)
        assertEquals(66, key.fields["keycode"])
        assertEquals("enter", key.fields["name"])
        assertEquals("input keyevent 66", key.androidCommand)
        assertEquals("android:key:enter", key.toJson()["raw"])

        val keycode = resolve("android:keycode:187")!!
        assertEquals(187, keycode.fields["keycode"])
        assertNull(keycode.fields["name"])
        assertEquals("input keyevent 187", keycode.androidCommand)
        assertNull(resolve("android:keycode:361"))
        assertNull(resolve("android:key:nope"))
        assertNull(resolve("android:keycode:-1"))
        assertEquals(0, resolve("android:keycode:0")!!.fields["keycode"])
        assertNull(resolve("android:keycode:00"))
        assertNull(resolve("android:keycode:01"))
        assertNull(resolve("android:keycode:007"))

        val text = resolve("android:text:hello world")!!
        assertEquals("text", text.kind)
        assertEquals("input text hello%sworld", text.androidCommand)
        assertNull(resolve("android:text:"))
        assertEquals("input text 'hello;%sid'", resolve("text:hello; id")!!.androidCommand)

        val tap = resolve("android:tap:100,200")!!
        assertEquals("input tap 100 200", tap.androidCommand)
        assertNull(resolve("android:tap:100"))
        assertNull(resolve("android:tap:-1,2"))

        val swipe = resolve("android:swipe:1,2,3,4,500")!!
        assertEquals("input swipe 1 2 3 4 500", swipe.androidCommand)
        assertNull(resolve("android:swipe:1,2,3,4"))
        assertNull(resolve("android:swipe:1,2,3,4,x"))
        assertNull(resolve("android:swipe:1,2,3,4,0"))
        assertNull(resolve("android:swipe:1,2,3,4,60001"))

        val amStart = resolve("android:am:start -n com.example/.MainActivity")!!
        assertEquals("am-start", amStart.kind)
        assertEquals("am start -n com.example/.MainActivity", amStart.androidCommand)
        assertEquals("com.example", amStart.fields["package"])
        assertEquals(".MainActivity", amStart.fields["activity"])
        val amBroadcast = resolve("android:am:broadcast com.example.ACTION_PING")!!
        assertEquals("am-broadcast", amBroadcast.kind)
        assertEquals("am broadcast -a com.example.ACTION_PING", amBroadcast.androidCommand)
        assertNull(resolve("android:am:start -n com.example/.Main;rm"))
        assertNull(resolve("android:am:start com.example/.Main"))
        assertNull(resolve("android:am:broadcast com.example.ACTION;id"))
        assertNull(resolve("android:am:bogus x"))
        assertNull(resolve("android:am:"))
        assertNull(resolve("android:am:   "))
        assertNull(resolve("android:am: start -n com.example/.MainActivity"))
        assertNull(resolve("android:am:start -n com.example/.MainActivity "))
        assertNull(resolve("android:am: broadcast com.example.ACTION_PING"))
        assertNull(resolve("android:am:broadcast com.example.ACTION_PING "))
        // `$` is allowed by the AM token grammar but must be shell-quoted.
        assertEquals("am broadcast -a 'com.\$HOME.ACT'", resolve("android:am:broadcast com.\$HOME.ACT")!!.androidCommand)
        assertEquals("am start -n 'com.\$HOME'/.Main", resolve("android:am:start -n com.\$HOME/.Main")!!.androidCommand)

        val bridge = resolve("bridge:rumble 0 96 60")!!
        assertEquals("bridge", bridge.type)
        assertEquals("command", bridge.kind)
        assertEquals("rumble 0 96 60", bridge.bridgeCommand)
        assertNull(resolve("bridge:rumble 0 96 0"))
        assertNull(resolve("bridge:"))

        val rumble = resolve("rumble:10,20,30")!!
        assertEquals("bridge", rumble.type)
        assertEquals("rumble", rumble.kind)
        assertEquals("rumble 10 20 30", rumble.bridgeCommand)
        assertEquals(10, rumble.fields["left"])
        assertEquals(20, rumble.fields["right"])
        assertEquals(30, rumble.fields["ms"])
        assertEquals("rumble stop", resolve("rumble:0,0,0")!!.bridgeCommand)
        assertEquals("rumble stop", resolve("rumble:10,20,0")!!.bridgeCommand)
        assertNull(resolve("rumble:256,0,10"))
        assertNull(resolve("rumble:0,0,65536"))

        val profileNext = resolve("profile:next")!!
        assertEquals("profile", profileNext.type)
        assertEquals("next", profileNext.kind)
        assertEquals("next", profileNext.profileChange)
        val profileSelect = resolve("profile:3")!!
        assertEquals("select", profileSelect.kind)
        assertEquals(3, profileSelect.fields["profile"])
        assertEquals(3, profileSelect.profileTarget)
        assertNull(resolve("profile:6"))
        assertNull(resolve("profile:0"))

        val launcher = resolve("launcher:godspeed")!!
        assertEquals("android", launcher.type)
        assertEquals("launcher", launcher.kind)
        assertEquals("| godspeed", launcher.fields["text"])
        assertEquals(true, launcher.fields["enter"])
        assertTrue(launcher.androidCommand!!.startsWith("input text "))
        assertTrue(launcher.androidCommand!!.endsWith("; sleep 0.016; input keyevent 66"))
        assertNull(resolve("launcher:missing"))

        val textAction = resolve("text:abc")!!
        assertEquals("android", textAction.type)
        assertEquals("text", textAction.kind)
        assertEquals("input text abc", textAction.androidCommand)
        val lineAction = resolve("line:abc")!!
        assertEquals("line", lineAction.kind)
        assertEquals("input text abc; sleep 0.016; input keyevent 66", lineAction.androidCommand)

        val mouse = resolve("mouse:left")!!
        assertEquals("mouse", mouse.type)
        assertEquals("click", mouse.kind)
        assertEquals("left", (mouse.pointer as Map<*, *>)["button"])
        assertNull(resolve("mouse:side"))
        val hold = resolve("hold:mouse:right")!!
        assertEquals("mouse", hold.type)
        assertEquals("hold", hold.kind)
        assertEquals("right", (hold.pointer as Map<*, *>)["button"])
        assertNull(resolve("hold:ctrl"))

        val repeat = resolve("repeat:android:key:tab")!!
        assertEquals("repeat", repeat.type)
        assertEquals("repeat", repeat.kind)
        assertEquals(300, repeat.fields["delay_ms"])
        assertEquals(100, repeat.fields["interval_ms"])
        assertEquals("tab", (repeat.fields["inner"] as Map<*, *>)["name"])
        assertEquals("input keyevent 61", repeat.androidCommand)
        assertNull(resolve("repeat:repeat:android:key:tab"))

        val seq = resolve("seq:android:key:enter android:key:tab")!!
        assertEquals("seq", seq.type)
        assertEquals("seq", seq.kind)
        assertEquals(2, (seq.fields["actions"] as List<*>).size)
        assertEquals("input keyevent 66; input keyevent 61", seq.androidCommand)
        assertNull(resolve("seq:android:key:enter"))

        val macro = resolve("macro:+enter ~15 -enter \"a \\\"q\\\" \\\\ b\"")!!
        assertEquals("macro", macro.type)
        val steps = macro.fields["steps"] as List<*>
        assertEquals(4, steps.size)
        assertEquals("down", (steps[0] as Map<*, *>)["type"])
        assertEquals("enter", (steps[0] as Map<*, *>)["key"])
        assertEquals("wait", (steps[1] as Map<*, *>)["type"])
        assertEquals(15, (steps[1] as Map<*, *>)["ms"])
        assertEquals("up", (steps[2] as Map<*, *>)["type"])
        assertEquals("text", (steps[3] as Map<*, *>)["type"])
        assertEquals("a \"q\" \\ b", (steps[3] as Map<*, *>)["text"])
        assertEquals("input keyevent 66; sleep 0.015; input keyevent 66; input text 'a%s\"q\"%s\\%sb'", macro.androidCommand)

        val hostMacro = resolve("macro:+enter ~100 \"hi there\" -enter")!!
        assertEquals(
            listOf(
                mapOf("type" to "down", "key" to "enter"),
                mapOf("type" to "wait", "ms" to 100),
                mapOf("type" to "text", "text" to "hi there"),
                mapOf("type" to "up", "key" to "enter"),
            ),
            hostMacro.fields["steps"],
        )
        assertEquals("input keyevent 66; sleep 0.100; input text hi%sthere; input keyevent 66", hostMacro.androidCommand)
        assertEquals("input keyevent 66", resolve("macro:-enter")!!.androidCommand)
        assertNull(resolve("macro:"))
        assertNull(resolve("macro:+"))
        assertNull(resolve("macro:+ctrl+a"))
        assertNull(resolve("macro:+bogus"))
        assertNull(resolve("macro:~\$5001"))
        assertNull(resolve("macro:~5001"))
        assertNull(resolve("macro:~-1"))
        assertNull(resolve("macro:enter"))
        assertNull(resolve("macro:\"\""))
        assertNull(resolve("macro:\"unterminated"))
        assertNull(resolve("macro:\"bad\\q\""))

        val mic = resolve("mic:toggle")!!
        assertEquals("bridge", mic.type)
        assertEquals("mic-toggle", mic.kind)
        assertEquals("mic toggle", mic.bridgeCommand)
        val micBridge = resolve("bridge:mic toggle")!!
        assertEquals("bridge", micBridge.type)
        assertEquals("command", micBridge.kind)
        assertEquals("mic toggle", micBridge.bridgeCommand)

        // Pressing a profile mic:toggle mapping executes the strict `mic toggle` command path.
        val micEngine = ProfileEngine()
        val micToml = """
            [buttons]
            mute = "mic:toggle"
        """.trimIndent()
        assertEquals(true, micEngine.loadProfileJson(micToml, 0)["ok"])
        val micPress = micEngine.press("mute", "press", 0, 10)
        assertEquals("mic toggle", micPress["bridge_command"])
        assertEquals(true, micPress["mic_muted"])
        assertEquals(0, micEngine.output.micVolume())
        assertEquals(0x10, micEngine.output.common[9].toInt() and 0x10)
        assertEquals(0x40, micEngine.output.flag0() and 0x40)
        assertEquals(0x02, micEngine.output.flag1() and 0x02)
        assertEquals("mic", ((micEngine.output.lastCommand!!["interpretation"] as Map<*, *>)["kind"]))
        assertEquals("mic toggle", (micEngine.output.history.last() as Map<*, *>)["command"])
        val micRelease = micEngine.press("mute", "release", 0, 20)
        // short press with no _long fires on press; release is harmless
        assertNull(micRelease["action"])
        val micSecond = micEngine.press("mute", "press", 0, 30)
        assertEquals(false, micSecond["mic_muted"])
        assertEquals(64, micEngine.output.micVolume())
        micEngine.press("mute", "release", 0, 40)

        val bare = resolve("enter")!!
        assertEquals("android", bare.type)
        assertEquals(66, bare.fields["keycode"])
        assertEquals("input keyevent 66", bare.androidCommand)
        assertNull(resolve(""))
        assertNull(resolve("nonsense"))
    }

    @Test
    fun macroAliasesResolveCaseInsensitively() {
        fun resolve(raw: String) = ActionResolver.resolve(raw, emptyMap())
        val macro = resolve("macro:+return ~10 -return +a -a +control")!!
        assertEquals(
            listOf(
                mapOf("type" to "down", "key" to "return"),
                mapOf("type" to "wait", "ms" to 10),
                mapOf("type" to "up", "key" to "return"),
                mapOf("type" to "down", "key" to "a"),
                mapOf("type" to "up", "key" to "a"),
                mapOf("type" to "down", "key" to "control"),
            ),
            macro.fields["steps"],
        )
        assertEquals(
            "input keyevent 66; sleep 0.010; input keyevent 66; input keyevent 29; input keyevent 29; input keyevent 113",
            macro.androidCommand,
        )
        val aliases = mapOf(
            "ctrl" to 113,
            "control" to 113,
            "shift" to 59,
            "alt" to 57,
            "super" to 117,
            "meta" to 117,
            "win" to 117,
            "return" to 66,
            "esc" to 111,
            "delete" to 67,
            "backspace" to 67,
            "contextmenu" to 82,
            "apps" to 82,
        )
        for ((name, code) in aliases) {
            assertEquals("input keyevent $code", resolve("macro:+$name")!!.androidCommand)
            assertEquals("input keyevent $code", resolve("macro:-${name.uppercase()}")!!.androidCommand)
        }
        assertEquals("input keyevent 29", resolve("macro:+A")!!.androidCommand)
        assertEquals("input keyevent 29", resolve("macro:-a")!!.androidCommand)
        assertEquals("input keyevent 7", resolve("macro:+0")!!.androidCommand)
        assertEquals("input keyevent 16", resolve("macro:-9")!!.androidCommand)
        assertNull(resolve("macro:+controlx"))
        assertNull(resolve("macro:+ctrl+a"))
    }

    @Test
    fun singleLineActionLiteralsRejected() {
        val launchers = mapOf(
            "multi" to LauncherConfig("hello\nworld", false),
            "cr" to LauncherConfig("hello\rworld", false),
            "nul" to LauncherConfig("hello\u0000world", false),
        )
        fun resolve(raw: String) = ActionResolver.resolve(raw, launchers)
        for (literal in listOf("hello\nworld", "hello\rworld", "hello\u0000world")) {
            assertNull(resolve("text:$literal"))
            assertNull(resolve("android:text:$literal"))
            assertNull(resolve("line:$literal"))
            assertNull(resolve("seq:android:key:enter bridge:stop-all$literal"))
        }
        assertNull(resolve("launcher:multi"))
        assertNull(resolve("launcher:cr"))
        assertNull(resolve("launcher:nul"))
        assertEquals("input text hello%sworld", resolve("text:hello world")!!.androidCommand)
        assertEquals(
            "input text hello%sworld; sleep 0.016; input keyevent 66",
            resolve("line:hello world")!!.androidCommand,
        )
    }

    @Test
    fun tomlEscapedNewlineActionsAreRejected() {
        val toml = """
            [buttons]
            cross = "text:hello\nworld"
            circle = "android:text:a\nb"
            square = "line:a\nb"
            triangle = "launcher:multi"
            ps = "profile:next"
            [launchers.multi]
            text = "hello\nworld"
            enter = false
            [profile_1]
            [profile_2]
        """.trimIndent()
        val config = ProfileParser.parse(toml)
        assertEquals("text:hello\nworld", config.buttons[0].getValue("cross"))
        assertEquals("hello\nworld", config.launchers.getValue("multi").text)
        assertNull(ActionResolver.resolve(config.buttons[0].getValue("cross"), config.launchers))
        assertNull(ActionResolver.resolve(config.buttons[0].getValue("circle"), config.launchers))
        assertNull(ActionResolver.resolve(config.buttons[0].getValue("square"), config.launchers))
        assertNull(ActionResolver.resolve(config.buttons[0].getValue("triangle"), config.launchers))
        val engine = ProfileEngine()
        assertEquals(true, engine.loadProfileJson(toml, 0)["ok"])
        assertNull(engine.mappings[0].getValue("cross").baseAction)
        assertNull(engine.mappings[0].getValue("triangle").baseAction)
    }

    @Test
    fun longPressBoundsSparseTablesAndLightbarDefaults() {
        assertEquals(0, ProfileParser.parse("long_press_ms = 0").longPressMs)
        assertEquals(600000, ProfileParser.parse("long_press_ms = 600000").longPressMs)
        for (toml in listOf("long_press_ms = -1", "long_press_ms = 600001", "long_press_ms = \"750\"")) {
            try {
                ProfileParser.parse(toml)
                throw AssertionError("expected parse failure for: $toml")
            } catch (e: ProfileParseException) {
                assertTrue(e.message!!.isNotEmpty())
            }
        }

        val sparse = ProfileParser.parse(
            """
            [buttons]
            cross = "android:key:enter"
            [profile_1]
            square = "android:key:tab"
            [lightbar]
            r = 1
            g = 2
            """.trimIndent(),
        )
        assertEquals(42, sparse.buttons[0].size)
        assertEquals("android:key:enter", sparse.buttons[0]["cross"])
        assertEquals("", sparse.buttons[0]["cross_long"])
        assertEquals("", sparse.buttons[0]["circle"])
        assertEquals("profile:next", sparse.buttons[0]["ps"])
        assertEquals("android:key:tab", sparse.buttons[1]["square"])
        assertEquals("", sparse.buttons[1]["circle"])
        assertEquals("profile:next", sparse.buttons[1]["ps"])
        assertEquals("profile:next", sparse.buttons[2]["ps"])
        assertEquals("", sparse.buttons[2]["cross"])
        assertEquals(1, sparse.lightbar.r)
        assertEquals(2, sparse.lightbar.g)
        assertEquals(0, sparse.lightbar.b)
    }

    @Test
    fun sensitivityAndDeadZoneBoundsEnforced() {
        val bad = listOf(
            "[touchpad]\nsensitivity = 0.0",
            "[touchpad]\nsensitivity = 20.1",
            "[touchpad]\nsensitivity = 1e999",
            "[stick_mouse]\nsensitivity = 0.09",
            "[stick_mouse]\nsensitivity = 50.1",
            "[scroll]\nsensitivity = 0.09",
            "[scroll]\nsensitivity = 20.1",
            "[gyro]\nsensitivity = 0.0",
            "[gyro]\nsensitivity = 101",
            "[gyro]\ndead_zone = 100.1",
            "[gyro]\ndead_zone = -0.1",
            "[stick_mouse]\ndead_zone = 128",
            "[scroll]\ndead_zone = 128",
        )
        for (toml in bad) {
            try {
                ProfileParser.parse(toml)
                throw AssertionError("expected parse failure for: $toml")
            } catch (e: ProfileParseException) {
                assertTrue(e.message!!.isNotEmpty())
            }
        }
        val ok = ProfileParser.parse(
            """
            [touchpad]
            sensitivity = 0.05
            [stick_mouse]
            sensitivity = 0.1
            [scroll]
            sensitivity = 0.1
            [gyro]
            sensitivity = 100
            dead_zone = 100
            """.trimIndent(),
        )
        assertEquals(0.05, ok.touchpad.sensitivity, 1e-12)
        assertEquals(0.1, ok.stickMouse.sensitivity, 1e-12)
        assertEquals(0.1, ok.scroll.sensitivity, 1e-12)
        assertEquals(100.0, ok.gyro.sensitivity, 1e-12)
        assertEquals(100.0, ok.gyro.deadZone, 1e-12)
        assertEquals(20.0, ProfileParser.parse("[touchpad]\nsensitivity = 20").touchpad.sensitivity, 1e-12)
        assertEquals(50.0, ProfileParser.parse("[stick_mouse]\nsensitivity = 50").stickMouse.sensitivity, 1e-12)
        assertEquals(20.0, ProfileParser.parse("[scroll]\nsensitivity = 20").scroll.sensitivity, 1e-12)
    }

    @Test
    fun defaultProfileParsesAndResolves() {
        val config = ProfileParser.parse(DefaultProfile.TOML)
        assertEquals(3, config.profiles)
        assertEquals(750, config.longPressMs)
        assertEquals(3, config.profileLightbar.size)
        assertEquals("android:key:enter", config.buttons[0]["cross"])
        assertEquals("bridge:trigger r2 feedback 512 4", config.buttons[0]["cross_long"])
        assertEquals("profile:next", config.buttons[0]["ps"])
        assertEquals("bridge:stop-all", config.buttons[0]["ps_long"])
        assertEquals("| godspeed", config.launchers.getValue("godspeed").text)
        assertTrue(config.rumble.onProfileSwitch)
        val engine = ProfileEngine()
        assertEquals(0, engine.activeProfile)
        assertEquals(3, engine.config.profiles)
        // cross has a _long: press arms, short release fires base android:key:enter
        assertNull(engine.press("cross", "press", 0, 0)["action"])
        val release = engine.press("cross", "release", 100, 100)
        assertEquals("key", (release["action"] as Map<*, *>)["kind"])
        assertEquals("input keyevent 66", release["android_command"])
        // ps has ps_long = bridge:stop-all: short release switches profile, long fires stop-all
        assertNull(engine.press("ps", "press", 0, 200)["action"])
        val psShort = engine.press("ps", "release", 100, 300)
        assertEquals("profile", (psShort["action"] as Map<*, *>)["type"])
        assertEquals(2, psShort["profile"])
        assertNull(engine.press("ps", "press", 0, 400)["action"])
        val psLong = engine.press("ps", "press", 0, 1150)
        // profile_1 has ps_long = bridge:lightbar 0 120 255
        assertEquals("lightbar 0 120 255", psLong["bridge_command"])
        assertEquals("bridge", (psLong["action"] as Map<*, *>)["type"])
        assertNull(engine.press("ps", "release", 0, 1200)["action"])
        // profile_1 circle has circle_long: short release fires media-next
        assertNull(engine.press("circle", "press", 0, 1300)["action"])
        val circle = engine.press("circle", "release", 100, 1400)
        assertEquals("media-next", (circle["action"] as Map<*, *>)["name"])
    }

    @Test
    fun longPressStateMachine() {
        val engine = ProfileEngine()
        val toml = """
            profiles = 2
            long_press_ms = 750
            [buttons]
            cross = "android:key:enter"
            cross_long = "android:key:escape"
        """.trimIndent()
        val loaded = engine.loadProfileJson(toml, 0)
        assertEquals(true, loaded["ok"])

        val armed = engine.press("cross", "press", 0, 0)
        assertEquals(true, armed["ok"])
        assertNull(armed["action"])
        assertEquals(1, armed["profile"])

        val shortTap = engine.press("cross", "release", 100, 100)
        assertEquals("enter", (shortTap["action"] as Map<*, *>)["name"])
        assertEquals("input keyevent 66", shortTap["android_command"])

        assertNull(engine.press("cross", "press", 0, 1000)["action"])
        val longFired = engine.press("cross", "press", 0, 1750)
        assertEquals("escape", (longFired["action"] as Map<*, *>)["name"])
        assertEquals("input keyevent 111", longFired["android_command"])
        assertNull(engine.press("cross", "press", 0, 1800)["action"])
        assertNull(engine.press("cross", "release", 0, 1850)["action"])

        assertNull(engine.press("cross", "press", 0, 2000)["action"])
        val releaseLong = engine.press("cross", "release", 800, 2000)
        assertEquals("escape", (releaseLong["action"] as Map<*, *>)["name"])

        assertNull(engine.press("cross", "press", 0, 3000)["action"])
        val releaseShort = engine.press("cross", "release", 749, 3000)
        assertEquals("enter", (releaseShort["action"] as Map<*, *>)["name"])
        assertTrue(engine.executedAndroidCommands.contains("input keyevent 66"))
        assertTrue(engine.executedAndroidCommands.contains("input keyevent 111"))
    }

    @Test
    fun executedCommandHistoryIsBounded() {
        val engine = ProfileEngine()
        engine.loadProfileJson("[buttons]\ncross = \"android:key:enter\"\ncircle = \"android:key:back\"\n")
        engine.press("circle", "press", 0, 0)
        engine.press("circle", "release", 0, 1)
        assertEquals(1, engine.executedAndroidCommands.size)
        repeat(300) { i ->
            engine.press("cross", "press", 0, 10L + i * 2)
            engine.press("cross", "release", 0, 11L + i * 2)
        }
        assertEquals(256, engine.executedAndroidCommands.size)
        assertEquals(setOf("input keyevent 66"), engine.executedAndroidCommands.toSet())
    }

    private fun assertRepeatTab(result: LinkedHashMap<String, Any?>) {
        val action = result["action"] as Map<*, *>
        assertEquals("repeat", action["kind"])
        assertEquals("tab", (action["inner"] as Map<*, *>)["name"])
        assertEquals("input keyevent 61", result["android_command"])
    }

    @Test
    fun longPressRulesAndRepeatTiming() {
        val engine = ProfileEngine()
        val toml = """
            long_press_ms = 750
            [buttons]
            l1 = "android:key:enter"
            l1_long = "profile:next"
            r1 = "android:key:enter"
            r1_long = "bogus:action"
            l2 = "repeat:android:key:tab"
            l2_long = "android:key:escape"
            r2 = "hold:mouse:left"
            r2_long = "android:key:escape"
            dpad_up = "repeat:android:key:tab"
            dpad_down = "android:key:enter"
            dpad_down_long = "seq:android:key:enter profile:next"
            dpad_left = "android:key:enter"
            dpad_left_long = "seq:android:key:enter android:key:tab"
        """.trimIndent()
        assertEquals(true, engine.loadProfileJson(toml, 0)["ok"])
        // _long cannot be profile: -> ignored, base still fires on press
        val l1 = engine.press("l1", "press", 0, 0)
        assertEquals("enter", (l1["action"] as Map<*, *>)["name"])
        engine.press("l1", "release", 0, 10)
        // invalid _long kills the whole control
        assertNull(engine.press("r1", "press", 0, 20)["action"])
        engine.press("r1", "release", 0, 30)
        // repeat base ignores _long: two-frame confirm, first repeat at 300 ms, then every 100 ms
        assertNull(engine.press("l2", "press", 0, 100)["action"])
        assertNull(engine.press("l2", "press", 0, 110)["action"]) // second frame confirms, does not fire yet
        assertNull(engine.press("l2", "press", 0, 200)["action"])
        assertNull(engine.press("l2", "press", 0, 399)["action"])
        assertRepeatTab(engine.press("l2", "press", 0, 400))
        assertNull(engine.press("l2", "press", 0, 499)["action"])
        assertRepeatTab(engine.press("l2", "press", 0, 500))
        assertNull(engine.press("l2", "release", 0, 510)["action"])
        // late confirmation frame at >= 300 ms fires immediately
        assertNull(engine.press("l2", "press", 0, 1000)["action"])
        assertRepeatTab(engine.press("l2", "press", 0, 1350))
        engine.press("l2", "release", 0, 1360)
        // _long seq containing profile: is not a valid long action -> ignored, base fires on press
        val seqForbidden = engine.press("dpad_down", "press", 0, 2000)
        assertEquals("enter", (seqForbidden["action"] as Map<*, *>)["name"])
        engine.press("dpad_down", "release", 0, 2010)
        // _long seq of allowed actions arms and fires at threshold
        assertNull(engine.press("dpad_left", "press", 0, 2100)["action"])
        val seqLong = engine.press("dpad_left", "press", 0, 2850)
        val seqAction = seqLong["action"] as Map<*, *>
        assertEquals("seq", seqAction["kind"])
        assertEquals("input keyevent 66; input keyevent 61", seqLong["android_command"])
        engine.press("dpad_left", "release", 0, 2860)
        // hold:mouse ignores _long, emits press and release pointer events
        val holdPress = engine.press("r2", "press", 0, 3000)
        val holdPointer = holdPress["pointer"] as Map<*, *>
        assertEquals("left", holdPointer["button"])
        assertEquals(true, holdPointer["pressed"])
        val holdRelease = engine.press("r2", "release", 0, 3100)
        assertEquals(false, (holdRelease["pointer"] as Map<*, *>)["pressed"])
        // touchpad fallback click when mapping empty and touchpad enabled
        val click = engine.press("touchpad", "press", 0, 3200)
        assertEquals("click", (click["action"] as Map<*, *>)["kind"])
        assertEquals("left", (click["pointer"] as Map<*, *>)["button"])
        val disabled = ProfileEngine()
        disabled.loadProfileJson("[touchpad]\nenabled = false\n", 0)
        assertNull(disabled.press("touchpad", "press", 0, 0)["action"])
    }

    @Test
    fun profileSwitchUpdatesLedsLightbarAndRumble() {
        val engine = ProfileEngine()
        val toml = """
            profiles = 2
            profile_lightbar = [[255, 0, 0], [0, 255, 0]]
            [lightbar]
            r = 1
            g = 2
            b = 3
            [rumble]
            on_profile_switch = true
            [buttons]
            ps = "profile:next"
            square = "profile:2"
            triangle = "profile:3"
        """.trimIndent()
        assertEquals(true, engine.loadProfileJson(toml, 0)["ok"])
        assertEquals(0, engine.activeProfile)
        assertEquals(4, engine.output.common[43].toInt() and 0x1f)
        assertEquals(255, engine.output.common[44].toInt() and 0xff)
        assertEquals(0, engine.output.common[45].toInt() and 0xff)

        val next = engine.press("ps", "press", 0, 10)
        assertEquals(true, next["profile_changed"])
        assertEquals(2, next["profile_after"])
        assertEquals(2, next["profile"])
        assertEquals(1, engine.activeProfile)
        assertEquals(0x0A, engine.output.common[43].toInt() and 0x1f)
        assertEquals(0, engine.output.common[44].toInt() and 0xff)
        assertEquals(255, engine.output.common[45].toInt() and 0xff)
        assertEquals("rumble 0 96 60", (engine.output.history.last() as Map<*, *>)["command"])
        engine.press("ps", "release", 0, 20)

        // wrap around back to profile 0
        val wrap = engine.press("ps", "press", 0, 30)
        assertEquals(1, wrap["profile_after"])
        assertEquals(0, engine.activeProfile)
        assertEquals(4, engine.output.common[43].toInt() and 0x1f)
        engine.press("ps", "release", 0, 40)

        // direct select and out-of-range select
        val select = engine.press("square", "press", 0, 50)
        assertEquals(2, select["profile_after"])
        engine.press("square", "release", 0, 60)
        val bad = engine.press("triangle", "press", 0, 70)
        assertNull(bad["action"])
        assertNull(bad["profile_changed"])
        assertEquals(1, engine.activeProfile)
        engine.press("triangle", "release", 0, 80)

        // same-profile selection is a no-op: no action, no rumble, no LED rewrite
        val historyBefore = engine.output.history.size
        val noop = engine.press("square", "press", 0, 90)
        assertEquals(1, engine.activeProfile)
        assertEquals(historyBefore, engine.output.history.size)
        assertNull(noop["profile_changed"])
        assertNull(noop["action"])
    }

    @Test
    fun profileBaseWithLongPressFiresOnReleaseAndLongOnce() {
        val engine = ProfileEngine()
        val toml = """
            profiles = 2
            long_press_ms = 750
            [buttons]
            ps = "profile:next"
            ps_long = "bridge:stop-all"
            cross = "android:key:enter"
            cross_long = "bridge:trigger r2 feedback 512 4"
            [profile_1]
            ps = "profile:next"
            ps_long = "bridge:stop-all"
            cross = "android:key:enter"
            cross_long = "bridge:trigger r2 feedback 512 4"
        """.trimIndent()
        assertEquals(true, engine.loadProfileJson(toml, 0)["ok"])
        // Short PS press switches on release, not on press.
        val pressResult = engine.press("ps", "press", 0, 0)
        assertNull(pressResult["action"])
        assertEquals(0, engine.activeProfile)
        val releaseResult = engine.press("ps", "release", 100, 100)
        assertEquals("profile", (releaseResult["action"] as Map<*, *>)["type"])
        assertEquals(true, releaseResult["profile_changed"])
        assertEquals(2, releaseResult["profile"])
        assertEquals(1, engine.activeProfile)
        // Long PS press fires ps_long at threshold and release does nothing.
        assertNull(engine.press("ps", "press", 0, 200)["action"])
        val longResult = engine.press("ps", "press", 0, 950)
        assertEquals("stop-all", longResult["bridge_command"])
        assertEquals("bridge", (longResult["action"] as Map<*, *>)["type"])
        assertNull(engine.press("ps", "release", 0, 1000)["action"])
        assertEquals(1, engine.activeProfile)
        // Long press via release duration.
        assertNull(engine.press("ps", "press", 0, 1100)["action"])
        val longViaRelease = engine.press("ps", "release", 800, 1100)
        assertEquals("stop-all", longViaRelease["bridge_command"])
        // Bridge action side effect applied to output state.
        val crossPress = engine.press("cross", "press", 0, 2000)
        assertNull(crossPress["action"])
        val crossLong = engine.press("cross", "press", 0, 2750)
        assertEquals("bridge", (crossLong["action"] as Map<*, *>)["type"])
        assertEquals(0x21, engine.output.common[10].toInt() and 0xff)
    }

    @Test
    fun hysteresisAndInputProcessing() {
        val h = Hysteresis()
        assertFalse(h.update(249))
        assertTrue(h.update(250))
        assertTrue(h.update(240))
        assertTrue(h.update(230))
        assertFalse(h.update(229))
        assertFalse(h.update(249))

        val engine = ProfileEngine()
        engine.loadProfileJson("[buttons]\nl2_full = \"android:key:enter\"\n", 0)
        val base = Fixtures.lines("rest.hex").first()
        fun frameWithL2(value: Int): DecodedInput {
            val wire = base.copyOf()
            wire[5] = value.toByte() // USB payload P4 = left_trigger at wire offset 5
            return InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, null)!!
        }
        val at250 = engine.processInput(frameWithL2(250), 0)
        assertEquals(1, at250.actions.size)
        assertEquals(66, (at250.actions[0]["keycode"] as Number).toInt())
        val at240 = engine.processInput(frameWithL2(240), 10)
        assertTrue(at240.actions.isEmpty())
        val at229 = engine.processInput(frameWithL2(229), 20)
        assertTrue(at229.actions.isEmpty())
        val again = engine.processInput(frameWithL2(250), 30)
        assertEquals(1, again.actions.size)
    }

    @Test
    fun touchpadPointerAlgorithm() {
        val slotsRest = listOf(TouchPoint(false, 0, 0, 0), TouchPoint(false, 0, 0, 0))
        // first frame is still; 21 frames of 1 unit/10 ms at sensitivity 1 -> 7 px total
        val ptr = TouchpadPointer(enabled = true, sensitivity = 1.0, acceleration = true)
        var x = 100
        assertEquals(0, ptr.update(listOf(TouchPoint(true, 0, x, 100), slotsRest[1]), false, 0.0)[0])
        var total = 0
        for (i in 1..21) {
            x += 1
            total += ptr.update(listOf(TouchPoint(true, 0, x, 100), slotsRest[1]), false, i * 10.0)[0]
        }
        assertEquals(7, total)

        // fast flick 100 units/10 ms -> 10000 raw units/s -> gain 1.6 -> 160 px
        val fast = TouchpadPointer(true, 1.0, true)
        fast.update(listOf(TouchPoint(true, 0, 100, 100), slotsRest[1]), false, 0.0)
        val flick = fast.update(listOf(TouchPoint(true, 0, 200, 100), slotsRest[1]), false, 10.0)
        assertEquals(160, flick[0])

        // dt == 0 still accumulates at the current gain (slowest 0.35x) instead of dropping the frame
        val sameTime = TouchpadPointer(true, 1.0, true)
        sameTime.update(listOf(TouchPoint(true, 0, 100, 100), slotsRest[1]), false, 0.0)
        var sameTotal = 0
        for (dx in 1..3) {
            sameTotal += sameTime.update(listOf(TouchPoint(true, 0, 100 + dx, 100), slotsRest[1]), false, 0.0)[0]
        }
        assertEquals(1, sameTotal)

        // unaccelerated raw 3 * 10 = 30 px
        val linear = TouchpadPointer(true, 10.0, false)
        linear.update(listOf(TouchPoint(true, 0, 100, 100), slotsRest[1]), false, 0.0)
        assertEquals(30, linear.update(listOf(TouchPoint(true, 0, 103, 100), slotsRest[1]), false, 10.0)[0])

        // click suppresses press frame + next two frames, 4th frame moves
        val clickPtr = TouchpadPointer(true, 1.0, false)
        clickPtr.update(listOf(TouchPoint(true, 0, 500, 100), slotsRest[1]), false, 0.0)
        assertEquals(0, clickPtr.update(listOf(TouchPoint(true, 0, 510, 100), slotsRest[1]), true, 10.0)[0])
        assertEquals(0, clickPtr.update(listOf(TouchPoint(true, 0, 520, 100), slotsRest[1]), false, 20.0)[0])
        assertEquals(0, clickPtr.update(listOf(TouchPoint(true, 0, 530, 100), slotsRest[1]), false, 30.0)[0])
        assertEquals(10, clickPtr.update(listOf(TouchPoint(true, 0, 540, 100), slotsRest[1]), false, 40.0)[0])

        // slot handoff: first frame on the new slot is still, tracked slot is not stolen by lower slot
        val handoff = TouchpadPointer(true, 1.0, false)
        handoff.update(listOf(TouchPoint(true, 0, 100, 100), slotsRest[1]), false, 0.0)
        assertEquals(10, handoff.update(listOf(TouchPoint(true, 0, 110, 100), TouchPoint(true, 1, 500, 500)), false, 10.0)[0])
        assertEquals(0, handoff.update(listOf(TouchPoint(false, 0, 0, 0), TouchPoint(true, 1, 500, 500)), false, 20.0)[0])
        assertEquals(20, handoff.update(listOf(TouchPoint(false, 0, 0, 0), TouchPoint(true, 1, 520, 500)), false, 30.0)[0])
        assertEquals(0, handoff.update(slotsRest, false, 40.0)[0])
        assertEquals(0, handoff.update(listOf(TouchPoint(true, 1, 600, 500), slotsRest[1]), false, 50.0)[0])
    }

    @Test
    fun stickMouseScrollAndGyroAlgorithms() {
        val stick = StickMousePointer(true, 7.0, 6)
        assertEquals(7, stick.update(255, 128)[0])
        assertEquals(-7, stick.update(0, 128)[0])
        assertEquals(0, stick.update(128, 128)[0])
        assertEquals(0, stick.update(133, 128)[0])
        assertEquals(0, stick.update(128, 133)[1])
        var emitted = 0
        for (i in 0 until 40) emitted += stick.update(134, 128)[0]
        assertTrue(emitted > 0)
        assertEquals(0, stick.update(128, 128)[0])
        val disabledStick = StickMousePointer(false, 7.0, 6)
        assertEquals(0, disabledStick.update(255, 128)[0])

        val scroll = ScrollPointer(20, 1.0, true)
        val first = scroll.update(128, 0, 0.0)
        assertEquals(120, first[1])
        assertEquals(0, first[0])
        assertEquals(0, scroll.update(128, 0, 10.0)[1])
        assertEquals(120, scroll.update(128, 0, 30.0)[1])
        assertEquals(0, scroll.update(128, 128, 40.0)[1])
        assertEquals(120, scroll.update(128, 0, 50.0)[1])
        assertEquals(120, scroll.update(255, 128, 80.0)[0])
        assertEquals(0, scroll.update(128, 128, 90.0)[1])
        val edge = ScrollPointer(20, 1.0, true)
        assertEquals(18, edge.update(128, 108, 0.0)[1])
        assertEquals(0, edge.update(128, 108, 173.0)[1])
        assertEquals(18, edge.update(128, 108, 174.0)[1])
        val noHorizontal = ScrollPointer(20, 1.0, false)
        assertEquals(0, noHorizontal.update(255, 128, 0.0)[0])

        val gyro = GyroPointer(true, 10.0, 2.0, false, false)
        assertEquals(0, gyro.update(0.0, -10.0, 0.0, true, 0.0)[0])
        val move = gyro.update(0.0, -10.0, 0.0, true, 100.0)
        assertEquals(10, move[0])
        assertEquals(0, move[1])
        assertEquals(0, gyro.update(1.0, 1.0, 0.0, true, 200.0)[0])
        assertEquals(0, gyro.update(0.0, -10.0, 0.0, true, 300.0)[0])
        assertEquals(10, gyro.update(0.0, -10.0, 0.0, true, 400.0)[0])
        val gyro2 = GyroPointer(true, 10.0, 2.0, false, false)
        gyro2.update(5.0, 0.0, 0.0, true, 0.0)
        assertEquals(5, gyro2.update(5.0, 0.0, 0.0, true, 100.0)[1])
        gyro2.update(5.0, 0.0, 0.0, false, 200.0)
        assertEquals(0, gyro2.update(5.0, 0.0, 0.0, false, 300.0)[1])
        val inverted = GyroPointer(true, 10.0, 2.0, true, false)
        inverted.update(0.0, -10.0, 0.0, true, 0.0)
        assertEquals(-10, inverted.update(0.0, -10.0, 0.0, true, 100.0)[0])
    }
}
