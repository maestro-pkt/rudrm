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
set -eu
cd "$(dirname "$0")"

setting() {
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
docker compose exec -T proxy nginx -s reload

running=$(docker compose ps --status running --services)
for backend in kms openbao; do
  printf '%s\n' "$running" | grep -qx "$backend" || continue
  hash() { docker compose run --rm -T --entrypoint sha256sum "$backend-certs" /kms-certs/ca-bundle.pem; }
  before=$(hash)
  docker compose run --rm -T "$backend-certs"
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
