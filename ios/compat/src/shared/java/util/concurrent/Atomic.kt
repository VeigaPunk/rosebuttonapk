@file:OptIn(kotlin.concurrent.atomics.ExperimentalAtomicApi::class)

package java.util.concurrent.atomic

import kotlin.concurrent.atomics.AtomicBoolean as Flag
import kotlin.concurrent.atomics.AtomicInt as Number
import kotlin.concurrent.atomics.AtomicLong as Long64
import kotlin.concurrent.atomics.AtomicReference as Reference
import kotlin.concurrent.atomics.fetchAndIncrement
import kotlin.concurrent.atomics.incrementAndFetch
import kotlin.concurrent.atomics.decrementAndFetch

class AtomicBoolean(first: Boolean = false) {
    private val kept = Flag(first)
    fun get() = kept.load()
    fun set(value: Boolean) = kept.store(value)
    fun getAndSet(value: Boolean) = kept.exchange(value)
    fun compareAndSet(old: Boolean, new: Boolean) = kept.compareAndSet(old, new)
}

class AtomicInteger(first: Int = 0) {
    private val kept = Number(first)
    fun get() = kept.load()
    fun set(value: Int) = kept.store(value)
    fun incrementAndGet() = kept.incrementAndFetch()
    fun decrementAndGet() = kept.decrementAndFetch()
    fun getAndIncrement() = kept.fetchAndIncrement()
    fun addAndGet(by: Int) = kept.addAndFetch(by)
    fun compareAndSet(old: Int, new: Int) = kept.compareAndSet(old, new)
}

class AtomicLong(first: Long = 0) {
    private val kept = Long64(first)
    fun get() = kept.load()
    fun set(value: Long) = kept.store(value)
    fun incrementAndGet() = kept.incrementAndFetch()
    fun getAndIncrement() = kept.fetchAndIncrement()
    fun addAndGet(by: Long) = kept.addAndFetch(by)
    fun updateAndGet(change: (Long) -> Long): Long {
        while (true) {
            val old = kept.load()
            val new = change(old)
            if (kept.compareAndSet(old, new)) return new
        }
    }
    fun accumulateAndGet(value: Long, merge: (Long, Long) -> Long) = updateAndGet { merge(it, value) }
}

class AtomicReference<T>(first: T) {
    private val kept = Reference(first)
    fun get(): T = kept.load()
    fun set(value: T) = kept.store(value)
    fun getAndSet(value: T): T = kept.exchange(value)
    fun compareAndSet(old: T, new: T): Boolean = kept.compareAndSet(old, new)

    companion object {
        operator fun <T> invoke(): AtomicReference<T?> = AtomicReference(null)
    }
}
