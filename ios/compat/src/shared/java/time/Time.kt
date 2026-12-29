package java.time

import java.time.format.DateTimeFormatter
import java.time.format.Moment
import kotlinx.datetime.DatePeriod
import kotlinx.datetime.TimeZone
import kotlinx.datetime.UtcOffset
import kotlinx.datetime.daysUntil
import kotlinx.datetime.minus
import kotlinx.datetime.offsetAt
import kotlinx.datetime.plus
import kotlinx.datetime.toInstant
import kotlinx.datetime.toLocalDateTime
import kotlinx.datetime.asTimeZone

open class DateTimeException(message: String? = null, cause: Throwable? = null) : RuntimeException(message, cause)

private fun <T> read(text: CharSequence, parse: () -> T): T = try {
    parse()
} catch (e: IllegalArgumentException) {
    throw DateTimeException("“$text” is not a time", e)
}

class Instant internal constructor(internal val at: kotlin.time.Instant) : Comparable<Instant>, Moment {
    override val instant: Instant get() = this
    override val zone: ZoneId? get() = null

    fun toEpochMilli(): Long = at.toEpochMilliseconds()
    val epochSecond: Long get() = at.epochSeconds
    fun atZone(zone: ZoneId) = ZonedDateTime(at, zone)
    fun plusMillis(count: Long) = ofEpochMilli(toEpochMilli() + count)
    fun plusSeconds(count: Long) = plusMillis(count * 1000)
    fun minusSeconds(count: Long) = plusSeconds(-count)
    fun truncatedTo(unit: java.time.temporal.ChronoUnit) = ofEpochSecond(unit.seconds.let { epochSecond.floorDiv(it) * it })
    fun isBefore(other: Instant) = at < other.at
    fun isAfter(other: Instant) = at > other.at
    override fun compareTo(other: Instant) = at.compareTo(other.at)
    override fun equals(other: Any?) = other is Instant && other.at == at
    override fun hashCode() = at.hashCode()
    override fun toString() = at.toString()

    companion object {
        fun now() = Instant(kotlin.time.Clock.System.now())
        fun ofEpochMilli(millis: Long) = Instant(kotlin.time.Instant.fromEpochMilliseconds(millis))
        fun ofEpochSecond(seconds: Long) = Instant(kotlin.time.Instant.fromEpochSeconds(seconds))
        fun parse(text: CharSequence) = read(text) { Instant(kotlin.time.Instant.parse(text)) }
        fun from(moment: Moment) = moment.instant
    }
}

open class ZoneId internal constructor(internal val zone: TimeZone) {
    val id: String get() = zone.id
    override fun equals(other: Any?) = other is ZoneId && other.zone == zone
    override fun hashCode() = zone.hashCode()
    override fun toString() = id

    companion object {
        fun systemDefault() = ZoneId(TimeZone.currentSystemDefault())
        fun of(id: String) = try {
            ZoneId(TimeZone.of(id))
        } catch (e: IllegalArgumentException) {
            throw DateTimeException("Unknown time-zone ID: $id", e)
        }
    }
}

class ZoneOffset private constructor(internal val offset: UtcOffset) : ZoneId(offset.asTimeZone()) {
    val totalSeconds: Int get() = offset.totalSeconds

    companion object {
        val UTC = ZoneOffset(UtcOffset.ZERO)
        fun ofHours(hours: Int) = ZoneOffset(UtcOffset(hours))
        fun ofTotalSeconds(seconds: Int) = ZoneOffset(UtcOffset(seconds = seconds))
    }
}

class ZonedDateTime internal constructor(private val at: kotlin.time.Instant, override val zone: ZoneId) : Moment {
    override val instant: Instant get() = Instant(at)
    fun toInstant() = instant
    fun toLocalDate() = LocalDate(at.toLocalDateTime(zone.zone).date)
    val year: Int get() = at.toLocalDateTime(zone.zone).year
    fun format(formatter: DateTimeFormatter) = formatter.format(this)

    companion object {
        fun now(zone: ZoneId = ZoneId.systemDefault()) = ZonedDateTime(kotlin.time.Clock.System.now(), zone)
        fun parse(text: CharSequence, formatter: DateTimeFormatter) = formatter.parse(text) as ZonedDateTime
    }
}

class OffsetDateTime private constructor(private val at: kotlin.time.Instant, val offset: ZoneOffset) : Moment {
    override val instant: Instant get() = Instant(at)
    override val zone: ZoneId get() = offset
    fun toInstant() = instant

    companion object {
        /** `2026-01-01T00:00:00Z` or the same with an offset such as `+02:00`. */
        fun parse(text: CharSequence) = read(text) {
            val sign = Regex("""[+-]\d{2}(:?\d{2}(:?\d{2})?)?$""").find(text)?.value
            require(sign != null || text.endsWith("Z", ignoreCase = true)) { text }
            OffsetDateTime(kotlin.time.Instant.parse(text), sign?.let { ZoneOffset.ofTotalSeconds(UtcOffset.parse(it.padColon()).totalSeconds) } ?: ZoneOffset.UTC)
        }

        private fun String.padColon() = if (length == 5) take(3) + ":" + drop(3) else if (length == 3) "$this:00" else this
    }
}

class LocalDate internal constructor(internal val date: kotlinx.datetime.LocalDate) : Comparable<LocalDate> {
    val year: Int get() = date.year
    val dayOfMonth: Int get() = date.day
    fun minusDays(days: Long) = LocalDate(date.minus(DatePeriod(days = days.toInt())))
    fun plusDays(days: Long) = LocalDate(date.plus(DatePeriod(days = days.toInt())))
    fun withDayOfMonth(day: Int) = LocalDate(kotlinx.datetime.LocalDate(date.year, date.month, day))
    override fun compareTo(other: LocalDate) = date.compareTo(other.date)
    override fun equals(other: Any?) = other is LocalDate && other.date == date
    override fun hashCode() = date.hashCode()
    override fun toString() = date.toString()

    companion object {
        fun now() = LocalDate(kotlin.time.Clock.System.now().toLocalDateTime(TimeZone.currentSystemDefault()).date)
        fun of(year: Int, month: Int, day: Int) = LocalDate(kotlinx.datetime.LocalDate(year, month, day))
        fun parse(text: CharSequence) = read(text) { LocalDate(kotlinx.datetime.LocalDate.parse(text)) }
    }
}
