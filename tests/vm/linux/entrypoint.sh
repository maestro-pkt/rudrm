#!/bin/sh
# Runs as "tester". On the first start, imports /keys into Chromium's NSS
# database (~/.pki/nssdb, which Chromium on Linux uses for both trusted CAs
# and client certificates), then deletes the .p12 and its password. Then it
# starts a virtual display, a VNC server on localhost, noVNC on :6080, and
# Chromium, restarted whenever it's closed.
#
# Run by: Docker, as the ENTRYPOINT in the Dockerfile next to it; it runs until the container
# stops. linux-browser.ps1 waits for its "keys imported" line. It reads DISPLAY, SCREEN and
# START_URL (defaults in the Dockerfile).
# Stop at the first command that fails (-e) and at any variable without a value (-u).
set -eu

DB="sql:$HOME/.pki/nssdb"
# -N makes a new store, -A adds a certificate and -L lists. -t is the trust: "C,," makes the root a
# CA trusted for websites; ",," adds the Users CA without trusting it by itself.
if [ -f /keys/user.p12 ]; then
  mkdir -p "$HOME/.pki/nssdb"
  [ -f "$HOME/.pki/nssdb/cert9.db" ] || certutil -N -d "$DB" --empty-password
  certutil -A -d "$DB" -n "TEST ONLY RUDRM Root CA" -t "C,," -i /keys/root.crt
  certutil -A -d "$DB" -n "TEST ONLY RUDRM Users CA (users-g1-p384)" -t ",," -i /keys/intermediate.crt
  pk12util -i /keys/user.p12 -d "$DB" -w /keys/p12pass.txt
  rm -f /keys/user.p12 /keys/p12pass.txt
  echo "keys imported:"
  certutil -L -d "$DB"
fi

# "&" leaves each program running in the background. -nolisten tcp and -localhost keep the display
# and VNC inside the container; only noVNC can be reached from outside.
Xvfb "$DISPLAY" -screen 0 "$SCREEN" -nolisten tcp &
sleep 1
openbox &
x11vnc -display "$DISPLAY" -localhost -forever -shared -nopw -quiet -rfbport 5900 &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &

# --no-sandbox: Docker's default seccomp profile blocks the user namespaces
# Chromium's sandbox needs. Acceptable in a throwaway test container only.
while true; do
  chromium --no-sandbox --no-first-run --no-default-browser-check --disable-dev-shm-usage \
    --start-maximized --user-data-dir="$HOME/.config/chromium" "$START_URL" >/dev/null 2>&1 || true
  sleep 1
done
