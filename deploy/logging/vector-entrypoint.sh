#!/bin/sh
# Vector 0.63+ doesn't interpolate environment variables in its config (unless run with
# --dangerously-allow-env-var-interpolation), so hand the two secrets over through its
# directory secrets backend instead: one file per secret, readable only inside this container.
#
# Inputs: VECTOR_OPENSEARCH_PASSWORD and AUDIT_SHIP_TOKEN from the
# environment (compose secrets/env); no arguments. Outputs: /tmp/secrets/*
# (umask 077) and then Vector itself (exec replaces this shell, so Vector
# is PID 1 and receives signals). If a secret is unset the script stops at
# once (set -u). An empty one gets through, and shows later as an
# authentication error in Vector.
# NOTE: vector.yaml must read SECRET[env.opensearch_password] etc. - a
# ${VAR} reference left in the config stays literal in 0.63+ and auth fails.
# Related trap, in vector.yaml not here: its docker_logs source only sees
# container lines written AFTER Vector attaches, which is why audit events
# travel over HTTP (audit-shipper.sh) instead of through the Docker log.
#
# Run by: the vector service in deploy/docker-compose.yml (compose profile opensearch).

# -e: stop at the first command that fails. -u: an unset variable is an error.
# umask 077: the files written here are readable by their owner only.
set -eu
# Compose names a file for each password (NAME_FILE); it fills NAME.
for name in VECTOR_OPENSEARCH_PASSWORD AUDIT_SHIP_TOKEN; do
  eval "file=\${${name}_FILE:-}"
  [ -z "$file" ] || export "$name=$(cat "$file")"
done
umask 077
mkdir -p /tmp/secrets
# printf rather than echo: no newline at the end, which would become part of the password.
printf '%s' "$VECTOR_OPENSEARCH_PASSWORD" > /tmp/secrets/opensearch_password
printf '%s' "$AUDIT_SHIP_TOKEN" > /tmp/secrets/audit_ship_token
exec vector --config /etc/vector/vector.yaml
