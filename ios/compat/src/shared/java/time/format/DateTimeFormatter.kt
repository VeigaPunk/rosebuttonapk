package java.time.format

import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant
import kotlinx.datetime.toLocalDateTime

typealias DateTimeParseException = DateTimeException

/** Something a formatter can print or has read. */
interface Moment {
    val instant: Instant
    val zone: ZoneId?
}

enum class FormatStyle { FULL, LONG, MEDIUM, SHORT }

/** The patterns the apps use, in English like the rest of their text. */
class DateTimeFormatter private constructor(private val pattern: String, private val zone: ZoneId? = null) {
    fun withZone(zone: ZoneId) = DateTimeFormatter(pattern, zone)
    fun withLocale(@Suppress("UNUSED_PARAMETER") locale: Locale) = this

    fun format(moment: Moment): String {
        val zone = zone ?: moment.zone ?: throw DateTimeException("no time zone to show this in")
        val at = moment.instant.at.toLocalDateTime(zone.zone)
        return PIECE.replace(pattern) { print(it.value, at) }
    }

    private fun print(piece: String, at: LocalDateTime): String {
        fun number(value: Int) = value.toString().padStart(piece.length, '0')
        return when (piece[0]) {
            '\'' -> if (piece == "''") "'" else piece.drop(1).dropLast(1)
            'y', 'u' -> if (piece.length == 2) (at.year % 100).toString().padStart(2, '0') else number(at.year)
            'M', 'L' -> if (piece.length < 3) number(at.month.ordinal + 1) else MONTHS[at.month.ordinal].let { if (piece.length == 3) it.take(3) else it }
            'd' -> number(at.day)
            'E' -> DAYS[at.dayOfWeek.ordinal].let { if (piece.length < 4) it.take(3) else it }
            'H' -> number(at.hour)
            'h' -> number((at.hour + 11) % 12 + 1)
            'm' -> number(at.minute)
            's' -> number(at.second)
            'S' -> at.nanosecond.toString().padStart(9, '0').take(piece.length)
            'a' -> if (at.hour < 12) "AM" else "PM"
            else -> piece
        }
    }

    fun parse(text: CharSequence): Moment = if (pattern == RFC) parseRfc(text.toString()) else OffsetDateTime.parse(text)

    /** `Wed, 21 Oct 2015 07:28:00 GMT`. */
    private fun parseRfc(text: String): ZonedDateTime {
        val (day, month, year, hour, minute, second) = RFC_TIME.matchEntire(text.trim())?.destructured ?: throw DateTimeException("“$text” is not a time")
        val number = MONTHS.indexOfFirst { it.startsWith(month) }
        if (number < 0) throw DateTimeException("“$text” is not a time")
        return try {
            Instant(LocalDateTime(year.toInt(), number + 1, day.toInt(), hour.toInt(), minute.toInt(), second.toInt()).toInstant(TimeZone.UTC)).atZone(ZoneOffset.UTC)
        } catch (e: IllegalArgumentException) {
            throw DateTimeException("“$text” is not a time", e)
        }
    }

    companion object {
        private const val RFC = "EEE, d MMM yyyy HH:mm:ss 'GMT'"
        private val PIECE = Regex("""'[^']*'|([A-Za-z])\1*""")
        private val RFC_TIME = Regex("""(?:[A-Z][a-z]{2}, )?(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) (?:GMT|\+0000)""")
        private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
        private val DAYS = listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

        val RFC_1123_DATE_TIME = DateTimeFormatter(RFC)
        val ISO_OFFSET_DATE_TIME = DateTimeFormatter("yyyy-MM-dd'T'HH:mm:ss'Z'", ZoneOffset.UTC)

        fun ofPattern(pattern: String, @Suppress("UNUSED_PARAMETER") locale: Locale = Locale.US) = DateTimeFormatter(pattern)

        @Suppress("UNUSED_PARAMETER")
        fun ofLocalizedDateTime(date: FormatStyle, time: FormatStyle = date) = DateTimeFormatter("d MMM yyyy, HH:mm")
    }
}
