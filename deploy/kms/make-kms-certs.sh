#!/bin/sh
# One-shot jobs for the key-backend compose profiles `kms` and `openbao` (alpine/openssl), dev
# only. Two modes:
#
#   tls      (services kms-certs, openbao-certs) TLS identities for the link between the RUDRM
#            server and the key server, from the dev classical intermediate: $SERVER_NAME.crt
#            (server, DNS:$SERVER_NAME; default kms) and rudrm-server.crt (client,
#            CN=rudrm-server; the key server's user or cert role). Written to /kms-certs.
#   license  (services kms-license-cert, openbao-license-cert) the certificate for the
#            license-signing key the key server generated; its init job exported the public key
#            to /kms-state, as SPKI DER in hex (Eviden KMS) or raw ML-DSA-65 in base64
#            (OpenBao). Issued by the dev PQ intermediate with the profile make-pki.sh uses for
#            license-signing.crt.
#
# Each certificate is reissued only when missing, expiring within 30 days, no longer chaining
# to the current CA (make-pki.sh rebuilds it), or (license) not matching the KMS key. None is
# recorded in the CA's index, so none can be revoked through the CRL: production issues them
# through the real CA (deploy/README.md "Key backends").
#
# Environment: SERVER_NAME (tls mode, server identity name; default kms),
# SIGNER_LABEL (license mode, CN suffix; default KMS). Inputs are the dev
# PKI under /pki plus, in license mode, the public key the init job left in
# /kms-state; MODE is the only argument (${1:?...} dies on anything else).
set -eu
MODE=${1:?tls or license}
umask 077

good() { # cert ca-bundle: present, 30+ days left, chains to the current CA
  [ -f "$1" ] && openssl x509 -in "$1" -noout -checkend 2592000 >/dev/null \
    && openssl verify -CAfile "$2" "$1" >/dev/null 2>&1
}

if [ "$MODE" = tls ]; then
  CA=/pki/classical/intermediate
  OUT=/kms-certs
  NAME=${SERVER_NAME:-kms}
  issue() { # name subject ext
    openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out "/tmp/$1.key"
    openssl req -new -key "/tmp/$1.key" -subj "$2" -out "/tmp/$1.csr"
    printf '%s\n' "$3" > "/tmp/$1.ext"
    # Plain x509 -req, not openssl ca: these certs deliberately never enter
    # the CA index (see header), and a random serial avoids index state.
    openssl x509 -req -in "/tmp/$1.csr" -CA "$CA/intermediate.crt" -CAkey "$CA/intermediate.key" \
      -set_serial "0x$(openssl rand -hex 16)" -days 90 -sha384 -extfile "/tmp/$1.ext" -out "/tmp/$1.crt"
    cat "/tmp/$1.crt" "$CA/intermediate.crt" > "$OUT/$1.crt"
    mv "/tmp/$1.key" "$OUT/$1.key"
    chmod 644 "$OUT/$1.crt"; chmod 644 "$OUT/$1.key"
    echo "kms-certs: issued $1 ($(openssl x509 -in "$OUT/$1.crt" -noout -enddate))"
  }
  BASE="basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature"
  if good "$OUT/$NAME.crt" /pki/classical/ca-bundle.pem; then echo "kms-certs: $NAME still good"; else
    issue "$NAME" "/CN=$NAME" "$BASE
extendedKeyUsage = serverAuth
subjectAltName = DNS:$NAME"
  fi
  if good "$OUT/rudrm-server.crt" /pki/classical/ca-bundle.pem; then echo "kms-certs: rudrm-server still good"; else
    issue rudrm-server "/CN=rudrm-server" "$BASE
extendedKeyUsage = clientAuth"
  fi
  cp /pki/classical/ca-bundle.pem "$OUT/ca-bundle.pem"; chmod 644 "$OUT/ca-bundle.pem"
  # Keys are 644 because the KMS image and the Node server don't run as root in every setup;
  # the volume is mounted only into the key server, its init job and nuxt-mtls.
  exit 0
fi

if [ "$MODE" = license ]; then
  CA=/pki/pq/intermediate
  ST=/kms-state
  if [ -s "$ST/license-signing.pub.hex" ]; then
    tr -d '\n\r ' < "$ST/license-signing.pub.hex" | xxd -r -p > /tmp/pub.der
  elif [ -s "$ST/license-signing.pub.b64" ]; then
    # Raw 1952-byte ML-DSA-65 public key: prepend the fixed SPKI DER header for id-ml-dsa-65 (2.16.840.1.101.3.4.3.18).
    printf '308207B2300B0609608648016503040312038207A100' | xxd -r -p > /tmp/pub.der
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
  cat /tmp/lic.crt "$CA/intermediate.crt" > "$ST/license-signing.crt"
  chmod 644 "$ST/license-signing.crt"
  echo "kms-license-cert: issued ($(openssl x509 -in "$ST/license-signing.crt" -noout -enddate))"
  exit 0
fi
echo "unknown mode $MODE"; exit 2
