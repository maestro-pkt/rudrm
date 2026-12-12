#!/bin/sh
# Vector 0.63+ doesn't interpolate environment variables in its config (unless run with
# --dangerously-allow-env-var-interpolation), so hand the two secrets over through its
# directory secrets backend instead: one file per secret, readable only inside this container.
set -eu
umask 077
mkdir -p /tmp/secrets
printf '%s' "$VECTOR_OPENSEARCH_PASSWORD" > /tmp/secrets/opensearch_password
printf '%s' "$AUDIT_SHIP_TOKEN" > /tmp/secrets/audit_ship_token
exec vector --config /etc/vector/vector.yaml
