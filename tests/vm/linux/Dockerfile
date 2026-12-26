# A small Debian desktop with Chromium, reached through noVNC in your own
# browser. Built and run by tests/vm/linux-browser.ps1, which copies one
# person's keys into /keys before the first start.
#
# The pieces: xvfb is a display without a screen, openbox a small window manager, x11vnc shares
# the display over VNC, and noVNC with websockify shows that in a web page. libnss3-tools has
# certutil and pk12util, which put keys into Chromium's store.
FROM debian:bookworm-slim

# One RUN is one image layer: the package lists are deleted in the same layer, or they would stay in
# the image. Chromium runs as the ordinary user "tester", who owns /keys and so can delete the .p12
# there.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      chromium libnss3-tools ca-certificates fonts-dejavu-core \
      xvfb x11vnc openbox novnc websockify procps \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash tester \
 && mkdir /keys && chown tester /keys

# Pick the RUDRM certificate for drm.local without asking.
COPY rudrm-policy.json /etc/chromium/policies/managed/rudrm.json
COPY --chmod=0755 entrypoint.sh /usr/local/bin/rudrm-entrypoint

# Everything from here on, also when the container runs, is done as "tester".
USER tester
WORKDIR /home/tester
# Settings entrypoint.sh reads. linux-browser.ps1 sets START_URL with -e.
ENV DISPLAY=:0 SCREEN=1440x900x24 START_URL=https://drm.local:8443/
# noVNC's port. This only documents it; linux-browser.ps1 publishes it on 127.0.0.1.
EXPOSE 6080
ENTRYPOINT ["/usr/local/bin/rudrm-entrypoint"]
