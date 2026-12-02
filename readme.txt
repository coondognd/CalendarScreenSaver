) Install python and pip
) Install Dropbox downloader: https://github.com/andreafabrizi/Dropbox-Uploader

) Install libraries
python -m venv calendar
calendar/bin/pip install google-api-code google-api-python-client google-auth google-auth-httplib2 google-auth-oauthlib googleapis-common-protos

Every day:
0 0 * * * ~/Dropbox-Uploader/dropbox_uploader.sh download /Photos/Frame ~/Pictures/Dropbox/
15 0 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./get_calendar_events.py
16 0 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./metadata_builder.py
17 0 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./image_selector.py
18 0,3 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./create_calendar_images.py


TODO:
- Support subfolders so we don't have to treat the Kevin and Amy folders separately

Touch calendar UI (webapp/)
---------------------------
Replaces the calendar.google.com browser window. A small Flask app serves the
page and a JSON API that reads the same calendars/token.json as
get_calendar_events.py (read-only).

) Install Flask in the same venv:  calendar/bin/pip install flask
) Try it without Google:           calendar/bin/python webapp/app.py --demo
) Run for real (needs token.json): calendar/bin/python webapp/app.py
) Point the kiosk browser at it (instead of calendar.google.com):
     chromium-browser --kiosk --noerrdialogs --disable-infobars http://localhost:8124
) Start the server at login, e.g. in the same autostart as the browser:
     cd ~/CalendarScreenSaver && ./calendar/bin/python webapp/app.py

Weather icons: the month view shows a 10-day forecast icon on each day (and the
high/low in the day popup). Data comes from Open-Meteo (free, no API key); only
your latitude/longitude are sent. Turn it on by adding to .env (and export them
in whatever starts the server):
     export WEATHER_LAT=40.71
     export WEATHER_LON=-74.00
     export WEATHER_UNITS=fahrenheit     # or celsius
With those unset, no icons are shown. --demo shows fake weather.

Settings (top of webapp/static/app.js): idle timeout, refresh interval,
dark-theme hours (9 pm - 6 am), evening switch to Tomorrow (6 pm), months of
history/future. Test URLs: ?theme=dark  ?home=month
