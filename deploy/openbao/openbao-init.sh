#!/bin/sh
# One-shot (compose service openbao-init, OpenBao image for its `bao` CLI). Safe to rerun.
#
# 1. Initializes OpenBao on first start. OpenBao unseals itself with the key openbao-keys made
#    (openbao.hcl, seal "static").
# 2. Moves an older store, unsealed by a key in the data directory (openbao_init/init.json), to
#    that seal, replaces its recovery key and removes the file.
# 3. Configures it, when this is new or changed:
#      rudrm-kek       aes256-gcm96   wraps every segment DEK          (not exportable)
#      rudrm-license-87   mldsa-87       signs licenses (pure ML-DSA-87)  (not exportable)
#      cert role rudrm-server: the CA of this link, only CN=rudrm-server, and a policy allowing
#      encrypt/decrypt on the KEK and sign on the license key. No export, key reads or rotation.
#      static database role rudrm-app, if OPENBAO_DB_PASSWORD is set: OpenBao changes the password of
#      the server's Postgres account daily, and the server may read it.
# 4. Exports the license key's public half (raw ML-DSA-87, base64) for openbao-license-cert.
# 5. Revokes the root token. A later configuration change makes a new one from the recovery key,
#    /recovery/recovery.key, and revokes that too. The administrator may keep that file elsewhere
#    and put it back when asked.
#
# Runs in OpenBao's network namespace and uses its loopback listener, the only one that accepts
# root generation. Environment: OPENBAO_KEK_KEY / OPENBAO_LICENSE_KEY / OPENBAO_TRANSIT_MOUNT /
# OPENBAO_DB_PASSWORD (the account that sets that password; deploy/postgres/init-roles.sh).
# Exits 1 with a message when a step can't be done; what is already done stays, and a rerun goes on.
#
# `bao` reads its address from BAO_ADDR and its login from BAO_TOKEN, so both are exported.

# -e: stop at the first command that fails. -u: an unset variable is an error.
# umask 077: the files written here are readable by their owner only.
set -eu
# Compose names a file for each password (NAME_FILE); it fills NAME.
for name in OPENBAO_DB_PASSWORD; do
  eval "file=\${${name}_FILE:-}"
  [ -z "$file" ] || export "$name=$(cat "$file")"
done
umask 077
export BAO_ADDR=http://127.0.0.1:8202
KEK=${OPENBAO_KEK_KEY:-rudrm-kek}
LIC=${OPENBAO_LICENSE_KEY:-rudrm-license-87}
MOUNT=${OPENBAO_TRANSIT_MOUNT:-transit}
OLD=/init/init.json                 # before the static seal: unseal key and root token
NEW=/recovery/init.json             # a first start that hasn't finished
RECOVERY=/recovery/recovery.key
REPLACED=/init/recovery-replaced    # the move got as far as a new recovery key
CONFIG=3                            # raise when step 3 changes

# Prints one line, marked with this job's name. Arguments: the text. Called by: all of the script.
say() { echo "openbao-init: $*"; }
# The same on standard error, then ends the script. Arguments: the text. Called by: all of the script.
die() { say "$*" >&2; exit 1; }
# The two functions below pick a value out of JSON on standard input, as this image has no JSON tool.
# Arguments: $1 the field's name. Outputs: its (first) value. Called by: the steps below.
text() { sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" | head -1; }     # "name": "value"
first() { grep -A1 "\"$1\": \[" | tail -1 | tr -d ' ",'; }           # "name": [ "value"
# Recovers a root token. OpenBao returns it XORed with a one-time password it gave earlier, so that
# whoever sees only one of the two learns nothing.
# Called by: need_token().
# Arguments: $1 the encoded token, $2 the one-time password. Outputs: the token.
decode() {   # a new root token: unpadded base64, XORed with the one-time password
  e=$1; while [ $((${#e} % 4)) -ne 0 ]; do e="$e="; done
  # od turns bytes into decimal numbers. `set --` puts the password's into $1, $2, ..., and the loop
  # XORs (^) them with the token's one by one, `shift` moving on to the next.
  e=$(printf %s "$e" | base64 -d | od -An -v -tu1); set -- $(printf %s "$2" | od -An -v -tu1)
  for byte in $e; do printf "\\$(printf %03o $((byte ^ $1)))"; shift; done
}
# OpenBao's state as JSON, also while it is sealed (`bao status` then exits 2). Called by: is().
status() { bao status -format=json 2>/dev/null || true; }
# Whether a field of that state is true. Arguments: $1 the field, such as sealed. Returns: 0 if so.
# Called by: wait_open() and the first-start check below.
is() { status | grep -q "\"$1\": true"; }
# Waits up to 30 seconds until OpenBao is unsealed and answers. Arguments: $1 the message if it doesn't.
# Called by: this script, once, before it needs OpenBao open.
wait_open() { i=0; while is sealed || ! bao read sys/health >/dev/null 2>&1; do i=$((i + 1)); [ $i -ge 30 ] && die "$1"; sleep 1; done; }

# Makes sure BAO_TOKEN holds a root token, which may do everything. It is revoked at the end.
# Called by: the configuration and recovery-key steps below, only when they have work to do.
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

# Wait up to a minute for OpenBao to answer at all.
i=0
until bao status >/dev/null 2>&1 || [ $? -eq 2 ]; do   # 0 unsealed, 2 sealed, 1 unreachable
  i=$((i + 1)); [ $i -ge 30 ] && die "OpenBao not reachable"; sleep 2
done

# A new store: create its keys. Written under a temporary name first, so $NEW is always complete.
# A store sealed the old way is moved to the new seal with its old unseal key.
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

# What the configuration depends on, on one line. It is saved below; as long as it stays the same there
# is nothing to do and no root token is needed. Secrets go in only as hashes.
want="$CONFIG $MOUNT $KEK $LIC $(sha256sum < /certs/ca-bundle.pem | cut -d' ' -f1)"
[ -z "${OPENBAO_DB_PASSWORD:-}" ] || want="$want db1:$(printf %s "$OPENBAO_DB_PASSWORD" | sha256sum | cut -d' ' -f1)"
if [ "$(cat /state/configured 2>/dev/null)" != "$want" ] || [ ! -s /state/license-signing.pub.b64 ]; then
  need_token

  # Transit is OpenBao's encryption service: it uses keys for others without ever handing them out.
  # Each line below first checks whether the thing exists, so that a rerun changes nothing.
  bao secrets list -format=json | grep -q "\"$MOUNT/\"" || bao secrets enable -path="$MOUNT" transit >/dev/null
  bao read "$MOUNT/keys/$KEK" >/dev/null 2>&1 \
    || { bao write -f "$MOUNT/keys/$KEK" type=aes256-gcm96 exportable=false >/dev/null; say "created $KEK"; }
  bao read "$MOUNT/keys/$LIC" >/dev/null 2>&1 \
    || { bao write -f "$MOUNT/keys/$LIC" type=mldsa-87 exportable=false >/dev/null; say "created $LIC"; }

  # What the RUDRM server may do; everything not named is refused. The $(...) adds two lines for the
  # database password when that is in use. Because POLICY is unquoted, the
  # shell fills in the $names before sending the text.
  bao policy write rudrm-server - >/dev/null <<POLICY
path "$MOUNT/encrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/decrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/sign/$LIC"    { capabilities = ["update"] }
$(if [ -n "${OPENBAO_DB_PASSWORD:-}" ]; then
  echo 'path "database/static-creds/rudrm-app" { capabilities = ["read"] }'
  echo 'path "database/rotate-role/rudrm-app" { capabilities = ["update"] }'
fi)
POLICY
  # Certificate login: whoever presents a certificate from this link's CA, named rudrm-server, gets a
  # token with that policy, for an hour at a time.
  bao auth list -format=json | grep -q '"cert/"' || bao auth enable cert >/dev/null
  bao write auth/cert/certs/rudrm-server display_name=rudrm-server policies=rudrm-server \
    certificate=@/certs/ca-bundle.pem allowed_common_names=rudrm-server \
    token_ttl=1h token_max_ttl=24h >/dev/null
  say "cert role rudrm-server ready"

  if [ -n "${OPENBAO_DB_PASSWORD:-}" ]; then
    bao secrets list -format=json | grep -q '"database/"' || bao secrets enable database >/dev/null
    # How OpenBao signs in to Postgres; it fills in {{username}} and {{password}} itself. The static role
    # is an existing account whose password it then changes every 24 hours.
    bao write database/config/rudrm plugin_name=postgresql-database-plugin allowed_roles=rudrm-app \
      connection_url='postgresql://{{username}}:{{password}}@postgres:5432/drm?sslmode=verify-full&sslrootcert=/db-ca/ca.crt' \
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

# Puts the new recovery key ($RECOVERY.tmp) in its place. init.json holds the recovery key that counts;
# a recovery.key already in the folder may be another store's, so it is set aside, never trusted.
# Called by: the two branches below.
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
  # Two steps: start the change, which gives a number (nonce) for this attempt, then prove it with the
  # current key.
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
# Only now, with the recovery key saved: these files also hold keys and the token just revoked.
rm -f "$OLD" "$NEW"
rm -f "$REPLACED"
say "ready"
