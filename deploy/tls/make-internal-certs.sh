#!/bin/sh
# Certificates for the links between RUDRM's own containers (threat model T-37): to Postgres, to the
# object store, to Vector's audit input and to the server's metrics port.
#
# Run by: the internal-certs service in deploy/docker-compose.yml (alpine/openssl), at every `up`,
# and by deploy/renew-certs.sh.
#
# Each link has its own CA, so a certificate for one link opens no other. A CA's private key is
# deleted as soon as the link's certificates are issued. A link is reissued, with a new CA, only when
# a certificate is missing, has less than 30 days left or doesn't chain to the CA beside it.
#
# Each service gets its own folder under /certs, mounted only into that service: its certificate
# (tls.crt, tls.key) and the CA of the link it uses (ca.crt).
#
# Exit codes: 0 done, anything else failed.
set -eu # -e: stop at the first command that fails. -u: stop on an unset variable.

OUT=/certs
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Makes a private key: ECDSA P-256. Arguments: $1 the file.
key() { openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2>/dev/null; }

# Whether a folder's certificate can be kept. Arguments: $1 folder, $2 the folder with the link's CA.
good() {
  [ -f "$1/tls.crt" ] && [ -f "$1/tls.key" ] && [ -f "$2/ca.crt" ] \
    && openssl x509 -in "$1/tls.crt" -noout -checkend 2592000 >/dev/null \
    && openssl verify -CAfile "$2/ca.crt" "$1/tls.crt" >/dev/null 2>&1
}

# Issues one certificate from the link's CA in $WORK. Arguments: $1 folder name, $2 common name,
# $3 serverAuth or clientAuth. A server's certificate names the host it is reached by ($2).
issue() {
  mkdir -p "$OUT/$1"
  key "$OUT/$1/tls.key"
  openssl req -new -key "$OUT/$1/tls.key" -subj "/CN=$2" -out "$WORK/req.csr"
  {
    echo "basicConstraints = critical, CA:FALSE"
    echo "keyUsage = critical, digitalSignature"
    echo "extendedKeyUsage = $3"
    echo "authorityKeyIdentifier = keyid"
    [ "$3" != serverAuth ] || echo "subjectAltName = DNS:$2"
  } > "$WORK/ext"
  openssl x509 -req -in "$WORK/req.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" \
    -set_serial "0x$(openssl rand -hex 16)" -days 825 -extfile "$WORK/ext" -out "$OUT/$1/tls.crt" 2>/dev/null
  # Readable by any user: several of the images don't run as root, and only that service sees the folder.
  chmod 644 "$OUT/$1/tls.key" "$OUT/$1/tls.crt"
}

# One link: a server and its clients.
# Arguments: $1 link name, $2 server folder, $3 server host name, then client folder names. A client
# that shows no certificate (it signs in with a password) is written as name:ca and gets only the CA.
link() {
  link=$1 server=$2 host=$3
  shift 3
  stale=
  good "$OUT/$server" "$OUT/$server" || stale=1
  for c in "$@"; do
    case $c in
      *:ca) cmp -s "$OUT/$server/ca.crt" "$OUT/${c%:ca}/ca.crt" || stale=1 ;;
      *) good "$OUT/$c" "$OUT/$server" || stale=1 ;;
    esac
  done
  if [ -z "$stale" ]; then echo "internal-certs: $link link still good"; return; fi

  key "$WORK/ca.key"
  openssl req -x509 -new -key "$WORK/ca.key" -subj "/CN=RUDRM internal CA ($link)" -days 830 \
    -addext "basicConstraints = critical, CA:TRUE, pathlen:0" -addext "keyUsage = critical, keyCertSign" \
    -out "$WORK/ca.crt"
  issue "$server" "$host" serverAuth
  cp "$WORK/ca.crt" "$OUT/$server/ca.crt"
  for c in "$@"; do
    case $c in
      *:ca) mkdir -p "$OUT/${c%:ca}" ;;
      *) issue "$c" "$c" clientAuth ;;
    esac
    cp "$WORK/ca.crt" "$OUT/${c%:ca}/ca.crt"
  done
  chmod 644 "$OUT"/*/ca.crt
  rm -f "$WORK/ca.key"
  echo "internal-certs: issued the $link link"
}

# The database and the object store: clients sign in with a password or key, so they need only the CA.
link database postgres postgres db-client:ca
link store rustfs rustfs store-client:ca
# RustFS reads only these two names from RUSTFS_TLS_PATH. Copied at every run, so a kept link has them too.
cp "$OUT/rustfs/tls.crt" "$OUT/rustfs/rustfs_cert.pem"
cp "$OUT/rustfs/tls.key" "$OUT/rustfs/rustfs_key.pem"
# The audit input is TLS and the shipper signs in with a password, so it needs only the CA. The
# metrics port is mutual TLS: it takes only its two scrapers.
link audit vector vector audit-shipper:ca
link metrics metrics nuxt-mtls scrape-vector scrape-prometheus
