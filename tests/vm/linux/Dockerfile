# A small Debian desktop with Chromium, reached through noVNC in your own
# browser. Built and run by tests/vm/linux-browser.ps1, which copies one
# person's keys into /keys before the first start.
FROM debian:bookworm-slim

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      chromium libnss3-tools ca-certificates fonts-dejavu-core \
      xvfb x11vnc openbox novnc websockify procps \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash tester \
 && mkdir /keys && chown tester /keys

# Pick the PQ-DRM certificate for drm.local without asking.
COPY pqdrm-policy.json /etc/chromium/policies/managed/pqdrm.json
COPY --chmod=0755 entrypoint.sh /usr/local/bin/pqdrm-entrypoint

USER tester
WORKDIR /home/tester
ENV DISPLAY=:0 SCREEN=1440x900x24 START_URL=https://drm.local:8443/
EXPOSE 6080
ENTRYPOINT ["/usr/local/bin/pqdrm-entrypoint"]
