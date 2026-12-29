package java.util.concurrent

import opd.jvm.Park
import opd.jvm.Runnable
import opd.jvm.System
import opd.jvm.Thread
import opd.jvm.synchronized

enum class TimeUnit(private val millis: Long) {
    MILLISECONDS(1), SECONDS(1_000), MINUTES(60_000), HOURS(3_600_000), DAYS(86_400_000);

    fun toMillis(amount: Long): Long = amount * millis
}

class TimeoutException(message: String? = null) : Exception(message)
class ExecutionException(cause: Throwable) : Exception(cause.toString(), cause)
class RejectedExecutionException(message: String? = null) : RuntimeException(message)
typealias CancellationException = kotlin.coroutines.cancellation.CancellationException

fun interface Callable<T> {
    fun call(): T
}

fun interface ThreadFactory {
    fun newThread(task: Runnable): Thread
}

class CountDownLatch(private var left: Int) {
    val count: Long get() = Park.locked { left.toLong() }

    fun countDown() = Park.locked {
        if (left > 0) left--
        Park.wake()
    }

    fun await() {
        Park.locked { Park.await(null) { left == 0 } }
    }

    fun await(amount: Long, unit: TimeUnit): Boolean = Park.locked { Park.await(unit.toMillis(amount)) { left == 0 } }
}

class LinkedBlockingQueue<T : Any>(internal val capacity: Int = Int.MAX_VALUE) {
    private val kept = ArrayDeque<T>()
    val size: Int get() = Park.locked { kept.size }

    fun isEmpty() = size == 0
    fun clear() = Park.locked { kept.clear() }

    fun offer(value: T): Boolean = Park.locked {
        if (kept.size >= capacity) return@locked false
        kept += value
        Park.wake()
        true
    }

    fun add(value: T): Boolean = offer(value) || throw IllegalStateException("Queue full")
    fun poll(): T? = Park.locked { kept.removeFirstOrNull() }
    fun poll(amount: Long, unit: TimeUnit): T? = Park.locked { if (Park.await(unit.toMillis(amount)) { kept.isNotEmpty() }) kept.removeFirst() else null }
    fun take(): T = Park.locked {
        Park.await(null) { kept.isNotEmpty() }
        kept.removeFirst()
    }
}

class ConcurrentHashMap<K, V> : AbstractMutableMap<K, V>() {
    private val kept = HashMap<K, V>()
    override val size: Int get() = synchronized(kept) { kept.size }
    override fun get(key: K): V? = synchronized(kept) { kept[key] }
    override fun containsKey(key: K): Boolean = synchronized(kept) { kept.containsKey(key) }
    override fun put(key: K, value: V): V? = synchronized(kept) { kept.put(key, value) }
    override fun remove(key: K): V? = synchronized(kept) { kept.remove(key) }
    override fun clear() = synchronized(kept) { kept.clear() }
    fun putIfAbsent(key: K, value: V): V? = synchronized(kept) { kept[key] ?: null.also { kept[key] = value } }

    /** As it is at this moment. */
    override val entries: MutableSet<MutableMap.MutableEntry<K, V>> get() = synchronized(kept) { HashMap(kept).entries }
}

interface Future<T> {
    val isDone: Boolean
    val isCancelled: Boolean
    fun get(): T
    fun get(amount: Long, unit: TimeUnit): T
    fun cancel(interrupt: Boolean): Boolean
}

private class Work<T>(private val task: () -> T, val due: Long) : Future<T> {
    private var result: Result<T>? = null
    private var thread: Thread? = null
    override var isCancelled = false
        private set
    override val isDone: Boolean get() = Park.locked { result != null }

    fun run() {
        val go = Park.locked {
            thread = Thread.currentThread()
            result == null
        }
        if (!go) return
        end(runCatching(task))
    }

    private fun end(with: Result<T>) = Park.locked {
        if (result == null) result = with
        thread = null
        Park.wake()
    }

    override fun cancel(interrupt: Boolean): Boolean = Park.locked {
        if (result != null) return@locked false
        isCancelled = true
        result = Result.failure(CancellationException("cancelled"))
        if (interrupt) thread?.interrupt()
        Park.wake()
        true
    }

    override fun get(): T = value(null)
    override fun get(amount: Long, unit: TimeUnit): T = value(unit.toMillis(amount))

    private fun value(millis: Long?): T {
        val done = Park.locked {
            if (!Park.await(millis) { result != null }) throw TimeoutException()
            result!!
        }
        return done.getOrElse { throw if (isCancelled) it else ExecutionException(it) }
    }
}

interface Executor {
    fun execute(task: Runnable)
}

/** A fixed number of threads, each made when there is first work for it. */
open class ExecutorService internal constructor(private val size: Int, private val waiting: Int, private val factory: ThreadFactory) : Executor {
    private val queue = ArrayList<Work<*>>()
    private val threads = ArrayList<Thread>()
    private var busy = 0
    private var closed = false

    val isShutdown: Boolean get() = Park.locked { closed }
    val isTerminated: Boolean get() = Park.locked { closed && threads.isEmpty() }

    override fun execute(task: Runnable) {
        add({
            try {
                task.run()
            } catch (e: Throwable) {
                println("Exception in thread \"${Thread.currentThread().name}\" ${e.stackTraceToString()}")
            }
        }, 0)
    }

    fun <T> submit(task: Callable<T>): Future<T> = add(task::call, 0)
    fun submit(task: Runnable): Future<Unit> = add(task::run, 0)
    fun schedule(task: Runnable, delay: Long, unit: TimeUnit): Future<Unit> = add(task::run, System.nanoTime() / 1_000_000 + unit.toMillis(delay))

    private fun <T> add(task: () -> T, due: Long): Future<T> {
        val work = Work(task, due)
        val new = Park.locked {
            if (closed || queue.size + busy >= size.toLong() + waiting) throw RejectedExecutionException("the queue is full or closed")
            queue += work
            Park.wake()
            if (threads.size < size && threads.size < queue.size + busy) factory.newThread(::serve).also { threads += it } else null
        }
        new?.start()
        return work
    }

    /** The first in line whose time has come. */
    private fun ready(): Work<*>? = (System.nanoTime() / 1_000_000).let { now -> queue.filter { it.due <= now }.minByOrNull { it.due } }

    private fun serve() {
        try {
            while (true) {
                val work = Park.locked {
                    while (true) {
                        ready()?.let {
                            queue -= it
                            busy++
                            return@locked it
                        }
                        if (closed && queue.isEmpty()) return@locked null
                        val next = queue.minOfOrNull { it.due }
                        val known = queue.size
                        try {
                            Park.await(next?.let { maxOf(1, it - System.nanoTime() / 1_000_000) }) { queue.size != known || closed && queue.isEmpty() || ready() != null }
                        } catch (_: opd.jvm.InterruptedException) {
                            // shutdownNow has emptied the queue.
                        }
                    }
                    @Suppress("UNREACHABLE_CODE")
                    null
                } ?: return
                work.run()
                Park.locked {
                    busy--
                    Park.wake()
                }
            }
        } finally {
            Park.locked {
                threads -= Thread.currentThread()
                Park.wake()
            }
        }
    }

    fun shutdown() = Park.locked {
        closed = true
        Park.wake()
    }

    fun shutdownNow(): List<Runnable> = Park.locked {
        closed = true
        queue.clear()
        threads.forEach { it.interrupt() }
        Park.wake()
        emptyList()
    }

    fun awaitTermination(amount: Long, unit: TimeUnit): Boolean = Park.locked { Park.await(unit.toMillis(amount)) { closed && threads.isEmpty() } }
}

private val plain = ThreadFactory { Thread(it, "pool") }

class ThreadPoolExecutor(
    @Suppress("UNUSED_PARAMETER") core: Int, most: Int, @Suppress("UNUSED_PARAMETER") keep: Long, @Suppress("UNUSED_PARAMETER") unit: TimeUnit,
    queue: LinkedBlockingQueue<Runnable>, factory: ThreadFactory = plain,
) : ExecutorService(most, queue.capacity, factory)

class ScheduledThreadPoolExecutor(size: Int, factory: ThreadFactory = plain) : ExecutorService(size, Int.MAX_VALUE, factory)

object Executors {
    fun newFixedThreadPool(size: Int, factory: ThreadFactory = plain) = ExecutorService(size, Int.MAX_VALUE, factory)
    fun newSingleThreadExecutor(factory: ThreadFactory = plain) = ExecutorService(1, Int.MAX_VALUE, factory)
    fun newCachedThreadPool(factory: ThreadFactory = plain) = ExecutorService(64, Int.MAX_VALUE, factory)
}
