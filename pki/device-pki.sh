#!/bin/sh
# Issues RUDRM device certificates against the PQ intermediate CA that
# make-pki.sh built, from the ML-DSA-65 public key the device made itself
# (rudrm-agent enroll): the private key never leaves the machine. The server
# holds no CA key: an admin runs this, then enrols the certificate with
# POST /api/admin/devices. See docs/user-management.md.
#
#   docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
#     alpine/openssl:latest /pki/device-pki.sh issue pc-042.example.com out/pc-042.spki.der
#
# or, from PowerShell: .\pki\device-pki.ps1 issue pc-042.example.com out\pc-042.spki.der
#
#   issue <name> <mldsa-spki.der> [--days N]   certificate (CN=<name>) in
#                            out/pq/devices/<name>.crt. The key file is the DER
#                            SubjectPublicKeyInfo, inside this folder.
#
# POSIX /bin/sh (busybox ash in the container).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out"
CNF="$HERE/openssl-ca.cnf"
INT="$OUT/pq/intermediate"
DEVICES="$OUT/pq/devices"

die() { echo "device-pki: $*" >&2; exit 1; }

[ -f "$INT/intermediate.key" ] || die "no PQ intermediate CA in $INT - run make-pki.sh first"

# openssl-ca.cnf reads these for every command.
export CA_DIR="$INT" CA_KEY="$INT/intermediate.key" CA_CERT="$INT/intermediate.crt" DEFAULT_MD="sha384"

cmd="${1:-}"
case "$cmd" in
  issue)
    name="${2:-}"; spki="${3:-}"
    [ -n "$name" ] && [ -n "$spki" ] || die "usage: issue <name> <mldsa-spki.der> [--days N]"
    # The name becomes the certificate's CN and a file name.
    printf '%s' "$name" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || die "'$name' is not a device name this PKI accepts"
    shift 3
    days=825
    while [ $# -gt 0 ]; do
      case "$1" in
        --days) days="${2:-}"; shift 2 ;;
        *) die "unknown option $1" ;;
      esac
    done
    case "$days" in ''|*[!0-9]*) die "--days needs a number" ;; esac
    [ "$days" -ge 1 ] && [ "$days" -le 825 ] || die "--days must be 1 to 825"
    case "$spki" in /*) ;; *) spki="$HERE/$spki" ;; esac
    [ -f "$spki" ] || die "no such public key file: $spki"
    openssl pkey -pubin -inform DER -in "$spki" -noout -text_pub 2>/dev/null | grep -q 'ML-DSA-65' \
      || die "$spki is not a DER ML-DSA-65 public key"
    mkdir -p "$DEVICES"
    crt="$DEVICES/$name.crt"
    openssl x509 -new -force_pubkey "$spki" -keyform DER -subj "/O=RUDRM Test/CN=$name" \
      -CA "$CA_CERT" -CAkey "$CA_KEY" -CAserial "$INT/serial" -days "$days" \
      -extfile "$CNF" -extensions device_cert -out "$crt"
    echo "issued $name"
    echo "  serial       $(openssl x509 -in "$crt" -noout -serial | cut -d= -f2)"
    echo "  expires      $(openssl x509 -in "$crt" -noout -enddate | cut -d= -f2)"
    echo "  certificate  pki/out/pq/devices/$name.crt   (enrol it: POST /api/admin/devices)"
    ;;

  *)
    sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
    [ -z "$cmd" ] || exit 1
    ;;
esac
