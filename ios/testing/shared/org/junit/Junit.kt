// The Android tests are JUnit tests; this lets kotlin.test run them unchanged.
package org.junit

typealias Test = kotlin.test.Test
typealias After = kotlin.test.AfterTest
typealias Before = kotlin.test.BeforeTest

annotation class Rule

object Assert {
    fun assertTrue(value: Boolean) = kotlin.test.assertTrue(value)
    fun assertTrue(message: String?, value: Boolean) = kotlin.test.assertTrue(value, message)
    fun assertFalse(value: Boolean) = kotlin.test.assertFalse(value)
    fun assertFalse(message: String?, value: Boolean) = kotlin.test.assertFalse(value, message)
    fun assertEquals(expected: Any?, actual: Any?) = kotlin.test.assertEquals(expected, actual)
    fun assertEquals(expected: Long, actual: Long) = kotlin.test.assertEquals(expected, actual)
    fun assertEquals(expected: Double, actual: Double, within: Double) = kotlin.test.assertEquals(expected, actual, within)
    fun assertEquals(message: String?, expected: Any?, actual: Any?) = kotlin.test.assertEquals(expected, actual, message)
    fun assertEquals(message: String?, expected: Double, actual: Double, within: Double) = kotlin.test.assertEquals(expected, actual, within, message)
    fun assertNotEquals(expected: Any?, actual: Any?) = kotlin.test.assertNotEquals(expected, actual)
    fun assertNotEquals(message: String?, expected: Any?, actual: Any?) = kotlin.test.assertNotEquals(expected, actual, message)
    fun assertNull(value: Any?) = kotlin.test.assertNull(value)
    fun assertNull(message: String?, value: Any?) = kotlin.test.assertNull(value, message)
    fun assertNotNull(value: Any?) { kotlin.test.assertNotNull(value) }
    fun assertNotNull(message: String?, value: Any?) { kotlin.test.assertNotNull(value, message) }
    fun assertSame(expected: Any?, actual: Any?) = kotlin.test.assertSame(expected, actual)
    fun assertNotSame(expected: Any?, actual: Any?) = kotlin.test.assertNotSame(expected, actual)
    fun fail(message: String? = null): Nothing = kotlin.test.fail(message)
    fun assertArrayEquals(expected: ByteArray, actual: ByteArray) = kotlin.test.assertContentEquals(expected, actual)

    fun <T : Throwable> assertThrows(type: kotlin.reflect.KClass<T>, action: () -> Unit): T {
        val thrown = kotlin.test.assertFails { action() }
        kotlin.test.assertTrue(type.isInstance(thrown), "threw $thrown")
        @Suppress("UNCHECKED_CAST")
        return thrown as T
    }
}
