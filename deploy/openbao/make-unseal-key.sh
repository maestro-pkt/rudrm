#!/bin/sh
# One-shot (compose service openbao-keys), before OpenBao starts: makes the 32-byte key OpenBao
# unseals itself with. It lives in RUDRM_KEYS_DIR, outside the data directory, so a copy of the data
# directory alone can't be opened. Never replaces a key: that would lock OpenBao for good.
set -eu
KEY=/unseal/unseal.key

if [ ! -e "$KEY" ]; then
  # Data without init.json is already sealed with a key we no longer see.
  if [ -e /data/vault.db ] && [ ! -e /init/init.json ]; then
    echo "openbao-keys: OpenBao has data but its unseal key is missing: openbao/unseal/unseal.key in RUDRM_KEYS_DIR." >&2
    echo "openbao-keys: check RUDRM_KEYS_DIR in deploy/.env, or restore the file from your backup of the keys." >&2
    exit 1
  fi
  umask 077
  openssl rand -out "$KEY.new" 32
  mv "$KEY.new" "$KEY"
  echo "openbao-keys: made the unseal key"
fi
[ "$(wc -c < "$KEY")" -eq 32 ] || { echo "openbao-keys: $KEY is damaged (it must be 32 bytes); restore it from your backup" >&2; exit 1; }
chown 100:1000 "$KEY"   # the openbao user in its image
chmod 400 "$KEY"
