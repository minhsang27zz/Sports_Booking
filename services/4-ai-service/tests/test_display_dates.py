import unittest
from datetime import date

from app.booking_agent.booking_language import booking_date, booking_times
from app.display_dates import format_booking_date, format_dates_in_text, format_vietnam_datetime
from app.extensions.poster_renderer import _format_date_window


class DatePresentationTests(unittest.TestCase):
    def test_booking_calendar_value_preserves_selected_day(self):
        self.assertEqual(format_booking_date("2026-04-09"), "09/04/26")
        self.assertEqual(format_booking_date("2026-04-09T23:30:00Z"), "09/04/26")
        self.assertEqual(format_vietnam_datetime("2026-04-09"), "09/04/26")

    def test_instants_roll_over_in_vietnam(self):
        self.assertEqual(format_vietnam_datetime("2026-04-09T23:30:00Z"), "10/04/26 06:30")
        self.assertEqual(format_vietnam_datetime("2026-04-09T02:30:00+10:00"), "08/04/26 23:30")
        self.assertEqual(format_vietnam_datetime("2026-04-09 18:30:00"), "09/04/26 18:30")

    def test_empty_and_invalid_display_values(self):
        for value in (None, "", "2026-02-30", "2026-04-09T25:00:00Z", "04/09/2026", "text"):
            with self.subTest(value=value):
                self.assertEqual(format_booking_date(value), "—")
                self.assertEqual(format_vietnam_datetime(value), "—")

    def test_chat_prose_and_links(self):
        self.assertEqual(
            format_dates_in_text(
                "Sân **2026-04-09**, hết hạn 2026-04-09T23:30:00Z. "
                "Mở https://sporty.vn/fields?date=2026-04-09 hoặc xem `2026-04-09`."
            ),
            "Sân **09/04/26**, hết hạn 10/04/26 06:30. "
            "Mở https://sporty.vn/fields?date=2026-04-09 hoặc xem `2026-04-09`.",
        )

    def test_chat_accepts_short_year_as_day_month_year(self):
        text = "Tìm sân cầu lông 09/04/26 từ 18h đến 20h"
        self.assertEqual(booking_date(text), date(2026, 4, 9))
        self.assertEqual(booking_times(text), ["18:00", "20:00"])

    def test_poster_validity_includes_local_clock(self):
        self.assertEqual(
            _format_date_window("2026-04-09T23:30:00Z", "2026-04-10T11:30:00Z"),
            "10/04/26 06:30 – 10/04/26 18:30",
        )
        self.assertEqual(_format_date_window(None, None, "2026-04-09"), "09/04/26")
        self.assertEqual(_format_date_window(None, None), "—")
