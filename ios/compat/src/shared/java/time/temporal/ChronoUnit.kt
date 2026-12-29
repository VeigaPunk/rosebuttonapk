package java.time.temporal

import java.time.LocalDate
import kotlinx.datetime.daysUntil

enum class ChronoUnit(internal val seconds: Long) {
    SECONDS(1), DAYS(86_400);

    fun between(from: LocalDate, to: LocalDate): Long = from.date.daysUntil(to.date).toLong()
}
