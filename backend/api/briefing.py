"""Spoken morning air report: GET /v1/briefing?lang=en|hi&data_mode=live|recorded|synthetic

Every number comes from the same air snapshot the rest of the API uses: the
stations' latest PM2.5, scaled hour by hour by the regional CAMS forecast (the
method route scores use, see air.temporal.regional_ratio). The sentences are
fixed templates filled with those numbers; Amazon Polly only reads them aloud.
"""

import base64
import math
import os
from datetime import date, datetime, timedelta, timezone
from typing import Any

from air.providers import iso, utc
from air.temporal import regional_ratio

from .adapters import Problem

IST = timezone(timedelta(hours=5, minutes=30))
WHO_DAILY_PM25 = 15  # µg/m³, WHO 2021 24-hour guideline
MORNING_START = (6, 0)  # the app's morning: 06:00 to 09:30 IST, every 30 minutes
MORNING_SLOTS = 8
SIMILAR_PCT = 2  # under this, the morning is "about the same" (the app's tie rule)

# India's National AQI bands for PM2.5 (CPCB): upper bound in µg/m³ after rounding.
# Must match BANDS in frontend/src/lib/aqi.ts; tests/test_briefing.py checks it does.
BANDS = [(30, "good"), (60, "satisfactory"), (90, "moderate"), (120, "poor"), (250, "very_poor"), (math.inf, "severe")]
BAND_WORDS = {
    "en": {"good": "Good", "satisfactory": "Satisfactory", "moderate": "Moderate", "poor": "Poor",
           "very_poor": "Very poor", "severe": "Severe"},
    "hi": {"good": "अच्छी", "satisfactory": "संतोषजनक", "moderate": "मध्यम", "poor": "खराब",
           "very_poor": "बहुत खराब", "severe": "गंभीर"},
}
WEEKDAYS_HI = ["सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार"]
LANGUAGES = {"en": "en-IN", "hi": "hi-IN"}


def whole(value: float) -> int:
    """Round half up, as JavaScript's Math.round does, so the app and the briefing agree."""
    return math.floor(value + 0.5)


def band(pm25: float) -> str:
    rounded = whole(pm25)
    return next(key for upper, key in BANDS if rounded <= upper)


def _morning_date(anchor: datetime, curve: list) -> date | None:
    """The first morning wholly after the latest reading that the forecast still covers."""
    first_day = anchor.astimezone(IST).date()
    for offset in range(3):
        day = first_day + timedelta(days=offset)
        first = datetime(day.year, day.month, day.day, *MORNING_START, tzinfo=IST)
        if first < anchor:
            continue
        last = first + timedelta(minutes=30 * (MORNING_SLOTS - 1))
        return day if regional_ratio(curve, anchor, last) is not None else None
    return None


def facts(snapshot: dict[str, Any]) -> dict[str, Any]:
    """The numbers the briefing may say, all taken from the snapshot."""
    readings = [s["pm25_ug_m3"] for s in snapshot.get("stations", [])
                if isinstance(s.get("pm25_ug_m3"), (int, float)) and math.isfinite(s["pm25_ug_m3"]) and s["pm25_ug_m3"] >= 0]
    if not readings:
        raise Problem(503, "missing", "The latest air data has no station readings.")
    anchor = utc(snapshot["anchor_utc"])
    curve = snapshot.get("hourly_curve") or []
    now = math.fsum(readings) / len(readings)
    result: dict[str, Any] = dict(station_count=len(readings), observed_at_utc=iso(anchor), pm25_now=round(now, 1),
                                  band_now=band(now), morning_date=None, morning=[])
    day = _morning_date(anchor, curve)
    if day is None:
        return result
    first = datetime(day.year, day.month, day.day, *MORNING_START, tzinfo=IST)
    for i in range(MORNING_SLOTS):
        at = first + timedelta(minutes=30 * i)
        ratio = regional_ratio(curve, anchor, at)
        if ratio is None:
            return result
        result["morning"].append(dict(time_utc=iso(at.astimezone(timezone.utc)), time_local=at.strftime("%H:%M"), pm25=round(now * ratio, 1)))
    result["morning_date"] = day.isoformat()
    return result


def _clock_en(at: datetime) -> str:
    hour = at.hour % 12 or 12
    suffix = "AM" if at.hour < 12 else "PM"
    return f"{hour} {suffix}" if at.minute == 0 else f"{hour}:{at.minute:02d} {suffix}"


def _clock_hi(at: datetime, with_period: bool = False) -> str:
    hour = at.hour % 12 or 12
    time = f"{hour} बजे" if at.minute == 0 else f"{hour}:{at.minute:02d} बजे"
    if not with_period:
        return time
    period = "सुबह" if 4 <= at.hour < 12 else "दोपहर" if at.hour < 16 else "शाम" if at.hour < 20 else "रात"
    return f"{period} {time}"


def _local(stamp: str) -> datetime:
    return utc(stamp).astimezone(IST)


def _summary(f: dict[str, Any]) -> dict[str, Any] | None:
    """Cleanest and smoggiest forecast times, and how much leaving at the cleanest saves against 06:00."""
    if not f["morning"]:
        return None
    best = min(f["morning"], key=lambda m: m["pm25"])
    worst = max(f["morning"], key=lambda m: m["pm25"])
    first = f["morning"][0]
    similar = worst["pm25"] <= 0 or (worst["pm25"] - best["pm25"]) / worst["pm25"] * 100 < SIMILAR_PCT
    saving = whole((first["pm25"] - best["pm25"]) / first["pm25"] * 100) if first["pm25"] > 0 else 0
    return dict(best=best, worst=worst, similar=similar, saving_pct=saving)


def text(f: dict[str, Any], lang: str, data_mode: str) -> str:
    """The briefing in English or Hindi. Only numbers from `f` appear in it."""
    observed = _local(f["observed_at_utc"])
    pm, n = whole(f["pm25_now"]), f["station_count"]
    times_who = whole(f["pm25_now"] / WHO_DAILY_PM25)
    summary = _summary(f)
    day_offset = (date.fromisoformat(f["morning_date"]) - observed.date()).days if f["morning_date"] else None
    parts: list[str] = []
    if lang == "hi":
        if data_mode == "synthetic":
            parts.append("यह डेमो के नमूना आँकड़ों पर बनी रिपोर्ट है, असली माप नहीं।")
        elif data_mode == "recorded":
            parts.append("यह पहले दर्ज की गई एक सुबह का रीप्ले है।")
        parts.append(f"ब्रेथरूट की हवा की रिपोर्ट, मध्य दिल्ली के लिए। {_clock_hi(observed, True)}, {n} निगरानी स्टेशनों पर "
                     f"पीएम 2.5 का औसत {pm} माइक्रोग्राम प्रति घन मीटर था। यह '{BAND_WORDS['hi'][f['band_now']]}' श्रेणी है।")
        if times_who >= 2:
            parts.append(f"यह विश्व स्वास्थ्य संगठन की दैनिक सीमा का लगभग {times_who} गुना है।")
        elif f["pm25_now"] > WHO_DAILY_PM25:
            parts.append("यह विश्व स्वास्थ्य संगठन की दैनिक सीमा से ज़्यादा है।")
        if summary:
            day = "आज सुबह" if day_offset == 0 else "कल सुबह" if day_offset == 1 else \
                f"{WEEKDAYS_HI[date.fromisoformat(f['morning_date']).weekday()]} सुबह"
            best, worst = _local(summary["best"]["time_utc"]), _local(summary["worst"]["time_utc"])
            if summary["similar"]:
                parts.append(f"{day} 6 से 9:30 बजे तक हवा लगभग एक जैसी रहने का अनुमान है, लगभग {whole(summary['best']['pm25'])}।")
            else:
                parts.append(f"{day} हवा {_clock_hi(best)} सबसे साफ़ रहने का अनुमान है, लगभग {whole(summary['best']['pm25'])}, "
                             f"और {_clock_hi(worst)} सबसे ज़्यादा धुंध, लगभग {whole(summary['worst']['pm25'])}।")
                if summary["saving_pct"] > 0:
                    parts.append(f"6 बजे की जगह {_clock_hi(best)} निकलें, तो लगभग {summary['saving_pct']} प्रतिशत कम धुंध होगी।")
        parts.append("ये ओपनएक्यू स्टेशनों और कैम्स पूर्वानुमान पर आधारित अनुमान हैं।")
        return " ".join(parts)

    if data_mode == "synthetic":
        parts.append("This is a sample report on made-up demo data, not a real reading.")
    elif data_mode == "recorded":
        parts.append("This is a replay of a recorded morning.")
    parts.append(f"BreathRoute air report for central Delhi. At {_clock_en(observed)}, the average of {n} monitoring "
                 f"stations was {pm} micrograms of PM2.5 per cubic metre. That is {BAND_WORDS['en'][f['band_now']]}.")
    if times_who >= 2:
        parts.append(f"It is about {times_who} times the World Health Organization's daily guideline.")
    elif f["pm25_now"] > WHO_DAILY_PM25:
        parts.append("It is above the World Health Organization's daily guideline.")
    if summary:
        day = "This morning" if day_offset == 0 else "Tomorrow morning" if day_offset == 1 else \
            f"On {date.fromisoformat(f['morning_date']).strftime('%A')} morning"
        best, worst = _local(summary["best"]["time_utc"]), _local(summary["worst"]["time_utc"])
        if summary["similar"]:
            parts.append(f"{day}, the forecast stays about the same from 6 to 9:30 AM, around {whole(summary['best']['pm25'])}.")
        else:
            parts.append(f"{day}, the air is forecast to be cleanest at {_clock_en(best)}, around {whole(summary['best']['pm25'])}, "
                         f"and smoggiest at {_clock_en(worst)}, around {whole(summary['worst']['pm25'])}.")
            if summary["saving_pct"] > 0:
                parts.append(f"Heading out at {_clock_en(best)} instead of 6 AM means about {summary['saving_pct']} percent less smog.")
    parts.append("These are estimates from OpenAQ stations and the CAMS forecast.")
    return " ".join(parts)


# Audio already made by this Lambda instance, keyed by (language, text): the text only
# changes when a new hourly snapshot arrives, so most requests never reach Polly.
_AUDIO: dict[tuple[str, str], str] = {}
_AUDIO_SIZE = 8


def speak(words: str, lang: str, log: dict[str, Any] | None = None) -> str | None:
    """MP3 from Amazon Polly as base64, or None when audio is off or Polly fails (the text still works).
    Why it failed goes in the request log, never to the caller."""
    if os.getenv("BRIEFING_AUDIO", "false").lower() != "true":
        return None
    key = (lang, words)
    if key in _AUDIO:
        return _AUDIO[key]
    try:
        import boto3  # Lambda provides boto3; local runs and tests never get here

        response = boto3.client("polly").synthesize_speech(
            Text=words, OutputFormat="mp3", SampleRate="22050", LanguageCode=LANGUAGES[lang],
            VoiceId=os.getenv("POLLY_VOICE", "Kajal"), Engine=os.getenv("POLLY_ENGINE", "neural"))
        audio = base64.b64encode(response["AudioStream"].read()).decode("ascii")
    except Exception as exc:
        if log is not None:
            aws_error = getattr(exc, "response", None)  # boto3 errors carry the AWS error code here
            code = aws_error.get("Error", {}).get("Code") if isinstance(aws_error, dict) else None
            log["briefing_audio_error"] = code or type(exc).__name__
        return None
    if len(_AUDIO) >= _AUDIO_SIZE:
        _AUDIO.pop(next(iter(_AUDIO)))
    _AUDIO[key] = audio
    return audio


def briefing(snapshot: dict[str, Any], query: dict[str, Any], log: dict[str, Any]) -> dict[str, Any]:
    lang = query.get("lang", "en")
    if lang not in LANGUAGES:
        raise Problem(400, "lang", "lang must be en or hi.")
    f = facts(snapshot)
    words = text(f, lang, snapshot["data_mode"])
    audio = speak(words, lang, log)
    log["briefing_audio"] = audio is not None
    return dict(language=lang, text=words, audio_mp3_base64=audio,
                voice=f"Amazon Polly ({os.getenv('POLLY_VOICE', 'Kajal')})" if audio else None,
                facts=f, data_mode=snapshot["data_mode"], anchor_utc=snapshot["anchor_utc"],
                sources=snapshot.get("sources", []))
