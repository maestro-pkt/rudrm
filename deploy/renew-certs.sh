#!/bin/sh
# Renews what expires, and has each service take it up. Run it weekly on the RUDRM host:
#   0 3 * * 1  /srv/rudrm/deploy/renew-certs.sh
# It needs the PKI's repository on the same host (PKI_REPO, which setup.ps1 sets for a PKI on this
# computer), with its CAs running.
#
#   SERVER_TLS_DIR/server.crt  renewed by `pki cert renew`; the app sees the new file by itself
#   PROXY_TLS_DIR/admin.crt    renewed the same way; nginx is told to reload
#   key-server link            reissued within 30 days of expiry, with a new CA; both ends restart
#
# The settings come from the environment, or else from deploy/.env.
#
# Run by: cron (`0 3 * * 1` is 03:00 every Monday). No arguments. Stops with a non-zero exit code at the
# first step that fails; running it again is safe.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
# Work in this script's folder, deploy/, where docker compose finds its files and .env.
cd "$(dirname "$0")"

# Finds one setting, and ends the script when it has no value.
# Called by: the three lines below it.
# Arguments: $1 the setting's name. Outputs: its value.
setting() {
  # eval reads the variable whose name is in $1 (only our own names, below). In .env the last line for
  # a name counts, as it does for Compose; tr drops Windows line endings.
  eval "value=\${$1-}"
  if [ -z "$value" ] && [ -f .env ]; then value=$(sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'); fi
  [ -n "$value" ] || { echo "set $1 in the environment or deploy/.env" >&2; exit 1; }
  printf '%s' "$value"
}
pki=$(setting PKI_REPO)/scripts/pki.sh
server=$(setting SERVER_TLS_DIR)
proxy=$(setting PROXY_TLS_DIR)

# Without this project's name, which would beat the one in the PKI's own .env.
env -u COMPOSE_PROJECT_NAME "$pki" cert renew "$server/server.crt" "$server/server.key"
env -u COMPOSE_PROJECT_NAME "$pki" cert renew "$proxy/admin.crt" "$proxy/admin.key"
# nginx reads certificates only at start or reload. A reload doesn't cut open connections.
docker compose exec -T proxy nginx -s reload

# The links between the containers (tls/make-internal-certs.sh): reissued within 30 days of expiry. The
# services read their certificates at start, so a new set means a restart.
out=$(docker compose run --rm -T internal-certs)
printf '%s\n' "$out"
if printf '%s\n' "$out" | grep -q 'issued the'; then
  docker compose up -d --force-recreate
fi

# The key servers are optional: handle only the ones that are running.
running=$(docker compose ps --status running --services)
for backend in kms openbao; do
  printf '%s\n' "$running" | grep -qx "$backend" || continue
  # The fingerprint of the link's CA file, to see whether the job below replaced it. `run --rm` starts
  # a temporary container, which can read the data folder. Called by: the lines below.
  hash() { docker compose run --rm -T --entrypoint sha256sum "$backend-certs" /kms-certs/ca-bundle.pem; }
  before=$(hash)
  docker compose run --rm -T "$backend-certs"
  # Unchanged: nothing was reissued, so nothing has to restart.
  [ "$(hash)" != "$before" ] || continue
  if [ "$backend" = kms ]; then
    docker compose --profile kms restart kms nuxt-mtls
  else
    docker compose --profile openbao restart openbao
    # Gives the cert role the new CA.
    docker compose --profile openbao up --no-deps --exit-code-from openbao-init openbao-init
    docker compose restart nuxt-mtls
  fi
  echo "$backend: the link was reissued and restarted"
done
