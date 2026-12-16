package dev.rosebutton.apk

import android.util.Log
import java.util.concurrent.TimeUnit

/** Runs resolved Android profile commands through `su -c <command>` when root is available. */
object AndroidActionExecutor {
    @Volatile private var suChecked = false
    @Volatile private var suAvailable = false

    fun isSuAvailable(): Boolean {
        if (suChecked) return suAvailable
        synchronized(this) {
            if (suChecked) return suAvailable
            suAvailable = try {
                val process = ProcessBuilder("su", "-c", "id").redirectErrorStream(true).start()
                val finished = process.waitFor(1500, TimeUnit.MILLISECONDS)
                if (!finished) process.destroyForcibly()
                finished && process.exitValue() == 0
            } catch (t: Throwable) {
                false
            }
            suChecked = true
            return suAvailable
        }
    }

    fun execute(command: String): Boolean {
        if (command.isBlank()) return false
        if (!isSuAvailable()) {
            Log.i("Rosebutton", "su unavailable; resolved command not executed: $command")
            return false
        }
        return try {
            val process = ProcessBuilder("su", "-c", command).redirectErrorStream(true).start()
            val finished = process.waitFor(3, TimeUnit.SECONDS)
            if (!finished) {
                process.destroyForcibly()
                Log.w("Rosebutton", "su command timed out: $command")
                return false
            }
            val output = try {
                process.inputStream.bufferedReader().use { it.readText() }
            } catch (t: Throwable) {
                ""
            }
            val ok = process.exitValue() == 0
            if (!ok) Log.w("Rosebutton", "su command failed (${process.exitValue()}): $command: ${output.trim()}")
            ok
        } catch (t: Throwable) {
            Log.w("Rosebutton", "su command error: $command: ${t.message}")
            false
        }
    }
}
