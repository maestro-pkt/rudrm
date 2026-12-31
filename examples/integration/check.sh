#!/bin/sh
# Ask whether people can be sent content:  ./check.sh bob@example.com [more...]
#
# Settings: RUDRM_URL, RUDRM_P12, RUDRM_P12_PASSWORD and, for a server whose certificate your
# computer doesn't already trust, RUDRM_CA. Needs curl built with OpenSSL 3.5 or later.
# The addresses must not contain quotes.
set -eu
[ $# -gt 0 ] || { echo "usage: $0 email..." >&2; exit 2; }
emails=$(printf '"%s",' "$@")
# The password goes in on standard input, so it isn't in the process list.
printf 'cert = "%s:%s"\n' "$RUDRM_P12" "$RUDRM_P12_PASSWORD" |
  curl --config - --cert-type P12 ${RUDRM_CA:+--cacert "$RUDRM_CA"} --fail-with-body --silent --show-error \
    --header 'Content-Type: application/json' --data "{\"emails\":[${emails%,}]}" \
    "$RUDRM_URL/api/recipients/check"
echo
