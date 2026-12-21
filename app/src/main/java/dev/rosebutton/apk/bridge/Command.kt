package dev.rosebutton.apk.bridge

sealed class BridgeCommand {
    data class Rumble(val left: Int, val right: Int, val durationMs: Int, val version: String) : BridgeCommand()
    data class RumbleStop(val unused: Int = 0) : BridgeCommand()
    data class Trigger(val side: String, val effect: TriggerEffect) : BridgeCommand()
    data class Lightbar(val r: Int, val g: Int, val b: Int) : BridgeCommand()
    data class PlayerLeds(val mask: Int, val instant: Boolean) : BridgeCommand()
    data class HapticPower(val level: Int) : BridgeCommand()
    data class AudioPath(val path: String) : BridgeCommand()
    data class AudioSpeakerVolume(val volume: Int) : BridgeCommand()
    data class AudioHeadphoneVolume(val volume: Int) : BridgeCommand()
    data class AudioPreamp(val gain: Int) : BridgeCommand()
    data class Mic(val action: String) : BridgeCommand()
    data class StopAll(val unused: Int = 0) : BridgeCommand()
}

sealed class CommandParseResult {
    data class Ok(val command: BridgeCommand) : CommandParseResult()
    data class Err(val code: String, val message: String) : CommandParseResult()
}

object CommandParser {
    private val INT_RE = Regex("^-?[0-9]+$")
    private val WHITESPACE_RE = Regex("\\s+")

    fun parse(line: String): CommandParseResult {
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return CommandParseResult.Err("E_EMPTY", "empty command")
        val tokens = trimmed.split(WHITESPACE_RE)
        return when (tokens[0]) {
            "rumble" -> parseRumble(tokens)
            "trigger" -> parseTrigger(tokens)
            "lightbar" -> parseLightbar(tokens)
            "player-leds" -> parsePlayerLeds(tokens)
            "haptic-power" -> parseHapticPower(tokens)
            "audio" -> parseAudio(tokens)
            "mic" -> parseMic(tokens)
            "stop-all" -> {
                if (tokens.size != 1) CommandParseResult.Err("E_SYNTAX", "stop-all takes no arguments")
                else CommandParseResult.Ok(BridgeCommand.StopAll())
            }
            else -> CommandParseResult.Err("E_UNKNOWN", "unknown command \"${tokens[0]}\"")
        }
    }

    private fun parseInt(token: String, name: String, min: Int, max: Int): Any {
        if (!INT_RE.matches(token)) return CommandParseResult.Err("E_SYNTAX", "invalid integer for $name: \"$token\"")
        val value = token.toLongOrNull() ?: return CommandParseResult.Err("E_RANGE", "$name out of range: \"$token\"")
        if (value < 0 || value < min || value > max) {
            return CommandParseResult.Err("E_RANGE", "$name must be $min..$max, got $token")
        }
        return value.toInt()
    }

    private fun err(result: Any): CommandParseResult.Err? = result as? CommandParseResult.Err

    private fun parseRumble(tokens: List<String>): CommandParseResult {
        if (tokens.size < 2) return CommandParseResult.Err("E_SYNTAX", "rumble requires arguments")
        if (tokens[1] == "stop") {
            if (tokens.size != 2) return CommandParseResult.Err("E_SYNTAX", "rumble stop takes no arguments")
            return CommandParseResult.Ok(BridgeCommand.RumbleStop())
        }
        if (tokens.size != 4 && tokens.size != 5) {
            return CommandParseResult.Err("E_SYNTAX", "usage: rumble <left> <right> <duration_ms> [v1|v2]")
        }
        val left = parseInt(tokens[1], "left", 0, 255).also { err(it)?.let { return it } } as Int
        val right = parseInt(tokens[2], "right", 0, 255).also { err(it)?.let { return it } } as Int
        val duration = parseInt(tokens[3], "duration_ms", 1, 65535).also { err(it)?.let { return it } } as Int
        var version = "v2"
        if (tokens.size == 5) {
            if (tokens[4] != "v1" && tokens[4] != "v2") {
                return CommandParseResult.Err("E_ARGUMENT", "rumble version must be v1 or v2, got \"${tokens[4]}\"")
            }
            version = tokens[4]
        }
        return CommandParseResult.Ok(BridgeCommand.Rumble(left, right, duration, version))
    }

    private fun parseTrigger(tokens: List<String>): CommandParseResult {
        if (tokens.size < 3) return CommandParseResult.Err("E_SYNTAX", "trigger requires a side and mode")
        val side = tokens[1]
        if (side != "l2" && side != "r2") {
            return CommandParseResult.Err("E_ARGUMENT", "trigger side must be l2 or r2, got \"$side\"")
        }
        val mode = tokens[2]
        val effect: TriggerEffect
        when (mode) {
            "off" -> {
                if (tokens.size != 3) return CommandParseResult.Err("E_SYNTAX", "trigger $side off takes no arguments")
                effect = TriggerEffect.OFF
            }
            "feedback" -> {
                if (tokens.size != 5) return CommandParseResult.Err("E_SYNTAX", "usage: trigger <l2|r2> feedback <mask> <strength>")
                val mask = parseInt(tokens[3], "mask", 0, 1023).also { err(it)?.let { return it } } as Int
                val strength = parseInt(tokens[4], "strength", 0, 7).also { err(it)?.let { return it } } as Int
                effect = TriggerEffect("feedback", mask = mask, strength = strength)
            }
            "weapon" -> {
                if (tokens.size != 6) return CommandParseResult.Err("E_SYNTAX", "usage: trigger <l2|r2> weapon <start> <end> <strength>")
                val start = parseInt(tokens[3], "start", 0, 9).also { err(it)?.let { return it } } as Int
                val end = parseInt(tokens[4], "end", 0, 9).also { err(it)?.let { return it } } as Int
                val strength = parseInt(tokens[5], "strength", 1, 8).also { err(it)?.let { return it } } as Int
                effect = TriggerEffect("weapon", start = start, end = end, strength = strength)
            }
            "vibration" -> {
                if (tokens.size != 6) return CommandParseResult.Err("E_SYNTAX", "usage: trigger <l2|r2> vibration <mask> <amplitude> <frequency>")
                val mask = parseInt(tokens[3], "mask", 0, 1023).also { err(it)?.let { return it } } as Int
                val amplitude = parseInt(tokens[4], "amplitude", 0, 7).also { err(it)?.let { return it } } as Int
                val frequency = parseInt(tokens[5], "frequency", 0, 255).also { err(it)?.let { return it } } as Int
                effect = TriggerEffect("vibration", mask = mask, amplitude = amplitude, frequency = frequency)
            }
            "simple-feedback" -> {
                if (tokens.size != 5) return CommandParseResult.Err("E_SYNTAX", "usage: trigger <l2|r2> simple-feedback <position> <strength>")
                val position = parseInt(tokens[3], "position", 0, 9).also { err(it)?.let { return it } } as Int
                val strength = parseInt(tokens[4], "strength", 0, 7).also { err(it)?.let { return it } } as Int
                effect = TriggerEffect("simple-feedback", position = position, strength = strength)
            }
            "simple-weapon" -> {
                if (tokens.size != 6) return CommandParseResult.Err("E_SYNTAX", "usage: trigger <l2|r2> simple-weapon <start> <end> <strength>")
                val start = parseInt(tokens[3], "start", 0, 9).also { err(it)?.let { return it } } as Int
                val end = parseInt(tokens[4], "end", 0, 9).also { err(it)?.let { return it } } as Int
                val strength = parseInt(tokens[5], "strength", 0, 7).also { err(it)?.let { return it } } as Int
                effect = TriggerEffect("simple-weapon", start = start, end = end, strength = strength)
            }
            else -> return CommandParseResult.Err("E_UNKNOWN", "unknown trigger mode \"$mode\"")
        }
        return CommandParseResult.Ok(BridgeCommand.Trigger(side, effect))
    }

    private fun parseLightbar(tokens: List<String>): CommandParseResult {
        if (tokens.size != 4) return CommandParseResult.Err("E_SYNTAX", "usage: lightbar <r> <g> <b>")
        val r = parseInt(tokens[1], "r", 0, 255).also { err(it)?.let { return it } } as Int
        val g = parseInt(tokens[2], "g", 0, 255).also { err(it)?.let { return it } } as Int
        val b = parseInt(tokens[3], "b", 0, 255).also { err(it)?.let { return it } } as Int
        return CommandParseResult.Ok(BridgeCommand.Lightbar(r, g, b))
    }

    private fun parsePlayerLeds(tokens: List<String>): CommandParseResult {
        if (tokens.size != 2 && tokens.size != 3) {
            return CommandParseResult.Err("E_SYNTAX", "usage: player-leds <mask> [instant]")
        }
        val mask = parseInt(tokens[1], "mask", 0, 31).also { err(it)?.let { return it } } as Int
        var instant = false
        if (tokens.size == 3) {
            if (tokens[2] != "instant") {
                return CommandParseResult.Err("E_ARGUMENT", "player-leds option must be instant, got \"${tokens[2]}\"")
            }
            instant = true
        }
        return CommandParseResult.Ok(BridgeCommand.PlayerLeds(mask, instant))
    }

    private fun parseHapticPower(tokens: List<String>): CommandParseResult {
        if (tokens.size != 2) return CommandParseResult.Err("E_SYNTAX", "usage: haptic-power <level>")
        val level = parseInt(tokens[1], "level", 0, 7).also { err(it)?.let { return it } } as Int
        return CommandParseResult.Ok(BridgeCommand.HapticPower(level))
    }

    private fun parseMic(tokens: List<String>): CommandParseResult {
        if (tokens.size != 2) return CommandParseResult.Err("E_SYNTAX", "usage: mic <toggle|mute|unmute>")
        val action = tokens[1]
        if (action != "toggle" && action != "mute" && action != "unmute") {
            return CommandParseResult.Err("E_ARGUMENT", "mic action must be toggle, mute or unmute, got \"$action\"")
        }
        return CommandParseResult.Ok(BridgeCommand.Mic(action))
    }

    private fun parseAudio(tokens: List<String>): CommandParseResult {
        if (tokens.size < 2) return CommandParseResult.Err("E_SYNTAX", "audio requires a subcommand")
        return when (tokens[1]) {
            "path" -> {
                if (tokens.size != 3) return CommandParseResult.Err("E_SYNTAX", "usage: audio path <headphones|speaker>")
                val path = tokens[2]
                if (path != "headphones" && path != "speaker") {
                    return CommandParseResult.Err("E_ARGUMENT", "audio path must be headphones or speaker, got \"$path\"")
                }
                CommandParseResult.Ok(BridgeCommand.AudioPath(path))
            }
            "speaker-volume" -> {
                if (tokens.size != 3) return CommandParseResult.Err("E_SYNTAX", "usage: audio speaker-volume <0..255>")
                val v = parseInt(tokens[2], "speaker_volume", 0, 255).also { err(it)?.let { return it } } as Int
                CommandParseResult.Ok(BridgeCommand.AudioSpeakerVolume(v))
            }
            "headphone-volume" -> {
                if (tokens.size != 3) return CommandParseResult.Err("E_SYNTAX", "usage: audio headphone-volume <0..127>")
                val v = parseInt(tokens[2], "headphone_volume", 0, 127).also { err(it)?.let { return it } } as Int
                CommandParseResult.Ok(BridgeCommand.AudioHeadphoneVolume(v))
            }
            "preamp" -> {
                if (tokens.size != 3) return CommandParseResult.Err("E_SYNTAX", "usage: audio preamp <0..7>")
                val v = parseInt(tokens[2], "preamp", 0, 7).also { err(it)?.let { return it } } as Int
                CommandParseResult.Ok(BridgeCommand.AudioPreamp(v))
            }
            else -> CommandParseResult.Err("E_UNKNOWN", "unknown audio subcommand \"${tokens[1]}\"")
        }
    }
}

object ForceController {
    data class Applied(
        val result: LinkedHashMap<String, Any?>,
        val interpretationKind: String,
        val summary: String,
    )

    /** Execute one strict command against the output state; returns the contract command result JSON map. */
    fun execute(state: OutputState, line: String, nowMs: Long): LinkedHashMap<String, Any?> {
        return when (val parsed = CommandParser.parse(line)) {
            is CommandParseResult.Err -> Json.obj("ok" to false, "code" to parsed.code, "message" to parsed.message)
            is CommandParseResult.Ok -> apply(state, parsed.command, line, nowMs)
        }
    }

    fun apply(state: OutputState, command: BridgeCommand, rawLine: String, nowMs: Long): LinkedHashMap<String, Any?> {
        val args = LinkedHashMap<String, Any?>()
        val detail = LinkedHashMap<String, Any?>()
        var durationMs: Int? = null
        val name: String
        val kind: String
        val summary: String

        when (command) {
            is BridgeCommand.Rumble -> {
                name = "rumble"
                kind = "rumble"
                durationMs = command.durationMs
                args["left"] = command.left
                args["right"] = command.right
                args["version"] = command.version
                state.applyRumble(command.left, command.right, command.version)
                detail["left"] = command.left
                detail["right"] = command.right
                detail["duration_ms"] = command.durationMs
                detail["version"] = command.version
                summary = "rumble left=${command.left} right=${command.right} for ${command.durationMs} ms (${command.version})"
            }
            is BridgeCommand.RumbleStop -> {
                name = "rumble"
                kind = "rumble"
                durationMs = 0
                args["stop"] = true
                state.applyRumble(0, 0, "v2")
                detail["stop"] = true
                detail["left"] = 0
                detail["right"] = 0
                summary = "rumble stop"
            }
            is BridgeCommand.Trigger -> {
                name = "trigger"
                kind = "trigger"
                args["side"] = command.side
                args["mode"] = command.effect.mode
                val eff = command.effect
                when (eff.mode) {
                    "feedback" -> { args["mask"] = eff.mask; args["strength"] = eff.strength }
                    "vibration" -> { args["mask"] = eff.mask; args["amplitude"] = eff.amplitude; args["frequency"] = eff.frequency }
                    "weapon" -> { args["start"] = eff.start; args["end"] = eff.end; args["strength"] = eff.strength }
                    "simple-feedback" -> { args["position"] = eff.position; args["strength"] = eff.strength }
                    "simple-weapon" -> { args["start"] = eff.start; args["end"] = eff.end; args["strength"] = eff.strength }
                }
                state.applyTrigger(command.side, eff)
                detail["side"] = command.side
                detail["effect"] = TriggerEffectCodec.toJson(eff)
                summary = when (eff.mode) {
                    "off" -> "${command.side} trigger off"
                    "feedback" -> "${command.side} trigger feedback mask=0x${(eff.mask ?: 0).toString(16)} strength=${eff.strength}"
                    "weapon" -> "${command.side} trigger weapon zones ${eff.start}-${eff.end} strength=${eff.strength}"
                    "vibration" -> "${command.side} trigger vibration mask=0x${(eff.mask ?: 0).toString(16)} amplitude=${eff.amplitude} frequency=${eff.frequency} Hz"
                    "simple-feedback" -> "${command.side} trigger simple-feedback position=${eff.position} strength=${eff.strength}"
                    else -> "${command.side} trigger simple-weapon zones ${eff.start}-${eff.end} strength=${eff.strength}"
                }
            }
            is BridgeCommand.Lightbar -> {
                name = "lightbar"
                kind = "lightbar"
                args["r"] = command.r
                args["g"] = command.g
                args["b"] = command.b
                state.applyLightbar(command.r, command.g, command.b)
                detail["red"] = command.r
                detail["green"] = command.g
                detail["blue"] = command.b
                summary = "lightbar rgb(${command.r}, ${command.g}, ${command.b})"
            }
            is BridgeCommand.PlayerLeds -> {
                name = "player-leds"
                kind = "player-leds"
                args["mask"] = command.mask
                args["instant"] = command.instant
                state.applyPlayerLeds(command.mask, command.instant)
                detail["mask"] = command.mask
                detail["instant"] = command.instant
                summary = "player LEDs mask 0x${command.mask.toString(16).padStart(2, '0')}${if (command.instant) " instant" else ""}"
            }
            is BridgeCommand.HapticPower -> {
                name = "haptic-power"
                kind = "haptic-power"
                args["level"] = command.level
                state.applyHapticPower(command.level)
                detail["level"] = command.level
                summary = "haptic power level ${command.level}"
            }
            is BridgeCommand.AudioPath -> {
                name = "audio"
                kind = "audio"
                args["path"] = command.path
                state.applyAudioPath(command.path)
                detail["path"] = command.path
                summary = "audio path ${command.path}"
            }
            is BridgeCommand.AudioSpeakerVolume -> {
                name = "audio"
                kind = "audio"
                args["speaker_volume"] = command.volume
                state.applySpeakerVolume(command.volume)
                detail["speaker_volume"] = command.volume
                summary = "audio speaker volume ${command.volume}"
            }
            is BridgeCommand.AudioHeadphoneVolume -> {
                name = "audio"
                kind = "audio"
                args["headphone_volume"] = command.volume
                state.applyHeadphoneVolume(command.volume)
                detail["headphone_volume"] = command.volume
                summary = "audio headphone volume ${command.volume}"
            }
            is BridgeCommand.AudioPreamp -> {
                name = "audio"
                kind = "audio"
                args["preamp"] = command.gain
                state.applyPreamp(command.gain)
                detail["preamp_gain"] = command.gain
                summary = "audio preamp gain ${command.gain}"
            }
            is BridgeCommand.Mic -> {
                name = "mic"
                kind = "mic"
                args["action"] = command.action
                val muted = state.applyMic(command.action)
                detail["action"] = command.action
                detail["muted"] = muted
                detail["mic_volume"] = state.micVolume()
                summary = "mic ${if (muted) "muted" else "unmuted"} (mic_volume=${state.micVolume()})"
            }
            is BridgeCommand.StopAll -> {
                name = "stop-all"
                kind = "stop-all"
                state.applyStopAll()
                detail["motors"] = 0
                detail["triggers"] = "off"
                summary = "stop all force outputs"
            }
        }

        state.changed()
        if (command is BridgeCommand.Rumble) state.rumbleStarted(command.durationMs)
        if (command is BridgeCommand.RumbleStop || command is BridgeCommand.StopAll) state.rumbleStarted(0)
        val (usb, bt) = state.buildFrames()
        val usbHex = Hex.encode(usb)
        val btHex = Hex.encode(bt)
        val commandJson = LinkedHashMap<String, Any?>()
        commandJson["name"] = name
        commandJson["args"] = args
        if (durationMs != null) commandJson["duration_ms"] = durationMs
        val interpretation = Json.obj("kind" to kind, "summary" to summary, "detail" to detail)
        val result = Json.obj(
            "ok" to true,
            "command" to commandJson,
            "interpretation" to interpretation,
            "wire_hex" to usbHex,
            "wire_bt_hex" to btHex,
            "valid_flags" to state.validFlagsJson(),
        )
        state.recordCommand(rawLine.trim(), usbHex, nowMs, result)
        return result
    }
}
