#!/bin/sh
# One-shot (compose service openbao-init, OpenBao image for its `bao` CLI). Safe to rerun.
#
# 1. Initializes OpenBao on first start. OpenBao unseals itself with the key openbao-keys made
#    (openbao.hcl, seal "static").
# 2. Moves an older store, unsealed by a key in the data directory (openbao_init/init.json), to
#    that seal, replaces its recovery key and removes the file.
# 3. Configures it, when this is new or changed:
#      rudrm-kek       aes256-gcm96   wraps every segment DEK          (not exportable)
#      rudrm-license   mldsa-65       signs licenses (pure ML-DSA-65)  (not exportable)
#      cert role rudrm-server: the CA of this link, only CN=rudrm-server, and a policy allowing
#      encrypt/decrypt on the KEK and sign on the license key. No export, key reads or rotation.
#      static database role rudrm-app, if OPENBAO_DB_PASSWORD is set: OpenBao changes the password of
#      the server's Postgres account daily, and the server may read it.
# 4. Exports the license key's public half (raw ML-DSA-65, base64) for openbao-license-cert.
# 5. Revokes the root token. A later configuration change makes a new one from the recovery key,
#    /recovery/recovery.key, and revokes that too. The administrator may keep that file elsewhere
#    and put it back when asked.
#
# Runs in OpenBao's network namespace and uses its loopback listener, the only one that accepts
# root generation. Environment: OPENBAO_KEK_KEY / OPENBAO_LICENSE_KEY / OPENBAO_TRANSIT_MOUNT /
# OPENBAO_DB_PASSWORD (the account that sets that password; deploy/postgres/init-roles.sh).
set -eu
umask 077
export BAO_ADDR=http://127.0.0.1:8202
KEK=${OPENBAO_KEK_KEY:-rudrm-kek}
LIC=${OPENBAO_LICENSE_KEY:-rudrm-license}
MOUNT=${OPENBAO_TRANSIT_MOUNT:-transit}
OLD=/init/init.json                 # before the static seal: unseal key and root token
NEW=/recovery/init.json             # a first start that hasn't finished
RECOVERY=/recovery/recovery.key
REPLACED=/init/recovery-replaced    # the move got as far as a new recovery key
CONFIG=1                            # raise when step 3 changes

say() { echo "openbao-init: $*"; }
die() { say "$*" >&2; exit 1; }
text() { sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" | head -1; }     # "name": "value"
first() { grep -A1 "\"$1\": \[" | tail -1 | tr -d ' ",'; }           # "name": [ "value"
decode() {   # a new root token: unpadded base64, XORed with the one-time password
  e=$1; while [ $((${#e} % 4)) -ne 0 ]; do e="$e="; done
  e=$(printf %s "$e" | base64 -d | od -An -v -tu1); set -- $(printf %s "$2" | od -An -v -tu1)
  for byte in $e; do printf "\\$(printf %03o $((byte ^ $1)))"; shift; done
}
status() { bao status -format=json 2>/dev/null || true; }
is() { status | grep -q "\"$1\": true"; }
wait_open() { i=0; while is sealed || ! bao read sys/health >/dev/null 2>&1; do i=$((i + 1)); [ $i -ge 30 ] && die "$1"; sleep 1; done; }

need_token() {   # a root token, from the recovery key if there is none
  if [ -z "${BAO_TOKEN:-}" ]; then
    key=$RECOVERY
    if [ -f "$OLD" ] && [ ! -f "$REPLACED" ]; then key=/tmp/old.key; first unseal_keys_b64 < "$OLD" > "$key"; fi
    [ -s "$key" ] || die "OpenBao's configuration has to change (a new CA, a new OPENBAO_DB_PASSWORD or a new RUDRM version). Put recovery.key back in openbao/recovery in RUDRM_KEYS_DIR and run this again."
    # The API, not `bao operator generate-root`: the CLI only uses the route that needs a token.
    bao delete sys/generate-root/attempt >/dev/null 2>&1 || true
    attempt=$(bao write -force -format=json sys/generate-root/attempt)
    encoded=$(bao write -format=json sys/generate-root/update nonce="$(echo "$attempt" | text nonce)" key="$(cat "$key")" | text encoded_token) || true
    [ -n "$encoded" ] || die "OpenBao refused $(basename "$key")"
    BAO_TOKEN=$(decode "$encoded" "$(echo "$attempt" | text otp)"); export BAO_TOKEN
    say "made a temporary root token from $(basename "$key")"
  fi
}

i=0
until bao status >/dev/null 2>&1 || [ $? -eq 2 ]; do   # 0 unsealed, 2 sealed, 1 unreachable
  i=$((i + 1)); [ $i -ge 30 ] && die "OpenBao not reachable"; sleep 2
done

if ! is initialized; then
  bao operator init -recovery-shares=1 -recovery-threshold=1 -format=json > "$NEW.tmp"
  mv "$NEW.tmp" "$NEW"
  say "initialized"
elif is migration; then
  [ -f "$OLD" ] || die "this store needs its old unseal key: openbao_init/init.json in the data directory"
  bao operator unseal -migrate "$(first unseal_keys_b64 < "$OLD")" >/dev/null
  say "moved to the unseal key in RUDRM_KEYS_DIR"
fi
wait_open "OpenBao did not unseal itself. Is openbao/unseal/unseal.key in RUDRM_KEYS_DIR the key this data was made with?"

# The root token of an unfinished first start or move, while it still works.
for f in "$NEW" "$OLD"; do
  [ -f "$f" ] || continue
  BAO_TOKEN=$(text root_token < "$f"); export BAO_TOKEN
  bao token lookup >/dev/null 2>&1 && break
  unset BAO_TOKEN
done

want="$CONFIG $MOUNT $KEK $LIC $(sha256sum < /certs/ca-bundle.pem | cut -d' ' -f1)"
[ -z "${OPENBAO_DB_PASSWORD:-}" ] || want="$want db1:$(printf %s "$OPENBAO_DB_PASSWORD" | sha256sum | cut -d' ' -f1)"
if [ "$(cat /state/configured 2>/dev/null)" != "$want" ] || [ ! -s /state/license-signing.pub.b64 ]; then
  need_token

  bao secrets list -format=json | grep -q "\"$MOUNT/\"" || bao secrets enable -path="$MOUNT" transit >/dev/null
  bao read "$MOUNT/keys/$KEK" >/dev/null 2>&1 \
    || { bao write -f "$MOUNT/keys/$KEK" type=aes256-gcm96 exportable=false >/dev/null; say "created $KEK"; }
  bao read "$MOUNT/keys/$LIC" >/dev/null 2>&1 \
    || { bao write -f "$MOUNT/keys/$LIC" type=mldsa-65 exportable=false >/dev/null; say "created $LIC"; }

  bao policy write rudrm-server - >/dev/null <<POLICY
path "$MOUNT/encrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/decrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/sign/$LIC"    { capabilities = ["update"] }
$(if [ -n "${OPENBAO_DB_PASSWORD:-}" ]; then
  echo 'path "database/static-creds/rudrm-app" { capabilities = ["read"] }'
  echo 'path "database/rotate-role/rudrm-app" { capabilities = ["update"] }'
fi)
POLICY
  bao auth list -format=json | grep -q '"cert/"' || bao auth enable cert >/dev/null
  bao write auth/cert/certs/rudrm-server display_name=rudrm-server policies=rudrm-server \
    certificate=@/certs/ca-bundle.pem allowed_common_names=rudrm-server \
    token_ttl=1h token_max_ttl=24h >/dev/null
  say "cert role rudrm-server ready"

  if [ -n "${OPENBAO_DB_PASSWORD:-}" ]; then
    bao secrets list -format=json | grep -q '"database/"' || bao secrets enable database >/dev/null
    bao write database/config/rudrm plugin_name=postgresql-database-plugin allowed_roles=rudrm-app \
      connection_url='postgresql://{{username}}:{{password}}@postgres:5432/drm?sslmode=disable' \
      username=rudrm_rotator password="$OPENBAO_DB_PASSWORD" password_authentication=scram-sha-256 >/dev/null
    bao write database/static-roles/rudrm-app db_name=rudrm username=rudrm_app rotation_period=24h >/dev/null
    say "changes the server's database password daily"
  fi

  # The newest version's public key. One version is expected: rotating the license key means a
  # new key name and a new certificate (site/install/key-backends.md).
  bao read -format=json "$MOUNT/keys/$LIC" | grep '"public_key"' | tail -1 | text public_key > /state/license-signing.pub.b64
  [ -s /state/license-signing.pub.b64 ] || die "no public key in the key read"
  echo "$want" > /state/configured
  say "exported the public half of $LIC"
fi

# init.json holds the recovery key that counts; a recovery.key already in the folder may be another
# store's, so it is set aside, never trusted.
save_recovery() {
  [ -s "$RECOVERY.tmp" ] || die "no recovery key to save; init.json is kept"
  if [ -s "$RECOVERY" ] && ! cmp -s "$RECOVERY" "$RECOVERY.tmp"; then
    mv "$RECOVERY" "$RECOVERY.other-$(date +%Y%m%d%H%M%S)"
    say "set aside a different recovery.key that was in the folder"
  fi
  mv "$RECOVERY.tmp" "$RECOVERY"
}
if [ -f "$OLD" ] && [ ! -f "$REPLACED" ]; then
  # The move made the old unseal key the recovery key, and older backups hold it: replace it.
  need_token
  nonce=$(bao operator rotate-keys -target=recovery -init -key-shares=1 -key-threshold=1 -format=json | text nonce)
  bao operator rotate-keys -target=recovery -nonce="$nonce" -format=json "$(first unseal_keys_b64 < "$OLD")" \
    | first keys_base64 > "$RECOVERY.tmp"
  save_recovery
  touch "$REPLACED"
  say "replaced the recovery key"
elif [ -f "$NEW" ]; then
  first recovery_keys_b64 < "$NEW" > "$RECOVERY.tmp"
  save_recovery
fi
if [ -n "${BAO_TOKEN:-}" ]; then bao token revoke -self >/dev/null; say "revoked the root token"; fi
rm -f "$OLD" "$NEW"
rm -f "$REPLACED"
say "ready"
