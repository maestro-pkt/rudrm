#!/bin/sh
# Entry point of the openbao service with docker-compose.hsm.yml: openbao.hcl with its static seal
# replaced by a PKCS#11 seal on the HSM (or SoftHSM) token, then the server as the openbao user.
set -eu
umask 077
[ -e /openbao/file/seal-pkcs11 ] || { echo "openbao: this store was not made for an HSM (see prepare.sh)" >&2; exit 1; }
if [ -f /hsm/hsm.env ]; then tr -d '\r' < /hsm/hsm.env > /tmp/hsm.env; set -a; . /tmp/hsm.env; set +a; fi

# Text inside an HCL string.
quoted() { printf %s "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

CFG=/tmp/openbao.hcl
rm -f "$CFG" # a restart finds the last one, owned by openbao, which even root may not overwrite in /tmp
tr -d '\r' < /openbao/config/openbao.hcl | sed '/^seal "static" {/,/^}/d' > "$CFG"
cat >> "$CFG" <<CONF
plugin_directory = "/openbao/plugins"
plugin "kms" "pkcs11" {
  command   = "openbao-plugin-kms-pkcs11"
  sha256sum = "$(sha256sum /openbao/plugins/openbao-plugin-kms-pkcs11 | cut -d' ' -f1)"
}
seal "pkcs11" {
  lib         = "$(quoted "$HSM_LIB")"
  token_label = "$(quoted "$HSM_TOKEN_LABEL")"
  pin         = "$(quoted "$(cat /hsm-keys/pin)")"
  key_label   = "$(quoted "$HSM_KEY_LABEL")"
  mechanism   = "$(quoted "$HSM_MECHANISM")"
}
CONF

chown openbao:openbao "$CFG"
chown -R openbao:openbao /openbao/file
exec setpriv --reuid=openbao --regid=openbao --clear-groups bao server -config="$CFG"
