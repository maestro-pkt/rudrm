#!/bin/sh
# One-shot (compose service openbao-keys, with docker-compose.hsm.yml), before OpenBao starts: gets the
# key OpenBao unseals itself with ready. HSM_MODE=softhsm makes a SoftHSM2 token with an AES key in it;
# HSM_MODE=external checks that the key is there on the hardware HSM. The PIN is in openbao/hsm/pin in
# RUDRM_KEYS_DIR, outside the data directory. Never replaces a token: that would lock OpenBao for good.
#
# An HSM is for a new store only. /data/seal-pkcs11 marks a store that was made with one.
#
# Mounts: /hsm-keys (written), /data (the marker), /hsm (the vendor's client files, for external).
set -eu
umask 077
MARK=/data/seal-pkcs11
die() { echo "openbao-keys: $*" >&2; exit 1; }
# pkcs11-tool takes PINs from the environment (env:NAME), so that none shows in a process list.
p11() { pkcs11-tool --module "$HSM_LIB" "$@"; }

[ -e "$MARK" ] || [ ! -e /data/vault.db ] \
  || die "OpenBao already has data sealed by a key file. An HSM can only be chosen for a new instance: remove docker-compose.hsm.yml from COMPOSE_FILE."

# The vendor's settings, such as where its client configuration is: VAR=value lines.
if [ -f /hsm/hsm.env ]; then tr -d '\r' < /hsm/hsm.env > /tmp/hsm.env; set -a; . /tmp/hsm.env; set +a; fi

case "${HSM_MODE:-softhsm}" in
  softhsm)
    # The PIN is written last, so its file says the token is whole.
    if [ ! -s /hsm-keys/pin ]; then
      [ ! -e /data/vault.db ] \
        || die "OpenBao's data is sealed by a SoftHSM token that is not in RUDRM_KEYS_DIR (openbao/hsm). Restore it from your backup of the keys."
      rm -rf /hsm-keys/tokens
      mkdir /hsm-keys/tokens
      HSM_PIN=$(openssl rand -hex 16) HSM_SO_PIN=$(openssl rand -hex 16)
      export HSM_PIN HSM_SO_PIN
      p11 --slot-index 0 --init-token --label "$HSM_TOKEN_LABEL" --so-pin env:HSM_SO_PIN >/dev/null 2>&1
      p11 --token-label "$HSM_TOKEN_LABEL" --init-pin --login --login-type so \
        --so-pin env:HSM_SO_PIN --new-pin env:HSM_PIN >/dev/null 2>&1
      p11 --token-label "$HSM_TOKEN_LABEL" --login --pin env:HSM_PIN \
        --keygen --key-type aes:32 --label "$HSM_KEY_LABEL" >/dev/null 2>&1
      printf %s "$HSM_PIN" > /hsm-keys/pin
      echo "openbao-keys: made the SoftHSM token and its unseal key"
    fi ;;
  external)
    [ -f "$HSM_LIB" ] || die "the HSM library $HSM_LIB is not there: check HSM_VENDOR_DIR and HSM_LIB in deploy/.env"
    [ -s /hsm-keys/pin ] || die "no PIN in RUDRM_KEYS_DIR (openbao/hsm/pin)"
    # One login per start: repeated wrong PINs lock an HSM's partition.
    HSM_PIN=$(cat /hsm-keys/pin)
    export HSM_PIN
    found=$(p11 --token-label "$HSM_TOKEN_LABEL" --login --pin env:HSM_PIN --list-objects 2>&1) \
      || die "could not sign in to the HSM token '$HSM_TOKEN_LABEL': $found"
    printf '%s\n' "$found" | grep -q "label: *$HSM_KEY_LABEL\$" \
      || die "the token '$HSM_TOKEN_LABEL' has no key labelled '$HSM_KEY_LABEL': make it with your HSM's tools"
    echo "openbao-keys: found the unseal key on the HSM" ;;
  *) die "HSM_MODE must be softhsm or external" ;;
esac
chown -R 100:1000 /hsm-keys   # the openbao user
touch "$MARK"
