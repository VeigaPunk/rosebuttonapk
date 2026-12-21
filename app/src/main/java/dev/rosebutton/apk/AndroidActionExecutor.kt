package dev.rosebutton.apk

import android.util.Log
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Runs resolved Android profile commands through `su -c <command>` when root is available. Commands run
 * in order on a background thread: `su` may take seconds and callers hold the bridge lock.
 */
object AndroidActionExecutor {
    @Volatile private var suChecked = false
    @Volatile private var suAvailable = false
    private val queue = SerialCommandQueue("rosebutton-su", MAX_BACKLOG, ::execute)

    /** True while an earlier command is still running or waiting. */
    val busy: Boolean get() = queue.busy

    fun enqueue(command: String): Boolean {
        val queued = queue.offer(command)
        if (!queued) Log.w("Rosebutton", "su backlog full; command dropped: $command")
        return queued
    }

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

    private fun execute(command: String) {
        if (command.isBlank()) return
        if (!isSuAvailable()) {
            Log.i("Rosebutton", "su unavailable; resolved command not executed: $command")
            return
        }
        try {
            val process = ProcessBuilder("su", "-c", command).redirectErrorStream(true).start()
            // Drain while waiting: a command that fills the pipe would otherwise block until the timeout.
            val output = StringBuilder()
            val reader = Thread({
                try {
                    process.inputStream.bufferedReader().forEachLine { line ->
                        if (output.length < MAX_LOGGED_OUTPUT) output.append(line).append('\n')
                    }
                } catch (_: IOException) {
                }
            }, "rosebutton-su-output").apply { isDaemon = true; start() }
            if (!process.waitFor(3, TimeUnit.SECONDS)) {
                process.destroyForcibly()
                Log.w("Rosebutton", "su command timed out: $command")
                return
            }
            val exit = process.exitValue()
            if (exit != 0) {
                reader.join(200)
                val text = if (reader.isAlive) "" else output.toString().trim()
                Log.w("Rosebutton", "su command failed ($exit): $command: $text")
            }
        } catch (t: Throwable) {
            Log.w("Rosebutton", "su command error: $command: ${t.message}")
        }
    }

    private const val MAX_BACKLOG = 64
    private const val MAX_LOGGED_OUTPUT = 2048
}
