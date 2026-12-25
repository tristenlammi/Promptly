package org.promptly.sync.browser

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.text.format.DateFormat
import org.mozilla.geckoview.GeckoSession.PromptDelegate.DateTimePrompt
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.IsoFields
import java.time.temporal.WeekFields

/** Dates and times in forms, with the phone's own pickers, in the words the web wants back. */
object Dates {
    fun ask(activity: Activity, p: DateTimePrompt, done: (String?) -> Unit) {
        val had = p.defaultValue.orEmpty()
        when (p.type) {
            DateTimePrompt.Type.TIME -> time(activity, had, done)
            DateTimePrompt.Type.DATETIME_LOCAL -> date(activity, had.substringBefore('T'), p) { d -> if (d == null) done(null) else time(activity, had.substringAfter('T', "")) { t -> done(t?.let { "${d}T$it" }) } }
            DateTimePrompt.Type.MONTH -> date(activity, "$had-01", p) { d -> done(d?.let { "%04d-%02d".format(it.year, it.monthValue) }) }
            DateTimePrompt.Type.WEEK -> {
                val first = Regex("""(\d{4})-W(\d\d)""").matchEntire(had)?.let { m ->
                    LocalDate.of(m.groupValues[1].toInt(), 1, 4).with(IsoFields.WEEK_OF_WEEK_BASED_YEAR, m.groupValues[2].toLong()).with(WeekFields.ISO.dayOfWeek(), 1)
                }
                date(activity, first.toString(), p) { d -> done(d?.let { "%04d-W%02d".format(it.get(IsoFields.WEEK_BASED_YEAR), it.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)) }) }
            }
            else -> date(activity, had, p) { done(it?.toString()) }
        }
    }

    private fun day(s: String?): LocalDate? = runCatching { LocalDate.parse(s!!.substringBefore('T')) }.getOrNull()

    private fun date(activity: Activity, had: String, p: DateTimePrompt, done: (LocalDate?) -> Unit) {
        val at = day(had) ?: LocalDate.now()
        var over = false
        DatePickerDialog(activity, { _, y, m, d -> over = true; done(LocalDate.of(y, m + 1, d)) }, at.year, at.monthValue - 1, at.dayOfMonth).apply {
            fun ms(d: LocalDate) = d.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
            day(p.minValue)?.let { datePicker.minDate = ms(it) }
            day(p.maxValue)?.let { datePicker.maxDate = ms(it) }
            setOnDismissListener { if (!over) done(null) }
        }.show()
    }

    private fun time(activity: Activity, had: String, done: (String?) -> Unit) {
        val at = runCatching { LocalTime.parse(had) }.getOrDefault(LocalTime.now())
        var over = false
        TimePickerDialog(activity, { _, h, m -> over = true; done("%02d:%02d".format(h, m)) }, at.hour, at.minute, DateFormat.is24HourFormat(activity)).apply {
            setOnDismissListener { if (!over) done(null) }
        }.show()
    }
}
