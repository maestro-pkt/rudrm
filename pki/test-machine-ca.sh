#!/bin/sh
# A throwaway "company CA" for testing machine-certificate enrollment
# (site/history/fleet-enrollment-design.md): a PC that has a certificate from its company's
# CA may enroll without an administrator's approval. Real deployments use
# their own CA (Intune, AD CS); the server is only told which CA certificates
# and CRLs to trust, in DEVICE_ENROLL_CA_DIR.
#
# Run by: machinePki() in tests/api/util.ts, or by hand. Exits 0 when done, 1 with a message for a
# wrong call, and with openssl's code when openssl fails (its own messages are hidden).
#
# A CRL is a CA's signed list of revoked certificates. serverAuth and clientAuth say whether a
# certificate is for a server or for a client signing in.
#
#   docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
#     alpine/openssl:latest /pki/test-machine-ca.sh init
#
#   init                       the CA (and a second, unrelated one) and an empty CRL
#   issue <name> [flags]       key + certificate for DNS name <name>, in out/enroll-test/
#       --no-san               no DNS name
#       --server-auth          serverAuth only (not clientAuth)
#       --expired              validity ended in 2020
#       --other-ca             signed by the unrelated CA
#       --rsa                  RSA-2048 instead of ECDSA P-256
#   revoke <name>              revoke it and reissue the CRL
#   crl [--expired]            reissue the CRL (--expired: it ran out in 2020)
#
# out/enroll-ca/ holds only what the server reads (the CA certificate and CRL).
# The CA keys stay in out/enroll-test/, which is never mounted into the server.
# Side effects/failure: init wipes enroll-ca/ and enroll-test/ under
# PKI_OUT_DIR (the CA keys live only in enroll-test/, never mounted into the
# server - the server gets just the certificate and CRL in enroll-ca/).
# issue/revoke die until init has run; unknown flags are refused rather than
# silently ignored, so a typo'd test case cannot pass with the wrong cert.
# Stop at the first command that fails (-e) and at any variable without a value (-u).
set -eu
# The config below reads MACHINE_NAME for every command, so it must always have a value.
export MACHINE_NAME="${MACHINE_NAME:-unused}"

HERE="$(cd "$(dirname "$0")" && pwd)"
# PKI_OUT_DIR (default out) lets the test suite point this at its own PKI (pki/out-test),
# matching make-pki.sh; tests/api/util.ts machinePki() passes it through.
OUT="$HERE/${PKI_OUT_DIR:-out}"
CA_PUBLIC="$OUT/enroll-ca"
WORK="$OUT/enroll-test"

# Prints a message on stderr and ends the script with code 1.
# Called by: the commands below.
die() { echo "test-machine-ca: $*" >&2; exit 1; }

# write_cnf: writes one CA's openssl config. $1 = directory holding its key, index and serial.
# Called by: make_ca().
#
# unique_subject = no (not in the config template) lets the same name be
# issued twice - the enrollment tests reissue one machine name on purpose.
# copy_extensions = none means extensions come only from these sections,
# never copied from the CSR: a requester cannot smuggle in its own SAN/EKU.
# ${ENV::MACHINE_NAME} is expanded when openssl loads the config, hence the
# placeholder export at the top and the real one before each issue below.
write_cnf() {
  cat > "$1/ca.cnf" <<EOF
[ ca ]
default_ca = CA_default
[ CA_default ]
dir = $1
database = \$dir/index.txt
new_certs_dir = \$dir/certs
serial = \$dir/serial
crlnumber = \$dir/crlnumber
private_key = \$dir/ca.key
certificate = \$dir/ca.crt
default_md = sha256
default_days = 365
default_crl_days = 30
policy = policy_any
unique_subject = no
copy_extensions = none
[ policy_any ]
commonName = supplied
[ v3_ca ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[ v3_client_san ]
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = clientAuth
subjectAltName = DNS:\${ENV::MACHINE_NAME}
[ v3_client_nosan ]
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = clientAuth
[ v3_server_san ]
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:\${ENV::MACHINE_NAME}
EOF
}

# Makes one CA: its records, its config, a P-256 key and a certificate signed by itself.
# Called by: the init command, for the company's CA and for an unrelated one.
make_ca() { # <dir> <common name>
  mkdir -p "$1/certs"
  : > "$1/index.txt"; echo "unique_subject = no" > "$1/index.txt.attr"
  echo 1000 > "$1/serial"; echo 01 > "$1/crlnumber"
  write_cnf "$1"
  openssl ecparam -name prime256v1 -genkey -noout -out "$1/ca.key"
  openssl req -new -x509 -key "$1/ca.key" -days 3650 -subj "/CN=$2" -config "$1/ca.cnf" \
    -extensions v3_ca -out "$1/ca.crt"
}

# gencrl: writes the company CA's CRL to enroll-ca/, where the server reads it.
# Called by: the init, revoke and crl commands.
# --expired backdates both CRL timestamps to 2020: staleness is a property
# of the CRL itself, so tests can prove the server refuses it immediately,
# without waiting for a real CRL to lapse.
gencrl() { # [--expired]
  if [ "${1:-}" = "--expired" ]; then
    openssl ca -config "$WORK/company/ca.cnf" -gencrl -crl_lastupdate 20200101000000Z \
      -crl_nextupdate 20200102000000Z -out "$CA_PUBLIC/company-ca.crl" 2>/dev/null
  else
    openssl ca -config "$WORK/company/ca.cnf" -gencrl -out "$CA_PUBLIC/company-ca.crl" 2>/dev/null
  fi
}

# The first argument is the command; each branch below handles one.
cmd="${1:-}"
case "$cmd" in
  init)
    rm -rf "$CA_PUBLIC" "$WORK"
    mkdir -p "$CA_PUBLIC" "$WORK"
    make_ca "$WORK/company" "Test Company Machine CA"
    make_ca "$WORK/other" "Unrelated CA"
    cp "$WORK/company/ca.crt" "$CA_PUBLIC/company-ca.crt"
    gencrl
    ;;
  issue)
    name="${2:-}"; [ -n "$name" ] || die "usage: issue <name> [flags]"; shift 2
    # What to issue unless a flag says otherwise: a normal client certificate from the company CA.
    ext=v3_client_san; ca=company; key=ec; dates=""
    for f in "$@"; do
      case "$f" in
        --no-san) ext=v3_client_nosan ;;
        --server-auth) ext=v3_server_san ;;
        --expired) dates="-startdate 20200101000000Z -enddate 20200102000000Z" ;;
        --other-ca) ca=other ;;
        --rsa) key=rsa ;;
        *) die "unknown flag $f" ;;
      esac
    done
    [ -f "$WORK/$ca/ca.key" ] || die "run init first"
    if [ "$key" = rsa ]; then openssl genrsa -out "$WORK/$name.key" 2048 2>/dev/null
    else openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/$name.key"; fi
    openssl req -new -key "$WORK/$name.key" -subj "/CN=$name" -out "$WORK/$name.csr"
    # The ca command below loads ca.cnf now, and its ${ENV::MACHINE_NAME}
    # expands at load time - so this export must precede it (the CSR above
    # does not read the config and carries only the CN).
    export MACHINE_NAME="$name"
    # $dates stays without quotes on purpose: it is several arguments, or none.
    # shellcheck disable=SC2086
    openssl ca -config "$WORK/$ca/ca.cnf" -batch -notext -extensions "$ext" $dates \
      -in "$WORK/$name.csr" -out "$WORK/$name.crt" 2>/dev/null
    ;;
  revoke)
    name="${2:-}"; [ -f "$WORK/$name.crt" ] || die "no certificate for $name"
    openssl ca -config "$WORK/company/ca.cnf" -revoke "$WORK/$name.crt" 2>/dev/null
    gencrl
    ;;
  crl) gencrl "${2:-}" ;;
  *) die "usage: init | issue <name> [flags] | revoke <name> | crl [--expired]" ;;
esac
