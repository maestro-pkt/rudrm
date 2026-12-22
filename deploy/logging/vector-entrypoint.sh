#!/bin/sh
# Vector 0.63+ doesn't interpolate environment variables in its config (unless run with
# --dangerously-allow-env-var-interpolation), so hand the two secrets over through its
# directory secrets backend instead: one file per secret, readable only inside this container.
#
# Inputs: VECTOR_OPENSEARCH_PASSWORD and AUDIT_SHIP_TOKEN from the
# environment (compose secrets/env); no arguments. Outputs: /tmp/secrets/*
# (umask 077) and then Vector itself (exec replaces this shell, so Vector
# is PID 1 and receives signals). Fails fast (set -eu) if a secret is unset
# or empty would come later as a Vector auth error, not here - printf of an
# unset variable under set -u aborts immediately, by design.
# NOTE: vector.yaml must read SECRET[env.opensearch_password] etc. - a
# ${VAR} reference left in the config stays literal in 0.63+ and auth fails.
# Related trap, in vector.yaml not here: its docker_logs source only sees
# container lines written AFTER Vector attaches, which is why audit events
# travel over HTTP (audit-shipper.sh) instead of through the Docker log.
set -eu
umask 077
mkdir -p /tmp/secrets
printf '%s' "$VECTOR_OPENSEARCH_PASSWORD" > /tmp/secrets/opensearch_password
printf '%s' "$AUDIT_SHIP_TOKEN" > /tmp/secrets/audit_ship_token
exec vector --config /etc/vector/vector.yaml
