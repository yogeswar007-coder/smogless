import unittest
from datetime import date, datetime, timezone

from smog_calendar import build_calendar, last_complete_morning, morning_of, station_mornings


def reading(station_id, observed_at_utc, pm25):
    return dict(station_id=station_id, observed_at_utc=observed_at_utc, pm25_ug_m3=pm25)


def full_morning(station_id, day, values):
    """Hourly readings ending 07:00-10:00 IST (01:30-04:30 UTC) on 2026-12-`day`."""
    return [reading(station_id, f"2026-12-{day:02d}T{h:02d}:30:00Z", v) for h, v in zip((1, 2, 3, 4), values)]


STATIONS = [dict(station_id=s, name=f"Station {s}", lon=77.2, lat=28.6, provider="CPCB") for s in ("a", "b", "c", "d")]


class SmogCalendarTests(unittest.TestCase):
    def test_morning_is_the_hours_ending_7_to_10_ist(self):
        self.assertEqual(morning_of("2026-12-03T01:30:00Z"), date(2026, 12, 3))  # 07:00 IST: the 06-07 hour
        self.assertEqual(morning_of("2026-12-03T04:30:00Z"), date(2026, 12, 3))  # 10:00 IST
        self.assertIsNone(morning_of("2026-12-03T00:30:00Z"))  # 06:00 IST ends the 05-06 hour
        self.assertIsNone(morning_of("2026-12-03T05:30:00Z"))  # 11:00 IST
        self.assertIsNone(morning_of("2026-12-03T02:00:00Z"))  # not on the hour

    def test_a_station_needs_three_of_four_hours(self):
        rows = full_morning("a", 3, [100, 200, 300, 400])[:3] + full_morning("b", 3, [100, 100])
        mornings = station_mornings(rows)
        self.assertEqual(mornings["a"][date(2026, 12, 3)], 200)
        self.assertNotIn("b", mornings)

    def test_the_city_needs_three_stations(self):
        rows = (full_morning("a", 1, [100] * 4) + full_morning("b", 1, [200] * 4) + full_morning("c", 1, [300] * 4)
                + full_morning("a", 2, [100] * 4) + full_morning("b", 2, [200] * 4))
        calendar = build_calendar(STATIONS, rows, date(2026, 12, 1), date(2026, 12, 3), datetime(2026, 12, 3, 6, tzinfo=timezone.utc))
        days = {d["date"]: d for d in calendar["days"]}
        self.assertEqual(days["2026-12-01"]["city_pm25"], 200)
        self.assertEqual(days["2026-12-01"]["stations"], {"a": 100, "b": 200, "c": 300})
        self.assertIsNone(days["2026-12-02"]["city_pm25"])  # only two stations
        self.assertEqual(days["2026-12-02"]["station_count"], 2)
        self.assertEqual(days["2026-12-03"], dict(date="2026-12-03", city_pm25=None, station_count=0, stations={}))
        self.assertEqual([s["station_id"] for s in calendar["stations"]], ["a", "b", "c"])  # d never reported

    def test_todays_morning_counts_only_after_10_ist(self):
        self.assertEqual(last_complete_morning(datetime(2026, 12, 20, 4, 29, tzinfo=timezone.utc)), date(2026, 12, 19))
        self.assertEqual(last_complete_morning(datetime(2026, 12, 20, 4, 30, tzinfo=timezone.utc)), date(2026, 12, 20))


if __name__ == "__main__":
    unittest.main()
