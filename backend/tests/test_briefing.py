import json
import os
import re
import unittest
from pathlib import Path
from unittest import mock

from api.adapters import Problem
from api.briefing import BANDS, band, briefing, facts, text
from api.http import handler

ROOT = Path(__file__).resolve().parents[2]


def hourly(start_hour_utc, values, day=18):
    """An hourly regional curve starting at HH:30 UTC on 18 December (or `day`)."""
    return [dict(time_utc=f"2026-12-{day + (start_hour_utc + i) // 24:02d}T{(start_hour_utc + i) % 24:02d}:30:00Z", pm25_ug_m3=v)
            for i, v in enumerate(values)]


def snapshot(curve=None, stations=None, anchor="2026-12-18T00:30:00Z", mode="live"):
    """06:00 IST reading; the regional forecast falls 20% by 09:30 IST unless a curve is given."""
    return dict(
        data_mode=mode, anchor_utc=anchor, sources=["test"],
        stations=stations or [dict(station_id="a", pm25_ug_m3=200), dict(station_id="b", pm25_ug_m3=100)],
        hourly_curve=curve or hourly(0, [100, 95, 90, 85, 80]),
    )


class BriefingTests(unittest.TestCase):
    def test_bands_match_the_frontend(self):
        source = (ROOT / "frontend" / "src" / "lib" / "aqi.ts").read_text(encoding="utf-8")
        frontend = re.findall(r'\{ max: (\d+|Infinity), band: \{ key: "(\w+)"', source)
        self.assertEqual([(float("inf") if m == "Infinity" else int(m), k) for m, k in frontend], BANDS)
        self.assertEqual(band(30.4), "good")
        self.assertEqual(band(30.5), "satisfactory")  # rounds half up, like Math.round

    def test_facts_scale_the_station_mean_by_the_regional_forecast(self):
        f = facts(snapshot())
        self.assertEqual(f["pm25_now"], 150.0)
        self.assertEqual(f["band_now"], "very_poor")
        self.assertEqual(f["morning"][0]["time_local"], "06:00")
        self.assertEqual(len(f["morning"]), 8)
        self.assertEqual(f["morning"][0]["pm25"], 150.0)
        self.assertEqual(f["morning"][-1]["time_local"], "09:30")
        self.assertAlmostEqual(f["morning"][-1]["pm25"], 123.8, places=1)  # 150 x 82.5/100: 09:30 is 3.5 of the curve's 4 hours

    def test_every_number_spoken_comes_from_the_facts(self):
        f = facts(snapshot())
        for lang in ("en", "hi"):
            words = text(f, lang, "live")
            spoken = {int(n) for n in re.findall(r"\d+", words)}
            allowed = {150, 2, 10, 124, 17, 6, 9, 30, 5}  # mean, stations, ×WHO, 09:30 value, saving %, clock parts, "PM 2.5"
            self.assertLessEqual(spoken, allowed, (lang, words))
        english = text(f, "en", "live")
        self.assertIn("150 micrograms", english)
        self.assertIn("Very poor", english)
        self.assertIn("about 10 times", english)
        self.assertIn("cleanest at 9:30 AM, around 124", english)
        self.assertIn("about 17 percent less smog", english)
        self.assertIn("'बहुत खराब'", text(f, "hi", "live"))

    def test_sample_and_replay_data_say_so(self):
        f = facts(snapshot())
        self.assertIn("made-up demo data", text(f, "en", "synthetic"))
        self.assertIn("नमूना", text(f, "hi", "synthetic"))
        self.assertIn("recorded morning", text(f, "en", "recorded"))
        self.assertNotIn("demo", text(f, "en", "live"))

    def test_a_flat_morning_is_called_about_the_same(self):
        words = text(facts(snapshot(curve=hourly(0, [100, 100, 99.5, 99.5, 99]))), "en", "live")
        self.assertIn("about the same", words)
        self.assertNotIn("percent less", words)

    def test_no_forecast_sentence_when_the_forecast_ends_too_soon(self):
        f = facts(snapshot(curve=hourly(0, [100, 95, 90])))
        self.assertEqual(f["morning"], [])
        self.assertNotIn("forecast to be", text(f, "en", "live"))

    def test_an_afternoon_reading_looks_ahead_to_tomorrow_morning(self):
        f = facts(snapshot(curve=hourly(10, [100] * 20), anchor="2026-12-18T10:30:00Z"))  # 16:00 IST to 11:00 next day
        self.assertEqual(f["morning_date"], "2026-12-19")
        self.assertIn("Tomorrow morning", text(f, "en", "live"))
        self.assertIn("At 4 PM", text(f, "en", "live"))
        self.assertIn("कल सुबह", text(f, "hi", "live"))

    def test_rejects_unknown_languages_and_empty_readings(self):
        with self.assertRaises(Problem):
            briefing(snapshot(), {"lang": "fr"}, {})
        with self.assertRaises(Problem):
            facts(snapshot(stations=[dict(station_id="a", pm25_ug_m3=None)]))

    def test_audio_is_off_unless_enabled(self):
        with mock.patch.dict(os.environ, {"BRIEFING_AUDIO": "false"}):
            result = briefing(snapshot(), {"lang": "en"}, {})
        self.assertIsNone(result["audio_mp3_base64"])
        self.assertIsNone(result["voice"])
        self.assertTrue(result["text"])

    def test_endpoint_serves_the_synthetic_briefing(self):
        response = handler({"requestContext": {"http": {"method": "GET"}}, "rawPath": "/v1/briefing",
                            "queryStringParameters": {"data_mode": "synthetic", "lang": "hi"}})
        self.assertEqual(response["statusCode"], 200)
        body = json.loads(response["body"])
        self.assertEqual(body["language"], "hi")
        self.assertIn("स्मॉगलेस", body["text"])


if __name__ == "__main__":
    unittest.main()
