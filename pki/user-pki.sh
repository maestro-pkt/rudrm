#!/bin/sh
# Issues and revokes RUDRM user certificates against the classical
# intermediate CA that make-pki.sh built. The server never holds a CA key:
# an admin runs this, then enrolls the certificate in the console
# (Admin > People > Enroll certificate). See site/configure/people.md.
#
#   docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
#     alpine/openssl:latest /pki/user-pki.sh add dave@rudrm.test
#
# or, from PowerShell: .\pki\user-pki.ps1 add dave@rudrm.test
#
#   add <email> [--days N]   new P-384 key + certificate (CN=<email>), and a
#                            .p12 bundle for the person, in out/classical/users/
#                            The .p12 password is printed once (or set
#                            P12_PASSWORD to choose it).
#   remove <email>           revoke every valid certificate issued for <email>,
#                            reissue the CRL, delete the key, .csr and .p12
#   list                     every user certificate the CA has issued
#
# POSIX /bin/sh (busybox ash in the container). make-pki.sh wipes out/, which
# also destroys every certificate issued here.
# Failure modes: dies without the classical intermediate (run make-pki.sh
# first), on a malformed email or --days outside 1..825, and if the person
# already holds a valid certificate (remove first, so a replacement is an
# explicit revocation, never a silent duplicate).
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/${PKI_OUT_DIR:-out}"
CNF="$HERE/openssl-ca.cnf"
INT="$OUT/classical/intermediate"
USERS="$OUT/classical/users"

die() { echo "user-pki: $*" >&2; exit 1; }

[ -f "$INT/intermediate.key" ] || die "no classical intermediate CA in $INT - run make-pki.sh first"

# openssl-ca.cnf reads these for every command, req included.
export CA_DIR="$INT" CA_KEY="$INT/intermediate.key" CA_CERT="$INT/intermediate.crt" DEFAULT_MD="sha384"

# The email becomes the certificate's CN and a file name, so allow only
# characters that are safe in both (the server checks the same shape).
valid_email() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$'
}

# Serials of the certificates still valid (V) in the CA database for CN=<email>.
valid_serials() {
  awk -F '\t' -v cn="$1" '$1 == "V" { n = split($6, p, "/CN="); if (p[n] == cn) print $4 }' "$INT/index.txt"
}

gencrl() {
  openssl ca -config "$CNF" -gencrl -out "$INT/intermediate.crl" 2>/dev/null
  # make-pki.sh's OCSP responders and the server read this file; the server
  # rereads it when it changes (checked at most every 2 s), so a revoked cert
  # is refused at the TLS layer within seconds, no restart needed - and the
  # console's Remove already refuses it in the database at once.
}

cmd="${1:-}"
case "$cmd" in
  add)
    email="${2:-}"; shift 2 2>/dev/null || die "usage: add <email> [--days N]"
    valid_email "$email" || die "'$email' is not an email address this PKI accepts"
    days=825
    while [ $# -gt 0 ]; do
      case "$1" in
        --days) days="${2:-}"; shift 2 ;;
        *) die "unknown option $1" ;;
      esac
    done
    case "$days" in ''|*[!0-9]*) die "--days needs a number" ;; esac
    [ "$days" -ge 1 ] && [ "$days" -le 825 ] || die "--days must be 1 to 825"
    if [ -n "$(valid_serials "$email")" ]; then
      die "$email already has a valid certificate; run 'remove $email' first to replace it"
    fi
    mkdir -p "$USERS"
    key="$USERS/$email.key"; csr="$USERS/$email.csr"; crt="$USERS/$email.crt"; p12="$USERS/$email.p12"
    # 077 so the new private key is 600 from birth; the .crt is relaxed to
    # 644 below (it is public), the key and .p12 never are here.
    umask 077
    openssl ecparam -name secp384r1 -genkey -noout -out "$key"
    openssl req -new -key "$key" -sha384 -subj "/O=${PKI_ORG:-RUDRM Test}/CN=$email" -out "$csr"
    openssl ca -batch -config "$CNF" -extensions usr_cert -days "$days" -notext -in "$csr" -out "$crt" 2>/dev/null
    # Random password (tr strips /, + and = so it survives being read aloud,
    # pasted into a shell, or typed - no quoting traps). P12_PASSWORD wins.
    pass="${P12_PASSWORD:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)}"
    openssl pkcs12 -export -inkey "$key" -in "$crt" -certfile "$OUT/classical/ca-bundle.pem" \
      -name "$email" -passout "pass:$pass" -out "$p12"
    chmod 644 "$crt"
    serial="$(openssl x509 -in "$crt" -noout -serial | cut -d= -f2)"
    fp="$(openssl x509 -in "$crt" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d :)"
    echo "issued $email"
    echo "  serial       $serial"
    echo "  sha-256      $fp"
    echo "  expires      $(openssl x509 -in "$crt" -noout -enddate | cut -d= -f2)"
    echo "  certificate  pki/${PKI_OUT_DIR:-out}/classical/users/$email.crt   (enroll this in the console)"
    echo "  bundle       pki/${PKI_OUT_DIR:-out}/classical/users/$email.p12   (give this to the person)"
    echo "  password     $pass"
    echo "Send the password separately from the .p12. Nothing has been imported anywhere."
    ;;

  remove)
    email="${2:-}"
    valid_email "$email" || die "usage: remove <email>"
    serials="$(valid_serials "$email")"
    [ -n "$serials" ] || echo "no valid certificate for $email in the CA database"
    for s in $serials; do
      openssl ca -config "$CNF" -revoke "$INT/newcerts/$s.pem" 2>/dev/null
      echo "revoked serial $s"
    done
    gencrl
    echo "CRL reissued: pki/out/classical/intermediate/intermediate.crl"
    # Key/.csr/.p12 go (they must never be reused); the revoked .crt stays
    # as the audit record of what was issued, and index.txt keeps the R row.
    rm -f "$USERS/$email.key" "$USERS/$email.csr" "$USERS/$email.p12"
    echo "deleted the key, request and .p12 for $email (the revoked .crt is kept for the record)"
    echo "Also remove the person in the console if you haven't, and restart the server to load the CRL."
    ;;

  list)
    printf '%-7s %-10s %-24s %s\n' STATE SERIAL EXPIRES SUBJECT
    awk -F '\t' '{
      st = ($1 == "V") ? "valid" : ($1 == "R") ? "revoked" : "expired"
      printf "%-7s %-10s %-24s %s\n", st, $4, $2, $6 }' "$INT/index.txt" | grep "/CN=[^/]*@" || true
    ;;

  *)
    sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
    [ -z "$cmd" ] || exit 1
    ;;
esac
