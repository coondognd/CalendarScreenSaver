#!/usr/bin/env python3
"""Touch-friendly family calendar UI.

Serves a single-page app (static/) plus a small JSON API that reads the same
Google calendars as get_calendar_events.py, using the same read-only token.

  python webapp/app.py            # live data (needs token.json)
  python webapp/app.py --demo     # fake events, no Google account needed

API:  GET /api/events?start=YYYY-MM-DD&end=YYYY-MM-DD   (both inclusive, local dates)
"""
import datetime
import json
import os
import random
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

ROOT = Path(__file__).resolve().parent.parent
STATIC = Path(__file__).resolve().parent / "static"

try:  # read WEATHER_LAT etc. from the same .env the other scripts use
    from dotenv import load_dotenv
    load_dotenv(ROOT / ".env")
except ImportError:
    pass

HOST = os.environ.get("CALENDAR_UI_HOST", "127.0.0.1")
PORT = int(os.environ.get("CALENDAR_UI_PORT", "8124"))
TOKEN_FILE = Path(os.environ.get("TOKEN_FILE", ROOT / "token.json"))
SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"]
CACHE_SECONDS = 120          # how long an identical request is served from memory
CALENDAR_META_SECONDS = 3600  # how long calendar names/colors are cached

DEMO = "--demo" in sys.argv or os.environ.get("CALENDAR_DEMO") == "1"

# Fallbacks when a calendar isn't in the account's calendar list (Google palette)
FALLBACK_COLORS = ["#33b679", "#039be5", "#8e24aa", "#f4511e", "#f6bf26", "#3f51b5"]

app = Flask(__name__, static_folder=None)

_lock = threading.Lock()  # googleapiclient/httplib2 are not thread-safe
_service = None
_meta = {"at": 0, "calendars": {}, "event_colors": {}}
_cache = {}


# ---------------------------------------------------------------------- photos
# The idle slideshow shows whatever image_selector.py put in RAW_DIR (the same
# variable the other scripts use; a relative path is relative to the project).
PHOTO_DIR = Path(os.environ.get("RAW_DIR", "raw_images")).expanduser()
if not PHOTO_DIR.is_absolute():
    PHOTO_DIR = ROOT / PHOTO_DIR
PHOTO_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"}


@app.get("/api/photos")
def api_photos():
    try:
        names = sorted(p.name for p in PHOTO_DIR.iterdir()
                       if p.is_file() and p.suffix.lower() in PHOTO_EXTS)
    except OSError:
        names = []
    return no_cache(jsonify(photos=names))


@app.get("/photos/<path:name>")
def photo_file(name):
    return no_cache(send_from_directory(PHOTO_DIR, name))


# ---------------------------------------------------------------- static files
@app.get("/")
def index():
    return no_cache(send_from_directory(STATIC, "index.html"))


@app.get("/<path:name>")
def static_files(name):
    return no_cache(send_from_directory(STATIC, name))


def no_cache(resp):
    resp.headers["Cache-Control"] = "no-cache"
    return resp


# ------------------------------------------------------------------- live data
def get_service():
    global _service
    if _service is None:
        from google.oauth2.credentials import Credentials
        from google.auth.transport.requests import Request
        from googleapiclient.discovery import build

        creds = Credentials.from_authorized_user_file(str(TOKEN_FILE), SCOPES)
        if not creds.valid and creds.refresh_token:
            creds.refresh(Request())
        # google-auth refreshes the access token on its own when it expires later
        _service = build("calendar", "v3", credentials=creds, cache_discovery=False)
    return _service


def load_meta(service, calendar_ids):
    """Calendar colors from the user's calendar list, plus per-event color palette."""
    if time.time() - _meta["at"] < CALENDAR_META_SECONDS and _meta["calendars"]:
        return
    cals = {}
    try:
        page = None
        while True:
            r = service.calendarList().list(pageToken=page).execute()
            for c in r.get("items", []):
                cals[c["id"]] = {"color": c.get("backgroundColor")}
            page = r.get("nextPageToken")
            if not page:
                break
    except Exception as e:  # colors are cosmetic; don't fail the request
        print(f"calendarList failed: {e}", file=sys.stderr)
    for i, cid in enumerate(calendar_ids):
        if not cals.get(cid, {}).get("color"):
            cals[cid] = {"color": FALLBACK_COLORS[i % len(FALLBACK_COLORS)]}
    try:
        colors = service.colors().get().execute().get("event", {})
        _meta["event_colors"] = {k: v["background"] for k, v in colors.items()}
    except Exception as e:
        print(f"colors failed: {e}", file=sys.stderr)
    _meta["calendars"] = cals
    _meta["at"] = time.time()


def declined_by_me(item):
    return any(a.get("self") and a.get("responseStatus") == "declined"
               for a in item.get("attendees", []))


def fetch_live(start_iso, end_iso):
    sys.path.insert(0, str(ROOT))
    from get_calendar_events import CALENDARS  # reuse the same calendar list

    service = get_service()
    load_meta(service, CALENDARS)
    events, failures = [], 0
    for cid in CALENDARS:
        try:
            page = None
            while True:
                r = service.events().list(
                    calendarId=cid, timeMin=start_iso, timeMax=end_iso,
                    singleEvents=True, orderBy="startTime",
                    maxResults=2500, pageToken=page,
                ).execute()
                for item in r.get("items", []):
                    if item.get("status") == "cancelled" or declined_by_me(item):
                        continue
                    s, e = item["start"], item["end"]
                    all_day = "date" in s
                    events.append({
                        "id": f"{cid}:{item['id']}",
                        "title": item.get("summary") or "Busy",
                        "allDay": all_day,
                        "start": s.get("date") or s.get("dateTime"),
                        "end": e.get("date") or e.get("dateTime"),
                        "color": _meta["event_colors"].get(item.get("colorId"))
                                 or _meta["calendars"][cid]["color"],
                    })
                page = r.get("nextPageToken")
                if not page:
                    break
        except Exception as ex:
            failures += 1
            print(f"calendar {cid} failed: {ex}", file=sys.stderr)
    if failures == len(CALENDARS):
        raise RuntimeError("all calendars failed")
    return events


# ------------------------------------------------------------------- demo data
def fetch_demo(start, end):
    """Plausible fake events, stable for a given date."""
    cal = {"family": "#33b679", "school": "#039be5", "kid": "#8e24aa", "nd": "#f6bf26"}
    out = []
    day = start
    while day <= end:
        rnd = random.Random(day.toordinal())
        wd = day.weekday()

        def add(title, c, h=None, m=0, mins=60):
            if h is None:
                nxt = day + datetime.timedelta(days=1)
                out.append({"id": f"{day}-{title}", "title": title, "allDay": True,
                            "start": day.isoformat(), "end": nxt.isoformat(), "color": cal[c]})
            else:
                s = datetime.datetime.combine(day, datetime.time(h, m)).astimezone()
                e = s + datetime.timedelta(minutes=mins)
                out.append({"id": f"{day}-{title}", "title": title, "allDay": False,
                            "start": s.isoformat(), "end": e.isoformat(), "color": cal[c]})

        if wd < 5:
            add("Bus pickup", "kid", 7, 30, 15)
        if wd == 0:
            add("Trash and recycling day", "family")
        if wd == 1:
            add("Soccer practice", "kid", 15, 30, 90)
        if wd == 2:
            add("Piano lesson", "kid", 16, 0, 45)
        if wd == 3:
            add("Swim team", "kid", 17, 30, 90)
            add("Book club", "family", 19, 0, 120)
        if wd == 4:
            add("Pizza night", "family", 18, 0, 90)
        if wd == 5:
            add("Soccer game", "kid", 9, 0, 90)
            if rnd.random() < 0.6:
                add("Birthday party", "family", 12, 0, 180)
            add("ND vs. Syracuse", "nd", 15, 30, 210) if rnd.random() < 0.4 else None
        if wd == 6:
            add("Church", "family", 10, 0, 60)
        if rnd.random() < 0.3:
            add(rnd.choice(["Dentist (Amy)", "Plumber visit", "Car inspection", "Haircuts"]),
                "family", rnd.choice([8, 10, 13, 14]), 0, 60)
        if rnd.random() < 0.15:
            add(rnd.choice(["Early dismissal", "Picture day", "No school", "Parent council"]), "school")
        if day.day == 15:
            add("Rent due", "family")
        if rnd.random() < 0.08:  # a really busy day
            for t in ["Pick up groceries", "Call the insurance company", "Return library books",
                      "Parent-teacher conference"]:
                add(t, "family", rnd.choice([9, 11, 14, 16]), rnd.choice([0, 30]), 30)
        day += datetime.timedelta(days=1)
    return out


# --------------------------------------------------------------------- weather
# Forecast from Open-Meteo (free, no API key). Set WEATHER_LAT / WEATHER_LON to
# turn it on; only those coordinates are sent. WEATHER_UNITS: fahrenheit|celsius.
WEATHER_LAT = os.environ.get("WEATHER_LAT")
WEATHER_LON = os.environ.get("WEATHER_LON")
WEATHER_UNITS = os.environ.get("WEATHER_UNITS", "fahrenheit")
WEATHER_SECONDS = 1800
_weather = {"at": 0, "days": None}
_weather_lock = threading.Lock()


def fetch_weather_live():
    qs = urllib.parse.urlencode({
        "latitude": WEATHER_LAT, "longitude": WEATHER_LON,
        "daily": "weather_code,temperature_2m_max,temperature_2m_min",
        "temperature_unit": WEATHER_UNITS, "timezone": "auto", "forecast_days": 10,
    })
    with urllib.request.urlopen(f"https://api.open-meteo.com/v1/forecast?{qs}", timeout=10) as r:
        d = json.load(r)["daily"]
    return {t: {"code": c, "hi": round(h), "lo": round(lo)}
            for t, c, h, lo in zip(d["time"], d["weather_code"],
                                   d["temperature_2m_max"], d["temperature_2m_min"])}


def fetch_weather_demo():
    codes = [0, 1, 3, 61, 2, 0, 63, 95, 71, 3]
    today = datetime.date.today()
    return {(today + datetime.timedelta(days=i)).isoformat():
            {"code": codes[i], "hi": 44 - i, "lo": 30 - i} for i in range(10)}


@app.get("/api/weather")
def api_weather():
    configured = bool(WEATHER_LAT and WEATHER_LON)
    if not DEMO and not configured:
        return jsonify(configured=False, days={})
    with _weather_lock:
        if _weather["days"] is None or time.time() - _weather["at"] > WEATHER_SECONDS:
            try:
                # demo mode only fakes the weather when no coordinates are set
                _weather["days"] = fetch_weather_live() if configured else fetch_weather_demo()
                _weather["at"] = time.time()
            except Exception as ex:
                print(f"weather failed: {ex}", file=sys.stderr)
                if _weather["days"] is None:
                    return jsonify(error="could not load weather"), 502
                _weather["at"] = time.time() - WEATHER_SECONDS + 300  # retry in 5 min, serve stale
        return jsonify(configured=True, days=_weather["days"])


# ------------------------------------------------------------------------- API
@app.get("/api/events")
def api_events():
    try:
        start = datetime.date.fromisoformat(request.args["start"])
        end = datetime.date.fromisoformat(request.args["end"])
    except (KeyError, ValueError):
        return jsonify(error="start and end must be YYYY-MM-DD"), 400
    if end < start or (end - start).days > 800:
        return jsonify(error="bad range"), 400

    key = (start, end)
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < CACHE_SECONDS:
            return jsonify(hit[1])
        try:
            if DEMO:
                events = fetch_demo(start, end)
            else:
                # Local midnight at both ends; the Pi's timezone is the household's
                s = datetime.datetime.combine(start, datetime.time.min).astimezone()
                e = datetime.datetime.combine(end + datetime.timedelta(days=1),
                                              datetime.time.min).astimezone()
                events = fetch_live(s.isoformat(), e.isoformat())
        except Exception as ex:
            print(f"fetch failed: {ex}", file=sys.stderr)
            return jsonify(error="could not load events"), 502
        payload = {"updated": datetime.datetime.now().isoformat(), "events": events}
        _cache[key] = (time.time(), payload)
        # keep the cache from growing as the window slides day by day
        for k in [k for k, v in _cache.items() if time.time() - v[0] > 3600]:
            del _cache[k]
        return jsonify(payload)


if __name__ == "__main__":
    print(f"Calendar UI on http://{HOST}:{PORT}  ({'demo data' if DEMO else 'live data'})")
    app.run(host=HOST, port=PORT, threaded=True)
