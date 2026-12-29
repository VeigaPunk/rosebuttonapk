package java.util.concurrent

import kotlin.concurrent.Volatile

/** Every change makes a new list, so that whoever goes through the old one is not disturbed. */
class CopyOnWriteArrayList<E> : AbstractMutableList<E>() {
    @Volatile
    private var kept: List<E> = emptyList()

    override val size: Int get() = kept.size
    override fun get(index: Int): E = kept[index]
    override fun iterator(): MutableIterator<E> {
        val now = kept.iterator()
        return object : MutableIterator<E> {
            override fun hasNext() = now.hasNext()
            override fun next() = now.next()
            override fun remove() = throw UnsupportedOperationException()
        }
    }
    override fun add(index: Int, element: E) = opd.jvm.synchronized(this) { kept = kept.toMutableList().also { it.add(index, element) } }
    override fun add(element: E): Boolean = opd.jvm.synchronized(this) { kept = kept + element }.let { true }
    fun addIfAbsent(element: E): Boolean = opd.jvm.synchronized(this) { (element !in kept).also { if (it) kept = kept + element } }
    override fun removeAt(index: Int): E = opd.jvm.synchronized(this) { kept[index].also { kept = kept.toMutableList().also { it.removeAt(index) } } }
    override fun remove(element: E): Boolean = opd.jvm.synchronized(this) { (element in kept).also { if (it) kept = kept - element } }
    override fun clear() = opd.jvm.synchronized(this) { kept = emptyList() }
    override fun set(index: Int, element: E): E = opd.jvm.synchronized(this) { kept[index].also { kept = kept.toMutableList().also { it[index] = element } } }
}
