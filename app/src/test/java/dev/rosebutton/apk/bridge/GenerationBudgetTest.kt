package dev.rosebutton.apk.bridge

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.util.UUID

class GenerationBudgetTest {
    private val dirs = ArrayList<File>()

    @After
    fun cleanup() {
        dirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun dir(): File {
        val base = File("build/generation-budget-test")
        val dir = File(base, UUID.randomUUID().toString())
        dir.mkdirs()
        dirs.add(dir)
        return dir
    }

    private fun budget(dir: File, now: () -> String = { "2026-12-19T00:00:00Z" }): GenerationBudget =
        GenerationBudget(File(dir, "budget-ledger.json"), now = now)

    private fun expectError(code: String, block: () -> Unit): OpenDesignException {
        try {
            block()
            fail("expected $code")
        } catch (e: OpenDesignException) {
            assertEquals(code, e.code)
            return e
        }
        error("unreachable")
    }

    @Test
    fun defaultBudgetRefusesDirectionButKeepsLegacyImageConfirmOnly() {
        val dir = dir()
        val budget = budget(dir)
        assertEquals(0.0, budget.budgetUsd(), 0.0)
        expectError(OpenDesignCodes.BUDGET_REQUIRED) { budget.checkSubmit(OpenDesignKinds.VIDEO, 0.4) }
        expectError(OpenDesignCodes.BUDGET_REQUIRED) { budget.checkSubmit(OpenDesignKinds.AUDIO_SPEECH, 0.01) }
        budget.checkSubmit(OpenDesignKinds.IMAGE, 0.02)
        assertTrue(budget.entries().isEmpty())
    }

    @Test
    fun budgetExceededUsesRemainingBudgetAndIgnoresFailedEntries() {
        val dir = dir()
        val budget = budget(dir)
        budget.setBudgetUsd(0.5)
        assertEquals(0.5, budget.budgetUsd(), 0.0)
        budget.checkSubmit(OpenDesignKinds.VIDEO, 0.4)
        budget.beginSubmit(OpenDesignKinds.VIDEO, "vid-1", 0.4, "key-1")
        assertEquals(0.4, budget.spentUsd(), 0.0)
        expectError(OpenDesignCodes.BUDGET_EXCEEDED) { budget.checkSubmit(OpenDesignKinds.VIDEO, 0.2) }
        budget.checkSubmit(OpenDesignKinds.VIDEO, 0.1)

        budget.markFailed("key-1", outcomeUnknown = false)
        assertEquals(0.0, budget.spentUsd(), 0.0)
        budget.checkSubmit(OpenDesignKinds.VIDEO, 0.5)

        budget.beginSubmit(OpenDesignKinds.VIDEO, "vid-1", 0.4, "key-2")
        budget.markFailed("key-2", outcomeUnknown = true)
        assertEquals(0.4, budget.spentUsd(), 0.0)
        assertTrue(budget.hasOutcomeUnknown())
        expectError(OpenDesignCodes.BUDGET_EXCEEDED) { budget.checkSubmit(OpenDesignKinds.VIDEO, 0.2) }
        expectError(OpenDesignCodes.OUTCOME_UNKNOWN) { budget.assertNoOutcomeUnknown() }
    }

    @Test
    fun preSubmitLedgerRecordsFreshIdempotencyKeyAndTransitions() {
        val dir = dir()
        val budget = budget(dir)
        budget.setBudgetUsd(1.0)
        val entry = budget.beginSubmit(OpenDesignKinds.VIDEO, "vid-1", 0.4, "key-abc")
        assertEquals("submitting", entry.status)
        val ledgerFile = File(dir, "budget-ledger.json")
        assertTrue(ledgerFile.isFile)
        val raw = OpenDesignJson.parseObject(ledgerFile.readText())
        @Suppress("UNCHECKED_CAST")
        val ledger = raw["ledger"] as List<Map<String, Any?>>
        assertEquals(1, ledger.size)
        val record = ledger[0]
        assertEquals(listOf("at", "kind", "model", "estimated_usd", "idempotency_key", "status"), record.keys.toList())
        assertEquals("2026-12-19T00:00:00Z", record["at"])
        assertEquals("video", record["kind"])
        assertEquals("vid-1", record["model"])
        assertEquals(0.4, record["estimated_usd"] as Double, 0.0)
        assertEquals("key-abc", record["idempotency_key"])
        assertEquals("submitting", record["status"])

        budget.markSubmitted("key-abc", "task-1")
        val state = budget.stateMap()
        assertEquals(true, state["ok"])
        assertEquals(1.0, state["budget_usd"] as Double, 0.0)
        assertEquals(0.4, state["spent_usd"] as Double, 0.0)
        @Suppress("UNCHECKED_CAST")
        val entries = state["ledger"] as List<Map<String, Any?>>
        assertEquals("submitted", entries[0]["status"])
        assertEquals("task-1", entries[0]["task_id"])

        // Persistence across instances.
        val reloaded = budget(dir)
        assertEquals("submitted", reloaded.entries().single().status)
        assertEquals("task-1", reloaded.entries().single().taskId)
        assertFalse(reloaded.hasOutcomeUnknown())

        // A task that later reports outcome_unknown flips its ledger entry into the stop gate.
        reloaded.beginSubmit(OpenDesignKinds.VIDEO, "vid-1", 0.4, "key-2")
        reloaded.markSubmitted("key-2", "task-2")
        reloaded.markOutcomeUnknownByTask("task-2")
        assertEquals("outcome_unknown", reloaded.entries().last().status)
        assertTrue(reloaded.hasOutcomeUnknown())
        expectError(OpenDesignCodes.OUTCOME_UNKNOWN) { reloaded.assertNoOutcomeUnknown() }
    }

    @Test
    fun invalidBudgetValuesAndUnknownKeysAreRejected() {
        val dir = dir()
        val budget = budget(dir)
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) { budget.setBudgetUsd(-1.0) }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) { budget.setBudgetUsd(Double.NaN) }
        budget.setBudgetUsd(0.0)
        assertEquals(0.0, budget.budgetUsd(), 0.0)
        assertNull(budget.entries().firstOrNull())
    }
}
