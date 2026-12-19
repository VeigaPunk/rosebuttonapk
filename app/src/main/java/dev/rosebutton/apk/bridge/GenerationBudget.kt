package dev.rosebutton.apk.bridge

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * Pure-JVM paid-submission budget and pre-submit ledger.
 *
 * The ledger file records one entry per paid POST attempt before the request is sent:
 * `{at, kind, model, estimated_usd, idempotency_key, status}` where status moves from
 * `submitting` to `submitted` (with `task_id`) or `failed`/`outcome_unknown`. The
 * `outcome_unknown` state is a stop gate: no automatic retry or re-charge is allowed.
 *
 * Legacy image submits keep confirm-only behavior; direction media submits require a
 * positive configured budget (`budget_required`) and are refused when the estimate would
 * exceed the remaining budget (`budget_exceeded`).
 */
class GenerationBudget(
    private val ledgerFile: File,
    private val budgetFile: File = File(ledgerFile.parentFile ?: File("."), "budget.json"),
    private val now: () -> String = { OpenDesignSidecar.utcNow() },
) {
    data class Entry(
        val at: String,
        val kind: String,
        val model: String,
        val estimatedUsd: Double?,
        val idempotencyKey: String,
        val status: String,
        val taskId: String? = null,
    ) {
        fun toMap(): LinkedHashMap<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            out["at"] = at
            out["kind"] = kind
            out["model"] = model
            out["estimated_usd"] = estimatedUsd
            out["idempotency_key"] = idempotencyKey
            out["status"] = status
            if (taskId != null) out["task_id"] = taskId
            return out
        }
    }

    private fun nowSafe(): String = try {
        OpenDesignSidecar.utcTimestamp(now())
    } catch (_: Throwable) {
        OpenDesignSidecar.utcNow()
    }

    private fun readEntries(): List<Entry> {
        if (!ledgerFile.isFile) return emptyList()
        val root = try {
            OpenDesignJson.parseObject(ledgerFile.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            return emptyList()
        }
        val list = OpenDesignParse.asList(root["ledger"]) ?: return emptyList()
        val out = ArrayList<Entry>()
        for (item in list) {
            val map = OpenDesignParse.asMap(item) ?: continue
            val at = OpenDesignParse.asString(map["at"]) ?: continue
            val kind = OpenDesignParse.asString(map["kind"]) ?: continue
            val model = OpenDesignParse.asString(map["model"]) ?: continue
            val key = OpenDesignParse.asString(map["idempotency_key"]) ?: continue
            val status = OpenDesignParse.asString(map["status"]) ?: continue
            out.add(
                Entry(
                    at = at,
                    kind = kind,
                    model = model,
                    estimatedUsd = OpenDesignParse.asDouble(map["estimated_usd"]),
                    idempotencyKey = key,
                    status = status,
                    taskId = OpenDesignParse.asString(map["task_id"]),
                ),
            )
        }
        return out
    }

    private fun writeEntries(entries: List<Entry>) {
        val root = Json.obj(
            "schema" to LEDGER_SCHEMA,
            "ledger" to entries.map { it.toMap() },
        )
        writeAtomic(ledgerFile, Json.stringify(root))
    }

    @Synchronized
    fun entries(): List<Entry> = readEntries()

    @Synchronized
    fun budgetUsd(): Double {
        if (!budgetFile.isFile) return 0.0
        return try {
            val root = OpenDesignJson.parseObject(budgetFile.readText(Charsets.UTF_8))
            val value = OpenDesignParse.asDouble(root["budget_usd"]) ?: 0.0
            if (value.isFinite() && value >= 0.0) value else 0.0
        } catch (_: Throwable) {
            0.0
        }
    }

    @Synchronized
    fun setBudgetUsd(value: Double) {
        if (!value.isFinite() || value < 0.0) invalid("budget_usd must be a non-negative number")
        writeAtomic(
            budgetFile,
            Json.stringify(Json.obj("schema" to BUDGET_SCHEMA, "budget_usd" to value)),
        )
    }

    @Synchronized
    fun spentUsd(): Double {
        var total = 0.0
        for (entry in readEntries()) {
            if (entry.status in SPENDING_STATUSES) total += entry.estimatedUsd ?: 0.0
        }
        return total
    }

    @Synchronized
    fun hasOutcomeUnknown(): Boolean = readEntries().any { it.status == "outcome_unknown" }

    @Synchronized
    fun assertNoOutcomeUnknown() {
        if (hasOutcomeUnknown()) {
            throw OpenDesignException(
                OpenDesignCodes.OUTCOME_UNKNOWN,
                "submission outcome unknown; check the original task before resubmitting",
            )
        }
    }

    @Synchronized
    fun checkSubmit(kind: String, estimatedUsd: Double?) {
        if (kind == OpenDesignKinds.IMAGE) return
        val budget = budgetUsd()
        if (budget <= 0.0) {
            throw OpenDesignException(
                OpenDesignCodes.BUDGET_REQUIRED,
                "paid submission requires a configured budget",
            )
        }
        if (estimatedUsd == null) {
            throw OpenDesignException(
                OpenDesignCodes.BUDGET_EXCEEDED,
                "estimated cost is unavailable; refusing paid submission",
            )
        }
        val remaining = budget - spentUsd()
        if (estimatedUsd > remaining + 1e-9) {
            throw OpenDesignException(
                OpenDesignCodes.BUDGET_EXCEEDED,
                "estimated cost exceeds the remaining budget",
            )
        }
    }

    @Synchronized
    fun beginSubmit(kind: String, model: String, estimatedUsd: Double?, idempotencyKey: String): Entry {
        val entry = Entry(
            at = nowSafe(),
            kind = kind,
            model = model,
            estimatedUsd = estimatedUsd,
            idempotencyKey = idempotencyKey,
            status = "submitting",
        )
        writeEntries(readEntries() + entry)
        return entry
    }

    @Synchronized
    fun markSubmitted(idempotencyKey: String, taskId: String) {
        val entries = readEntries().toMutableList()
        val index = entries.indexOfLast { it.idempotencyKey == idempotencyKey }
        if (index < 0) return
        entries[index] = entries[index].copy(status = "submitted", taskId = taskId)
        writeEntries(entries)
    }

    @Synchronized
    fun markFailed(idempotencyKey: String, outcomeUnknown: Boolean) {
        val entries = readEntries().toMutableList()
        val index = entries.indexOfLast { it.idempotencyKey == idempotencyKey }
        if (index < 0) return
        entries[index] = entries[index].copy(status = if (outcomeUnknown) "outcome_unknown" else "failed")
        writeEntries(entries)
    }

    @Synchronized
    fun markOutcomeUnknownByTask(taskId: String) {
        val entries = readEntries().toMutableList()
        val index = entries.indexOfLast { it.taskId == taskId }
        if (index < 0) return
        if (entries[index].status == "outcome_unknown") return
        entries[index] = entries[index].copy(status = "outcome_unknown")
        writeEntries(entries)
    }

    @Synchronized
    fun stateMap(): LinkedHashMap<String, Any?> = Json.obj(
        "ok" to true,
        "budget_usd" to budgetUsd(),
        "spent_usd" to spentUsd(),
        "ledger" to readEntries().map { it.toMap() },
    )

    private fun writeAtomic(target: File, text: String) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, ".${target.name}.${UUID.randomUUID()}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
                out.fd.sync()
            }
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } catch (_: IOException) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not write budget state")
        } finally {
            runCatching { Files.deleteIfExists(tmp.toPath()) }
        }
    }

    companion object {
        const val LEDGER_SCHEMA = "rosebutton.opendesign.budget-ledger.v1"
        const val BUDGET_SCHEMA = "rosebutton.opendesign.budget.v1"
        private val SPENDING_STATUSES = setOf("submitting", "submitted", "outcome_unknown")
    }
}
