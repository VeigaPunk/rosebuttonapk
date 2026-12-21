package dev.rosebutton.apk.bridge

data class ControlMapping(
    val control: String,
    val baseRaw: String,
    val baseAction: ResolvedAction?,
    val longRaw: String,
    val longAction: ResolvedAction?,
)

data class FrameOutcome(
    val actions: List<LinkedHashMap<String, Any?>>,
    val pointer: List<LinkedHashMap<String, Any?>>,
)

class ProfileEngine {
    var config: ProfileConfig = ProfileConfig()
        private set
    var activeProfile: Int = 0
        private set
    var mappings: List<Map<String, ControlMapping>> = emptyList()
        private set
    val output = OutputState()
    var calibration: ImuCalibration? = null
    var clockMs: Long = 0
    var androidExecutor: ((String) -> Boolean)? = null
    /** True while earlier Android commands are unfinished: held-button repeats then skip a beat. */
    var androidBusy: (() -> Boolean)? = null
    /** Most recent resolved commands, bounded so a held repeat: action cannot grow it for the process lifetime. */
    val executedAndroidCommands = ArrayDeque<String>()

    private val slots = LinkedHashMap<String, SlotState>()
    private val currentDown = LinkedHashMap<String, Boolean>()
    private val hysteresisL2 = Hysteresis()
    private val hysteresisR2 = Hysteresis()
    private var touchpadPointer = TouchpadPointer()
    private var stickMousePointer = StickMousePointer()
    private var scrollPointer = ScrollPointer()
    private var gyroPointer = GyroPointer()
    private val profileLedMasks = intArrayOf(0x04, 0x0A, 0x1B, 0x1F, 0x15)

    private class SlotState {
        var down = false
        var longStartedAt = 0L
        var longFired = false
        var longBase: ResolvedAction? = null
        var longAction: ResolvedAction? = null
        var holdAction: ResolvedAction? = null
        var repeatAction: ResolvedAction? = null
        var repeatPendingSince: Long? = null
        var repeatPressedAt: Long? = null
        var repeatLastFired: Long? = null
    }

    init {
        for (control in ProfileParser.CONTROL_KEYS) slots[control] = SlotState()
        installConfig(ProfileParser.parse(DefaultProfile.TOML), 0L)
    }

    private fun installConfig(newConfig: ProfileConfig, nowMs: Long) {
        config = newConfig
        activeProfile = 0
        mappings = buildMappings(newConfig)
        clockMs = nowMs
        for (slot in slots.values) resetSlot(slot)
        currentDown.clear()
        hysteresisL2.reset()
        hysteresisR2.reset()
        touchpadPointer = TouchpadPointer(newConfig.touchpad.enabled, newConfig.touchpad.sensitivity, newConfig.touchpad.acceleration)
        stickMousePointer = StickMousePointer(newConfig.stickMouse.enabled, newConfig.stickMouse.sensitivity, newConfig.stickMouse.deadZone)
        scrollPointer = ScrollPointer(newConfig.scroll.deadZone, newConfig.scroll.sensitivity, newConfig.scroll.horizontal)
        gyroPointer = GyroPointer(
            newConfig.gyro.enabled, newConfig.gyro.sensitivity, newConfig.gyro.deadZone,
            newConfig.gyro.invertX, newConfig.gyro.invertY,
        )
        applyProfileOutputs(activeProfile, rumble = false)
    }

    private fun resetSlot(slot: SlotState) {
        slot.down = false
        slot.longStartedAt = 0L
        slot.longFired = false
        slot.longBase = null
        slot.longAction = null
        slot.holdAction = null
        slot.repeatAction = null
        slot.repeatPendingSince = null
        slot.repeatPressedAt = null
        slot.repeatLastFired = null
    }

    private fun buildMappings(cfg: ProfileConfig): List<Map<String, ControlMapping>> {
        val result = ArrayList<Map<String, ControlMapping>>()
        for (slot in 0 until 5) {
            val table = cfg.buttons.getOrNull(slot) ?: LinkedHashMap()
            val map = LinkedHashMap<String, ControlMapping>()
            for (control in ProfileParser.CONTROL_KEYS) {
                val baseRaw = table[control] ?: ""
                val longRaw = table["${control}_long"] ?: ""
                var baseAction = ActionResolver.resolve(baseRaw, cfg.launchers)
                var longAction: ResolvedAction? = null
                if (longRaw.isNotEmpty()) {
                    if (baseAction != null && (baseAction.isHold || baseAction.isRepeat)) {
                        // _long ignored for hold:/repeat: bases.
                    } else {
                        val resolvedLong = ActionResolver.resolve(longRaw, cfg.launchers)
                        if (resolvedLong == null) {
                            // Invalid _long unmaps the whole control (omegag semantics).
                            baseAction = null
                        } else if (!resolvedLong.isLongAllowed) {
                            // _long cannot be profile:/repeat:/hold:; ignore it and keep the base.
                        } else {
                            longAction = resolvedLong
                        }
                    }
                }
                map[control] = ControlMapping(control, baseRaw, baseAction, longRaw, longAction)
            }
            result.add(map)
        }
        return result
    }

    fun loadProfileJson(toml: String, nowMs: Long = clockMs): LinkedHashMap<String, Any?> {
        return try {
            val parsed = ProfileParser.parse(toml)
            installConfig(parsed, nowMs)
            Json.obj("ok" to true, "profile" to parsed.summaryJson(activeProfile))
        } catch (e: ProfileParseException) {
            Json.obj("ok" to false, "code" to "E_PROFILE", "message" to (e.message ?: "profile parse error"))
        }
    }

    fun profileResultJson(): LinkedHashMap<String, Any?> = Json.obj(
        "ok" to true,
        "profile" to config.summaryJson(activeProfile),
        "mappings" to mappingsJson(),
    )

    fun mappingsJson(): List<LinkedHashMap<String, Any?>> {
        val active = mappings.getOrNull(activeProfile) ?: emptyMap()
        val list = ArrayList<LinkedHashMap<String, Any?>>()
        for (control in ProfileParser.CONTROL_KEYS) {
            val m = active[control] ?: ControlMapping(control, "", null, "", null)
            list.add(
                Json.obj(
                    "control" to control,
                    "action_raw" to m.baseRaw,
                    "long_raw" to m.longRaw,
                    "action" to m.baseAction?.toJson(),
                    "long_action" to m.longAction?.toJson(),
                ),
            )
        }
        return list
    }

    fun summaryJson(): LinkedHashMap<String, Any?> = config.summaryJson(activeProfile)

    fun applyProfileOutputs(index: Int, rumble: Boolean) {
        val safeIndex = index.coerceIn(0, 4)
        output.applyPlayerLeds(profileLedMasks[safeIndex], false)
        val rgb = config.profileLightbar.getOrNull(index)
            ?: intArrayOf(config.lightbar.r, config.lightbar.g, config.lightbar.b)
        output.applyLightbar(rgb[0], rgb[1], rgb[2])
        output.changed()
        if (rumble && config.rumble.onProfileSwitch) {
            ForceController.execute(output, "rumble 0 96 60", clockMs)
        }
    }

    private fun changeProfile(action: ResolvedAction): Boolean {
        val count = config.profiles.coerceIn(1, 5)
        val next: Int = when (action.profileChange) {
            "next" -> (activeProfile + 1) % count
            "prev" -> (activeProfile + count - 1) % count
            "select" -> {
                val target = action.profileTarget
                if (target == null || target - 1 !in 0 until count) return false
                target - 1
            }
            else -> return false
        }
        if (next == activeProfile) return false
        activeProfile = next
        applyProfileOutputs(activeProfile, rumble = true)
        return true
    }

    /** Public API backing RosebuttonNative.press / POST /press. */
    fun press(control: String, event: String, durationMs: Long = 0L, nowMs: Long? = null): LinkedHashMap<String, Any?> {
        if (control !in ProfileParser.CONTROL_KEYS) {
            return Json.obj("ok" to false, "code" to "E_ARGUMENT", "message" to "unknown control \"$control\"")
        }
        if (event != "press" && event != "release") {
            return Json.obj("ok" to false, "code" to "E_ARGUMENT", "message" to "event must be press or release")
        }
        val start = nowMs ?: clockMs
        clockMs = start
        val activeBefore = activeProfile
        var fired: ResolvedAction? = null
        val duration = Math.max(0L, durationMs)
        if (event == "press") {
            val firedList = handleControl(control, true, start)
            fired = firedList.lastOrNull()
            if (duration > 0) {
                clockMs = start + duration
                val more = handleControl(control, true, start + duration)
                if (more.isNotEmpty()) fired = more.last()
            }
        } else {
            val slot = slots.getValue(control)
            val releaseAt = start + duration
            clockMs = releaseAt
            if (slot.down && slot.longAction != null && !slot.longFired && duration >= config.longPressMs) {
                val longAct = slot.longAction!!
                slot.longFired = true
                fireAction(longAct)
                fired = longAct
            }
            val released = handleControl(control, false, releaseAt)
            if (released.isNotEmpty() && fired == null) fired = released.last()
        }
        val profileChanged = activeProfile != activeBefore
        val result = Json.obj(
            "ok" to true,
            "control" to control,
            "event" to event,
            "profile" to (activeProfile + 1),
            "action" to fired?.toJson(),
            "android_command" to fired?.androidCommand,
            "bridge_command" to fired?.bridgeCommand,
            "pointer" to fired?.pointer,
        )
        if (profileChanged) {
            result["profile_changed"] = true
            result["profile_after"] = activeProfile + 1
        }
        if (fired?.kind == "mic-toggle") {
            result["mic_muted"] = (((output.common[9].toInt() ushr 4) and 1) == 1)
        }
        return result
    }

    private fun handleControl(control: String, down: Boolean, nowMs: Long): List<ResolvedAction> {
        val slot = slots.getValue(control)
        if (!down && !slot.down) return emptyList()
        val mapping = mappings.getOrNull(activeProfile)?.get(control)
        val wasDown = slot.down
        val fired = ArrayList<ResolvedAction>()
        if (down) {
            if (!wasDown) {
                val base = mapping?.baseAction
                if (mapping?.longAction != null) {
                    slot.longStartedAt = nowMs
                    slot.longFired = false
                    slot.longBase = base
                    slot.longAction = mapping.longAction
                } else if (base != null) {
                    if (base.isProfileSwitch) {
                        if (changeProfile(base)) fired.add(base)
                    } else if (base.isHold) {
                        val pressAction = holdAction(base, pressed = true)
                        slot.holdAction = base
                        fireAction(pressAction)
                        fired.add(pressAction)
                    } else if (base.isRepeat) {
                        slot.repeatAction = base
                        slot.repeatPendingSince = nowMs
                        slot.repeatPressedAt = null
                        slot.repeatLastFired = null
                    } else {
                        fireAction(base)
                        fired.add(base)
                    }
                } else if (control == "touchpad" && config.touchpad.enabled) {
                    val click = syntheticLeftClick()
                    fireAction(click)
                    fired.add(click)
                }
            }
            if (slot.longAction != null && !slot.longFired && nowMs - slot.longStartedAt >= config.longPressMs) {
                val act = slot.longAction!!
                slot.longFired = true
                fireAction(act)
                fired.add(act)
            }
            if (wasDown && slot.repeatAction != null) {
                if (advanceRepeat(slot, nowMs)) {
                    val act = slot.repeatAction!!
                    fireAction(act)
                    fired.add(act)
                }
            }
            slot.down = true
        } else {
            if (wasDown) {
                if (slot.holdAction != null) {
                    val releaseAction = holdAction(slot.holdAction!!, pressed = false)
                    slot.holdAction = null
                    fireAction(releaseAction)
                    fired.add(releaseAction)
                }
                slot.repeatAction = null
                slot.repeatPendingSince = null
                slot.repeatPressedAt = null
                slot.repeatLastFired = null
                if (slot.longAction != null) {
                    val base = slot.longBase
                    val longFired = slot.longFired
                    slot.longAction = null
                    slot.longBase = null
                    slot.longFired = false
                    if (!longFired) {
                        if (base != null) {
                            if (base.isProfileSwitch) {
                                if (changeProfile(base)) fired.add(base)
                            } else {
                                fireAction(base)
                                fired.add(base)
                            }
                        } else if (control == "touchpad" && config.touchpad.enabled) {
                            val click = syntheticLeftClick()
                            fireAction(click)
                            fired.add(click)
                        }
                    }
                }
            }
            slot.down = false
        }
        return fired
    }

    private fun advanceRepeat(slot: SlotState, nowMs: Long): Boolean {
        val pending = slot.repeatPendingSince
        if (pending != null) {
            // Two-frame confirmation; if this frame already reaches 300 ms it fires immediately.
            slot.repeatPressedAt = pending
            slot.repeatPendingSince = null
            slot.repeatLastFired = null
        }
        val pressedAt = slot.repeatPressedAt ?: return false
        if (nowMs - pressedAt < 300) return false
        val last = slot.repeatLastFired
        if (last == null || nowMs - last >= 100) {
            slot.repeatLastFired = nowMs
            return true
        }
        return false
    }

    private fun syntheticLeftClick(): ResolvedAction = ResolvedAction(
        raw = "",
        type = "mouse",
        kind = "click",
        fields = linkedMapOf("button" to "left"),
        pointer = linkedMapOf("dx" to 0, "dy" to 0, "button" to "left"),
    )

    private fun holdAction(action: ResolvedAction, pressed: Boolean): ResolvedAction {
        val button = action.fields["button"] ?: "left"
        return ResolvedAction(
            raw = action.raw,
            type = "mouse",
            kind = "hold",
            fields = linkedMapOf("button" to button),
            pointer = linkedMapOf("dx" to 0, "dy" to 0, "button" to button, "pressed" to pressed),
        )
    }

    private fun fireAction(action: ResolvedAction) {
        when {
            action.type == "seq" -> action.steps?.forEach { fireAction(it) }
            action.isRepeat -> action.inner?.let {
                if (it.androidCommand == null || androidBusy?.invoke() != true) fireAction(it)
            }
            action.isHold || action.kind == "click" -> { /* pointer event is reported in the action JSON */ }
            action.isProfileSwitch -> { /* handled on press edge or short release */ }
            action.kind == "mic-toggle" -> output.toggleMicMute()
            action.androidCommand != null || action.bridgeCommand != null -> {
                action.androidCommand?.let { executeAndroid(it) }
                action.bridgeCommand?.let { executeBridge(it) }
            }
            else -> {
                action.androidCommand?.let { executeAndroid(it) }
                action.bridgeCommand?.let { executeBridge(it) }
            }
        }
    }

    private fun executeAndroid(command: String) {
        if (executedAndroidCommands.size == MAX_EXECUTED_COMMANDS) executedAndroidCommands.removeFirst()
        executedAndroidCommands.addLast(command)
        androidExecutor?.invoke(command)
    }

    private fun executeBridge(command: String) {
        if (command == "mic:toggle") {
            output.toggleMicMute()
            return
        }
        if (command.contains("; ")) {
            for (part in command.split("; ")) executeBridge(part)
            return
        }
        val effective = if (command.startsWith("rumble ") && command.endsWith(" 0")) "rumble stop" else command
        ForceController.execute(output, effective, clockMs)
    }

    /** Inverse of normalizeStick: /127 above centre, /128 below centre. */
    private fun rawFromNormalized(value: Double): Int {
        val scaled = if (value >= 0.0) value * 127.0 else value * 128.0
        return (Math.round(scaled) + 128).toInt().coerceIn(0, 255)
    }

    private fun controlDown(name: String): Boolean {
        val key = name.lowercase()
        if (key == "l2_full") return hysteresisL2.down
        if (key == "r2_full") return hysteresisR2.down
        return currentDown[key] ?: slots[key]?.down ?: false
    }

    /** Feed one decoded input report into the profile state machine, pointer algorithms and output state. */
    fun processInput(input: DecodedInput, nowMs: Long): FrameOutcome {
        clockMs = nowMs
        val rawL2 = (input.fields["left_trigger"] as? Int) ?: Math.round(input.l2 * 255.0).toInt()
        val rawR2 = (input.fields["right_trigger"] as? Int) ?: Math.round(input.r2 * 255.0).toInt()
        val l2Full = hysteresisL2.update(rawL2)
        val r2Full = hysteresisR2.update(rawR2)
        fun ctl(id: String): Boolean = ((input.controls[id] as? Number)?.toInt() ?: 0) == 1
        val downMap = LinkedHashMap<String, Boolean>()
        downMap["l1"] = ctl("shoulder.l1")
        downMap["r1"] = ctl("shoulder.r1")
        downMap["l2"] = ctl("trigger.l2")
        downMap["r2"] = ctl("trigger.r2")
        downMap["l2_full"] = l2Full
        downMap["r2_full"] = r2Full
        downMap["square"] = ctl("face.left")
        downMap["share"] = ctl("meta.create")
        downMap["options"] = ctl("meta.options")
        downMap["cross"] = ctl("face.bottom")
        downMap["circle"] = ctl("face.right")
        downMap["triangle"] = ctl("face.top")
        downMap["l3"] = ctl("stick.l3")
        downMap["r3"] = ctl("stick.r3")
        downMap["ps"] = ctl("meta.ps")
        downMap["touchpad"] = ctl("touchpad.click")
        downMap["mute"] = ctl("mute")
        downMap["dpad_up"] = input.dpad.up
        downMap["dpad_down"] = input.dpad.down
        downMap["dpad_left"] = input.dpad.left
        downMap["dpad_right"] = input.dpad.right
        currentDown.putAll(downMap)

        val fired = ArrayList<LinkedHashMap<String, Any?>>()
        for (control in ProfileParser.CONTROL_KEYS) {
            val actions = handleControl(control, downMap[control] ?: false, nowMs)
            for (a in actions) fired.add(a.toJson())
        }

        val pointerEvents = ArrayList<LinkedHashMap<String, Any?>>()
        val touchDelta = touchpadPointer.update(input.touchSlots, input.touchpadClick, nowMs.toDouble())
        if (touchDelta[0] != 0 || touchDelta[1] != 0) {
            pointerEvents.add(
                Json.obj("type" to "move", "source" to "touchpad", "dx" to touchDelta[0], "dy" to touchDelta[1]),
            )
        }
        val rawLx = (input.fields["left_stick_x"] as? Int) ?: rawFromNormalized(input.lx)
        val rawLy = (input.fields["left_stick_y"] as? Int) ?: rawFromNormalized(input.ly)
        val rawRx = (input.fields["right_stick_x"] as? Int) ?: rawFromNormalized(input.rx)
        val rawRy = (input.fields["right_stick_y"] as? Int) ?: rawFromNormalized(input.ry)
        val stickDelta = stickMousePointer.update(rawLx, rawLy)
        if (stickDelta[0] != 0 || stickDelta[1] != 0) {
            pointerEvents.add(
                Json.obj("type" to "move", "source" to "stick_mouse", "dx" to stickDelta[0], "dy" to stickDelta[1]),
            )
        }
        val scrollDelta = scrollPointer.update(rawRx, rawRy, nowMs.toDouble())
        if (scrollDelta[0] != 0 || scrollDelta[1] != 0) {
            pointerEvents.add(
                Json.obj("type" to "scroll", "source" to "scroll", "horizontal" to scrollDelta[0], "vertical" to scrollDelta[1]),
            )
        }
        if (config.gyro.enabled) {
            val gyro = input.calibrated(calibration).gyroKernelDps
            val activateDown = if (config.gyro.activate.isEmpty()) true else controlDown(config.gyro.activate)
            val gyroDelta = gyroPointer.update(gyro[0], gyro[1], gyro[2], activateDown, nowMs.toDouble())
            if (gyroDelta[0] != 0 || gyroDelta[1] != 0) {
                pointerEvents.add(
                    Json.obj("type" to "move", "source" to "gyro", "dx" to gyroDelta[0], "dy" to gyroDelta[1]),
                )
            }
        }
        return FrameOutcome(fired, pointerEvents)
    }

    private companion object {
        const val MAX_EXECUTED_COMMANDS = 256
    }
}
