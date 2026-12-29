@file:OptIn(ExperimentalForeignApi::class)

package opd.jvm

import kotlin.concurrent.Volatile
import kotlin.native.concurrent.ThreadLocal
import kotlin.native.identityHashCode
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.StableRef
import kotlinx.cinterop.alloc
import kotlinx.cinterop.asStableRef
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.nativeHeap
import kotlinx.cinterop.ptr
import kotlinx.cinterop.staticCFunction
import kotlinx.cinterop.value
import platform.posix.PTHREAD_MUTEX_RECURSIVE
import platform.posix.pthread_cond_broadcast
import platform.posix.pthread_cond_init
import platform.posix.pthread_cond_t
import platform.posix.pthread_cond_timedwait
import platform.posix.pthread_cond_wait
import platform.posix.pthread_create
import platform.posix.pthread_detach
import platform.posix.pthread_mutex_init
import platform.posix.pthread_mutex_lock
import platform.posix.pthread_mutex_t
import platform.posix.pthread_mutex_unlock
import platform.posix.pthread_mutexattr_init
import platform.posix.pthread_mutexattr_settype
import platform.posix.pthread_mutexattr_t
import platform.posix.pthread_tVar
import platform.posix.timespec

class InterruptedException(message: String? = null) : Exception(message)

private fun mutex(): pthread_mutex_t = nativeHeap.alloc<pthread_mutex_t>().also { mutex ->
    memScoped {
        val attributes = alloc<pthread_mutexattr_t>()
        pthread_mutexattr_init(attributes.ptr)
        pthread_mutexattr_settype(attributes.ptr, PTHREAD_MUTEX_RECURSIVE.toInt())
        pthread_mutex_init(mutex.ptr, attributes.ptr)
    }
}

/** The monitor every object has on the JVM: made when somebody enters it and gone when nobody is in it. */
object Monitor {
    private class Entry(val mutex: pthread_mutex_t) {
        var users = 0
    }

    private class Key(val of: Any) {
        @OptIn(kotlin.experimental.ExperimentalNativeApi::class)
        override fun hashCode() = of.identity()
        override fun equals(other: Any?) = other is Key && other.of === of
    }

    private val guard = mutex()
    private val open = HashMap<Key, Entry>()
    private val spare = ArrayList<Entry>()

    fun enter(of: Any) {
        pthread_mutex_lock(guard.ptr)
        val entry = open.getOrPut(Key(of)) { spare.removeLastOrNull() ?: Entry(mutex()) }
        entry.users++
        pthread_mutex_unlock(guard.ptr)
        pthread_mutex_lock(entry.mutex.ptr)
    }

    fun exit(of: Any) {
        pthread_mutex_lock(guard.ptr)
        val key = Key(of)
        val entry = open.getValue(key)
        pthread_mutex_unlock(entry.mutex.ptr)
        if (--entry.users == 0) {
            open.remove(key)
            spare += entry
        }
        pthread_mutex_unlock(guard.ptr)
    }
}

@OptIn(kotlin.experimental.ExperimentalNativeApi::class)
private fun Any.identity(): Int = this.identityHashCode()

@OptIn(kotlin.contracts.ExperimentalContracts::class)
inline fun <T> synchronized(lock: Any, block: () -> T): T {
    kotlin.contracts.contract { callsInPlace(block, kotlin.contracts.InvocationKind.EXACTLY_ONCE) }
    Monitor.enter(lock)
    try {
        return block()
    } finally {
        Monitor.exit(lock)
    }
}

/** Where every waiting thread waits. Each change wakes them all, which is fine for the few there are. */
internal object Park {
    private val mutex = mutex()
    private val change = nativeHeap.alloc<pthread_cond_t>().also { pthread_cond_init(it.ptr, null) }

    fun <T> locked(block: () -> T): T {
        pthread_mutex_lock(mutex.ptr)
        try {
            return block()
        } finally {
            pthread_mutex_unlock(mutex.ptr)
        }
    }

    fun wake() {
        pthread_cond_broadcast(change.ptr)
    }

    /** Inside [locked]: waits until [ready], at most [millis] when there is a limit, and says whether it is. */
    fun await(millis: Long?, ready: () -> Boolean): Boolean {
        val end = millis?.let { System.currentTimeMillis() + it }
        while (true) {
            Thread.currentThread().throwIfInterrupted()
            if (ready()) return true
            if (end == null) {
                pthread_cond_wait(change.ptr, mutex.ptr)
            } else {
                if (System.currentTimeMillis() >= end) return false
                memScoped {
                    val until = alloc<timespec>()
                    until.tv_sec = (end / 1000).convert()
                    until.tv_nsec = (end % 1000 * 1_000_000).convert()
                    pthread_cond_timedwait(change.ptr, mutex.ptr, until.ptr)
                }
            }
        }
    }
}

class Thread(private val task: Runnable?, val name: String) {
    constructor(task: Runnable) : this(task, "Thread")

    var isDaemon = false
    @Volatile
    private var running = false
    private var interrupted = false

    val isAlive: Boolean get() = running
    val isInterrupted: Boolean get() = interrupted

    fun start() {
        running = true
        val self = StableRef.create(this)
        memScoped {
            val made = alloc<pthread_tVar>()
            val result = pthread_create(made.ptr, null, staticCFunction { given: COpaquePointer? ->
                val ref = given!!.asStableRef<Thread>()
                ref.get().body()
                ref.dispose()
                null
            }, self.asCPointer())
            check(result == 0) { "no thread" }
            pthread_detach(made.value)
        }
    }

    private fun body() {
        Current.thread = this
        try {
            task?.run()
        } catch (e: Throwable) {
            println("Exception in thread \"$name\" ${e.stackTraceToString()}")
        } finally {
            Park.locked {
                running = false
                Park.wake()
            }
        }
    }

    fun interrupt() = Park.locked {
        interrupted = true
        Park.wake()
    }

    fun join(millis: Long = 0) {
        Park.locked { Park.await(millis.takeIf { it > 0 }) { !running } }
    }

    internal fun throwIfInterrupted() {
        if (!interrupted) return
        interrupted = false
        throw InterruptedException()
    }

    companion object {
        fun currentThread(): Thread = Current.thread ?: Thread(null, "main").also { Current.thread = it }

        fun sleep(millis: Long) {
            Park.locked { Park.await(millis) { false } }
        }
    }
}

@ThreadLocal
private object Current {
    var thread: Thread? = null
}
