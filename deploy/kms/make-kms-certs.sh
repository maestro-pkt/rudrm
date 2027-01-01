#!/bin/sh
# One-shot jobs for the key-backend compose profiles `kms` and `openbao` (alpine/openssl). Two
# modes:
#
#   tls      (services kms-certs, openbao-certs) TLS identities for the link between the RUDRM
#            server and the key server: $SERVER_NAME.crt (server, DNS:$SERVER_NAME; default kms)
#            and rudrm-server.crt (client, CN=rudrm-server; the key server's user or cert role),
#            from a CA made for this link alone. The CA's key never leaves this container and is
#            destroyed, so nothing else can ever be signed for the link: no certificate of the
#            RUDRM PKI is accepted by a key server. Written to /kms-certs.
#   license  (services kms-license-cert, openbao-license-cert) the certificate for the
#            license-signing key the key server generated; its init job exported the public key
#            to /kms-state, as SPKI DER in hex (Eviden KMS) or raw ML-DSA-87 in base64
#            (OpenBao). Issued by the dev PQ intermediate with the profile make-pki.sh uses for
#            license-signing.crt.
#
# Certificates are reissued only when missing or expiring within 30 days; in tls mode both, with
# a new CA, and the key server and the app must then be restarted (deploy/renew-certs.sh does it).
# The license certificate is also reissued when it no longer chains to the PQ CA or match the key.
#
# Environment: SERVER_NAME (tls mode, server identity name; default kms), SIGNER_LABEL (license
# mode, CN suffix; default KMS). License mode reads the dev PQ intermediate under /pki and the
# public key the init job left in /kms-state. MODE is the only argument.
#
# Exit codes: 0 issued, or nothing to do; 2 unknown mode; anything else: a step failed.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
# ${1:?text}: the first argument, or stop with that text.
MODE=${1:?tls or license}
# New files are readable by their owner only, until a chmod below opens the ones others need.
umask 077

# Whether a certificate can be kept (2592000 seconds are 30 days).
# Called by: both modes below.
# Arguments: $1 the certificate file, $2 the file with the CA certificates.
# Returns: 0 if it can be kept.
good() { # cert ca-bundle: present, 30+ days left, chains to the current CA
  [ -f "$1" ] && openssl x509 -in "$1" -noout -checkend 2592000 >/dev/null \
    && openssl verify -CAfile "$2" "$1" >/dev/null 2>&1
}

if [ "$MODE" = tls ]; then
  OUT=/kms-certs
  NAME=${SERVER_NAME:-kms}
  CA_CN="RUDRM key link CA ($NAME)"
  # One certificate, ours: an earlier release left the classical PKI's bundle here.
  if [ -f "$OUT/ca-bundle.pem" ] && [ "$(grep -c 'BEGIN CERTIFICATE' "$OUT/ca-bundle.pem")" = 1 ] \
     && openssl x509 -in "$OUT/ca-bundle.pem" -noout -subject -nameopt RFC2253 | grep -qF "CN=$CA_CN" \
     && good "$OUT/$NAME.crt" "$OUT/ca-bundle.pem" && good "$OUT/rudrm-server.crt" "$OUT/ca-bundle.pem"; then
    echo "kms-certs: still good"; exit 0
  fi
  # Work in a temporary folder. The trap deletes it, CA key included, however the script ends.
  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"' EXIT
  # Makes a private key: an elliptic-curve key (P-256), rewritten in the PKCS #8 format, unencrypted.
  # Called by: the next line, and issue().
  # Arguments: $1 the file to write.
  newkey() { openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out "$1"; }
  newkey "$WORK/ca.key"
  # The CA certificate, signed with its own key (-x509). `critical` extensions must be understood by
  # whoever checks the certificate; pathlen:0 allows no further CAs below this one.
  openssl req -x509 -new -key "$WORK/ca.key" -subj "/CN=$CA_CN" -days 91 -sha384 -out "$WORK/ca.crt" \
    -addext 'basicConstraints = critical, CA:TRUE, pathlen:0' -addext 'keyUsage = critical, keyCertSign'
  # Issues one certificate from that CA: key, signing request (CSR), then the certificate.
  # Called by: the two calls below.
  # Arguments: $1 the file name without extension, $2 the subject, $3 its extensions (OpenSSL syntax).
  # Outputs: $1.key and $1.crt in $WORK.
  issue() { # name subject ext
    newkey "$WORK/$1.key"
    openssl req -new -key "$WORK/$1.key" -subj "$2" -out "$WORK/$1.csr"
    printf '%s\nsubjectKeyIdentifier = hash\nauthorityKeyIdentifier = keyid\n' "$3" > "$WORK/$1.ext"
    openssl x509 -req -in "$WORK/$1.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" \
      -set_serial "0x$(openssl rand -hex 16)" -days 90 -sha384 -extfile "$WORK/$1.ext" -out "$WORK/$1.crt"
  }
  # Extensions both share: not a CA, and the key only signs. clientAuth and serverAuth then say which
  # end of the connection the certificate is for.
  BASE="basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature"
  issue "$NAME" "/CN=$NAME" "$BASE
extendedKeyUsage = serverAuth
subjectAltName = DNS:$NAME"
  issue rudrm-server "/CN=rudrm-server" "$BASE
extendedKeyUsage = clientAuth"
  # Both are signed: from here on nobody can issue another certificate for this link.
  rm "$WORK/ca.key"
  # Keys are 644 because the KMS image and the Node server don't run as root in every setup;
  # the directory is mounted only into the key server, its init job and nuxt-mtls.
  for f in "$NAME.key" "$NAME.crt" rudrm-server.key rudrm-server.crt; do
    cp "$WORK/$f" "$OUT/$f"; chmod 644 "$OUT/$f"
  done
  cp "$WORK/ca.crt" "$OUT/ca-bundle.pem"; chmod 644 "$OUT/ca-bundle.pem"
  echo "kms-certs: issued $NAME and rudrm-server ($(openssl x509 -in "$OUT/$NAME.crt" -noout -enddate))"
  exit 0
fi

if [ "$MODE" = license ]; then
  CA=/pki/pq/intermediate
  ST=/kms-state
  # The public key, as the KMS (hex) or OpenBao (base64) exported it, into the DER format openssl reads.
  if [ -s "$ST/license-signing.pub.hex" ]; then
    tr -d '\n\r ' < "$ST/license-signing.pub.hex" | xxd -r -p > /tmp/pub.der
  elif [ -s "$ST/license-signing.pub.b64" ]; then
    # Raw 2592-byte ML-DSA-87 public key: prepend the fixed SPKI DER header for id-ml-dsa-87 (2.16.840.1.101.3.4.3.19).
    printf '30820A32300B060960864801650304031303820A2100' | xxd -r -p > /tmp/pub.der
    base64 -d < "$ST/license-signing.pub.b64" >> /tmp/pub.der
  else
    echo "license-cert: no exported public key; did the init job run?"; exit 1
  fi
  openssl pkey -pubin -inform DER -in /tmp/pub.der -out /tmp/pub.pem
  if good "$ST/license-signing.crt" /pki/pq/ca-bundle.pem \
     && [ "$(openssl x509 -in "$ST/license-signing.crt" -noout -pubkey)" = "$(cat /tmp/pub.pem)" ]; then
    echo "kms-license-cert: existing certificate still good"; exit 0
  fi
  cat > /tmp/lic.ext <<EXT
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
EXT
  # No CSR: the private key can't leave the KMS to sign one, so the CA certifies the exported
  # public key directly (-force_pubkey). The KMS proves possession when the server's first
  # signature verifies against this certificate (utils/license-signer.ts checks every one).
  openssl x509 -new -force_pubkey /tmp/pub.pem -subj "/O=RUDRM Test/CN=RUDRM License Signer (${SIGNER_LABEL:-KMS})" \
    -CA "$CA/intermediate.crt" -CAkey "$CA/intermediate.key" -set_serial "0x$(openssl rand -hex 16)" \
    -days 365 -extfile /tmp/lic.ext -out /tmp/lic.crt
  # The certificate and the one that signed it, so that a client trusting only the root can check it.
  cat /tmp/lic.crt "$CA/intermediate.crt" > "$ST/license-signing.crt"
  chmod 644 "$ST/license-signing.crt"
  echo "kms-license-cert: issued ($(openssl x509 -in "$ST/license-signing.crt" -noout -enddate))"
  exit 0
fi
echo "unknown mode $MODE"; exit 2
