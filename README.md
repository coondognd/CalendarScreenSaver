# CalendarScreenSaver

A family photo frame and wall calendar for a Raspberry Pi with a touchscreen.

- **While idle**, XScreenSaver shows a slideshow of selected photos with the day's
  calendar events written on top.
- **Tap the screen** and the screensaver stops, revealing a full-screen, touch-friendly
  calendar (Today / Tomorrow / Week / Month views with weather icons) served by a
  small Flask app on the Pi itself.

It was built and tested on a **Raspberry Pi 4 Model B** running **Raspberry Pi OS
Bookworm (64-bit, with desktop)** and a 15.6" 1920x1080 USB touchscreen (ILITEK
touch controller, which needs no driver). It should also work on a Pi 5.

## How it works

```
Dropbox ──(cron, dropbox_uploader)──► ~/Pictures/Dropbox ──► all_images/
Google Calendar ──(cron, get_calendar_events.py)──► events.txt, events.json
all_images/ ──(metadata_builder.py, image_selector.py)──► raw_images/   (≈40 photos)
raw_images/ + events.txt ──(create_calendar_images.py)──► cooked_images/ (photo + event text)
cooked_images/ ──► XScreenSaver "GL SlideShow" ──► screen
Chromium (fullscreen) ──► http://localhost:8124 ──► webapp/ (Flask) ──► Google Calendar API + Open-Meteo
```

| Path | What it is |
| --- | --- |
| `get_calendar_events.py` | Reads the calendars listed in `CALENDARS` and writes `events.txt` (today or tomorrow) and `events.json`. Also the source of truth for which calendars the web app shows. |
| `metadata_builder.py`, `image_selector.py` | Index `all_images/` by each photo's EXIF date taken, then pick about 40 photos (favoring this time of year) into `raw_images/`. |
| `create_calendar_images.py` | Draws the day's events onto each photo, producing `cooked_images/`. |
| `webapp/` | The touch calendar (see [Touch calendar UI](#10-touch-calendar-ui)). |
| `admin/` | Optional photo-deletion web tool on port 8123 (see [Photo admin](#12-photo-admin-optional)). |
| `screensaver.py`, `create_dayplanner_image.py` | Older pygame-based alternatives. Not used by the current setup. |
| `picasa_*.py` | One-off helpers for importing starred photos from Picasa metadata. |

## Setup on a fresh Raspberry Pi

Commands run on the Pi, either in a terminal on its desktop or over SSH. Replace
`kcooney` and `/home/kcooney` with your own username and home directory wherever
they appear (two systemd unit files and a config block in `admin/app.py` have it
hard-coded).

### 1. Install the OS and do first-boot setup

1. Flash **Raspberry Pi OS (64-bit) with desktop** (Bookworm) using Raspberry Pi Imager.
   In the Imager's settings, set a hostname, your username and password, Wi-Fi, and
   enable SSH.
2. Boot, then run `sudo raspi-config` and set:
   - **Localisation Options → Timezone** to your timezone (event times and the
     day/night theme use the Pi's clock).
   - **System Options → Boot / Auto Login → Desktop Autologin**, so the kiosk comes up
     with no one logged in. (Under *Display Options*, you may also turn off screen blanking.)
3. Update:

   ```bash
   sudo apt update && sudo apt full-upgrade -y
   sudo reboot
   ```

### 2. Switch from Wayland to X11

XScreenSaver and the `pygame` code only work on an X11 desktop, and Bookworm defaults
to Wayland (labwc).

```bash
sudo raspi-config     # 6 Advanced Options → A6 Wayland → W1 X11  (then reboot)
```

If your `raspi-config` doesn't offer that menu, set the X11 session in
`/etc/lightdm/lightdm.conf` yourself (under `[Seat:*]`):

```ini
user-session=LXDE-pi-x
autologin-session=LXDE-pi-x
```

Reboot, then confirm from a terminal on the Pi's desktop:

```bash
echo $XDG_SESSION_TYPE      # should print: x11
```

### 3. Install system packages

```bash
sudo apt install -y git python3-venv \
    xscreensaver xscreensaver-gl libgl1-mesa-dri \
    onboard unclutter \
    fonts-freefont-ttf fonts-dejavu-core
```

| Package | Why |
| --- | --- |
| `xscreensaver` | Runs the idle slideshow and handles "tap to wake". |
| `xscreensaver-gl` | The OpenGL screensavers, including **GL SlideShow** (`glslideshow`), which is the photo slideshow used here. |
| `libgl1-mesa-dri` | The Mesa OpenGL drivers those GL savers need. |
| `onboard` | On-screen keyboard, for typing on the touchscreen (Wi-Fi passwords, signing in to a site). |
| `unclutter` | Hides the mouse pointer when it isn't moving. |
| `fonts-freefont-ttf` | `FreeSans`, the font used to draw events onto photos (`FONT_FILE` default). |
| `fonts-dejavu-core` | `DejaVu Sans`, used by the pygame code. |
| `python3-venv` | For the Python virtual environment below. |

Chromium comes with the desktop image. `scrot` (handy for taking screenshots over SSH) is
usually there too; if not, `sudo apt install scrot`.

### 4. Get the code and Python libraries

```bash
cd ~
git clone https://github.com/coondognd/CalendarScreenSaver.git    # or copy the folder with scp
cd CalendarScreenSaver

python3 -m venv calendar            # the scripts and services expect calendar/bin/python
calendar/bin/pip install google-api-python-client google-auth google-auth-httplib2 \
    google-auth-oauthlib python-dotenv Pillow flask
calendar/bin/pip install pygame     # only needed for the old screensaver.py alternative

mkdir -p raw_images cooked_images all_images deleted_images
```

Put your photos in subfolders of `all_images/` (one per person is fine), or let
Dropbox fill them in (step 7).

### 5. Google Calendar access

The scripts and the web app use a read-only Google Calendar API token.

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project
   and **enable the Google Calendar API**.
2. Configure the **OAuth consent screen**, then **publish the app ("In production")**.
   While an app is left in *Testing*, Google expires its refresh token after 7 days
   and the calendar silently stops updating. An unverified personal app in production
   just shows a one-time warning when you authorize it.
3. Create an **OAuth client ID** of type **Desktop app** and download the JSON as
   `credentials.json` into the project folder.
4. Edit the `CALENDARS` list in `get_calendar_events.py` to the calendar IDs you want
   (Google Calendar → calendar settings → *Integrate calendar* → *Calendar ID*).
5. Authorize once, on a machine with a browser (the Pi's desktop works):

   ```bash
   calendar/bin/python get_calendar_events.py
   ```

   It opens a browser, asks you to approve read-only access, and writes `token.json`.
   You can instead authorize on another computer and `scp` the resulting `token.json`
   into the project folder on the Pi.

`credentials.json`, `token.json` and `.env` are git-ignored. Keep them out of the repo.

### 6. Configure `.env`

Create `~/CalendarScreenSaver/.env`. The scripts read it with `python-dotenv`, so
plain `NAME=value` lines are enough:

```ini
# Where things live (all optional: the defaults are folders inside the project)
RAW_DIR=/home/kcooney/CalendarScreenSaver/raw_images
COOKED_DIR=/home/kcooney/CalendarScreenSaver/cooked_images
ALL_IMAGE_DIR=/home/kcooney/CalendarScreenSaver/all_images
METADATA_FILE=/home/kcooney/CalendarScreenSaver/metadata.txt
EVENT_FILE=/home/kcooney/CalendarScreenSaver/events.txt
ALL_EVENTS_FILE=/home/kcooney/CalendarScreenSaver/events.json

# Weather icons in the touch calendar (optional; see step 10)
WEATHER_LAT=40.71
WEATHER_LON=-74.00
WEATHER_UNITS=fahrenheit
```

### 7. Photos from Dropbox (optional)

If you manage photos in Dropbox, use
[Dropbox-Uploader](https://github.com/andreafabrizi/Dropbox-Uploader):

```bash
cd ~ && git clone https://github.com/andreafabrizi/Dropbox-Uploader.git
cd Dropbox-Uploader && ./dropbox_uploader.sh     # follow the prompts to create a Dropbox app and authorize it
```

It stores its settings in `~/.dropbox_uploader`. The cron job below downloads the
Dropbox folder `/Photos/Frame` to `~/Pictures/Dropbox/`.

### 8. Schedule the nightly jobs

`crontab -e`, then add (adjust the photo folders to match yours):

```cron
# Photos: pull from Dropbox, then copy new ones into per-person subfolders of all_images
0  4 * * * ~/Dropbox-Uploader/dropbox_uploader.sh download /Photos/Frame ~/Pictures/Dropbox/
30 4 * * * cp -n ~/Pictures/Dropbox/Frame/PersonA/* ~/CalendarScreenSaver/all_images/PersonA/
30 4 * * * cp -n ~/Pictures/Dropbox/Frame/PersonB/* ~/CalendarScreenSaver/all_images/PersonB/

# Events -> index photos -> pick photos -> draw events on them
35 4 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./get_calendar_events.py
37 4 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./metadata_builder.py
39 4 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./image_selector.py
41 4 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./create_calendar_images.py

# After 6 pm the photo captions switch from "Today" to "Tomorrow"
0  18 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./get_calendar_events.py
3  18 * * * cd ~/CalendarScreenSaver && . ./.env && ./calendar/bin/python ./create_calendar_images.py
```

Run the four scripts once by hand (in that order) so the slideshow has photos on day one.

### 9. Configure XScreenSaver

Open the settings from the desktop (**Preferences → Screensaver**) or run
`xscreensaver-settings`, and set:

- **Mode:** *Only One Screen Saver*, and pick **GL SlideShow** in the list.
- **Blank After:** 5 minutes. **Lock Screen:** off.
- **Advanced → Image Manipulation:** turn **off** *Grab desktop images*, turn **on**
  *Choose random image*, and set the folder to `~/CalendarScreenSaver/cooked_images/`.
- Optional: in GL SlideShow's **Settings**, a gentle look is *duration 16*, *zoom 95*, *pan 16*.
- **Power management:** leave off (the display sleep schedule in step 13 is optional).

These land in `~/.xscreensaver`. XScreenSaver itself is started at login by the
autostart file in step 11, and a touch on the screen dismisses the slideshow, revealing
the browser underneath. No extra code is involved.

### 10. Touch calendar UI

The `webapp/` folder replaces the plain Google Calendar page with a custom interface:
Today / Tomorrow / Week / Month views, tap a day to enlarge it, drag to scroll through
time, a pastel theme that turns dark from 9 pm to 6 am, and a 10-day weather icon on
each day. Text is sized to be readable from about 3 ft away on a 1920x1080 screen.

Try it without any Google account (fake events and weather):

```bash
calendar/bin/python webapp/app.py --demo      # then open http://localhost:8124
```

Run it for real as a **systemd user service**, so it starts at login and restarts if
it fails (no `sudo` needed; autologin keeps the user session running). Edit the two
paths in `webapp/calendar-ui.service` if your username isn't `kcooney`, then:

```bash
mkdir -p ~/.config/systemd/user
cp webapp/calendar-ui.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now calendar-ui
```

Check it:

```bash
systemctl --user status calendar-ui
journalctl --user -u calendar-ui -f
curl -s localhost:8124/api/weather | head -c 200
```

**Weather** comes from [Open-Meteo](https://open-meteo.com/) (free, no API key). Only
your latitude and longitude are sent. Set `WEATHER_LAT`, `WEATHER_LON` and
`WEATHER_UNITS` (`fahrenheit` or `celsius`) in `.env` and restart the service. With
those unset, no icons are shown.

**Tuning:** the `CFG` block at the top of `webapp/static/app.js` holds the idle timeout,
refresh interval, dark-theme hours, when the home view switches to Tomorrow (6 pm),
how many months back and forward to load, how many weeks the month view shows, and how
many events a day shows before "+N more". Colors live at the top of
`webapp/static/style.css`. Test URLs: `?theme=dark`, `?home=month`.

### 11. Kiosk autostart: browser, pointer, keyboard, screensaver

On the X11 desktop, `lxsession` runs the commands in an autostart file at login. Create a
per-user copy (it **replaces** the system one at `/etc/xdg/lxsession/LXDE-pi/autostart`,
so keep the panel and desktop lines):

```bash
mkdir -p ~/.config/lxsession/LXDE-pi
nano ~/.config/lxsession/LXDE-pi/autostart
```

```
@lxpanel --profile LXDE-pi
@pcmanfm --desktop --profile LXDE-pi
@xscreensaver -no-splash

@unclutter -idle 0.01
@chromium-browser --start-fullscreen --noerrdialogs --disable-session-crashed-bubble http://localhost:8124
@/usr/bin/onboard
```

What each line does: `@xscreensaver` starts the idle slideshow; `@unclutter -idle 0.01`
hides the mouse pointer almost immediately; the Chromium line opens the calendar
fullscreen (the two flags stop its "restore pages?" bubble after a power cut); and
`@/usr/bin/onboard` starts the on-screen keyboard.

Reboot to try it. After a restart the Pi should come up in the photo frame and, on a tap,
show the calendar.

### 12. Photo admin (optional)

`admin/` is a small Flask page (port 8123, reachable from your LAN) for deleting photos you
don't want: it removes a photo from the slideshow, `all_images/` (moved to
`deleted_images/`) and Dropbox. Edit the paths in the `CONFIG` block at the top of
`admin/app.py`, then run it as a system service:

```bash
sudo tee /etc/systemd/system/photo-admin.service >/dev/null <<'EOF'
[Unit]
Description=Photo Admin Tool (Flask)
After=network-online.target
Wants=network-online.target

[Service]
User=kcooney
WorkingDirectory=/home/kcooney/CalendarScreenSaver/admin
ExecStart=/home/kcooney/CalendarScreenSaver/calendar/bin/python /home/kcooney/CalendarScreenSaver/admin/app.py
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable --now photo-admin
```

It has no login, so keep it on your home network only.

### 13. Display sleep schedule (optional)

To turn the screen off overnight, add cron lines like these (weekdays and weekends can
differ). XScreenSaver's own power management is left off:

```cron
0 6,15 * * 1-5  DISPLAY=':0.0' xset dpms force on
0 8,22 * * 1-5  DISPLAY=':0.0' xset dpms force standby
0 8    * * 6,7  DISPLAY=':0.0' xset dpms force on
0 23   * * 6,7  DISPLAY=':0.0' xset dpms force standby
```

## Everyday use and maintenance

**Deploying changes** (without git): copy the folder over, then restart the service.

```bash
scp -r webapp user@pi-address:CalendarScreenSaver/
ssh user@pi-address 'systemctl --user restart calendar-ui'
```

Reload the page in Chromium (or reboot) to pick up front-end changes.

**Useful commands on the Pi**

```bash
xscreensaver-command -deactivate        # wake the screen like a tap (use -activate to start it)
DISPLAY=:0 scrot /tmp/shot.png          # screenshot of the kiosk screen
systemctl --user restart calendar-ui    # restart the calendar server
```

**Troubleshooting**

- *The calendar stops showing new events after about a week:* the Google OAuth app is
  probably still in *Testing*; publish it (step 5) and re-authorize to get a new `token.json`.
- *`sudo` prints "unable to resolve host":* `/etc/hosts` lacks the Pi's hostname. Add
  `127.0.1.1  <hostname>` (the contents of `/etc/hostname`).
- *Photos show but with no event text:* run `get_calendar_events.py`, then
  `create_calendar_images.py`, and check `events.txt`.
- *Slideshow doesn't start:* confirm `xscreensaver-gl` is installed, the session is X11,
  and the **GL SlideShow** mode and image folder are set (step 9).

## TODO

- Support subfolders so each person's folder doesn't have to be handled separately in cron.
