#!/bin/bash
# One-shot (compose service kms-init, run in the Eviden KMS image for its curl): creates RUDRM's
# two keys in the KMS, as the user rudrm-server (the client certificate's CN), so they belong
# to the same user the RUDRM server authenticates as:
#
#   rudrm-kek       AES-256, Sensitive (never exportable). Wraps every segment DEK.
#   rudrm-license-87   ML-DSA-87 key pair, private half Sensitive. Signs licenses.
#
# Creating an id that already exists is refused by the KMS (Object_Already_Exists) and is fine
# here, so the job is safe to rerun. It then exports the license key's public half (SPKI DER,
# hex) to /kms-state for kms-license-cert to certify. The KMIP JSON is the same the server's
# utils/kmip.ts speaks; see site/install/key-backends.md.
#
# Environment: KMIP_URL (default https://kms:9998), KMIP_KEK_ID and
# KMIP_LICENSE_KEY_ID (defaults rudrm-kek / rudrm-license-87). No arguments.
# Inputs come from the mounted /kms-certs volume (make-kms-certs.sh ran
# first); outputs are the two KMS objects plus the exported public key in
# /kms-state. Failure: waits ~60 s for the KMS /version endpoint, then any
# non-200 (other than Object_Already_Exists) aborts before the export.

# -e: stop at the first command that fails. -u: an unset variable is an error.
# -o pipefail: a pipeline fails if any command in it fails, not only the last.
set -euo pipefail
URL=${KMIP_URL:-https://kms:9998}/kmip/2_1
KEK=${KMIP_KEK_ID:-rudrm-kek}
LIC=${KMIP_LICENSE_KEY_ID:-rudrm-license-87}
# curl's options for every call: check the KMS's certificate, and present ours as the login. A bash
# array, so that "${C[@]}" passes each option as its own word.
C=(--silent --show-error --cacert /kms-certs/ca-bundle.pem --cert /kms-certs/rudrm-server.crt --key /kms-certs/rudrm-server.key)

# Sends one KMIP request (KMIP is the standard protocol for key servers) to the KMS.
# Called by: the key creation and the export below.
# Arguments: $1 the JSON request.
# Outputs: the response, then the HTTP status alone on a last line (curl's -w adds it).
post() { curl "${C[@]}" -w '\n%{http_code}' -X POST -H 'Content-Type: application/json' --data "$1" "$URL"; }

# Wait until the KMS answers. ${URL%/kmip/2_1} is URL without that ending.
for i in $(seq 1 30); do
  if curl "${C[@]}" -o /dev/null "${URL%/kmip/2_1}/version"; then break; fi
  [ "$i" = 30 ] && { echo "kms-init: KMS not reachable at $URL"; exit 1; }
  sleep 2
done

# Usage mask 12 = WrapKey|UnwrapKey only (no encrypt/decrypt with the KEK
# itself); the license key pair splits mask 1 (Sign, private) / 2 (Verify,
# public) the same way. Sensitive on the private halves blocks export.
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# Pieces of the requests below. A key can be used from its ActivationDate, so that is now.
AD='{"tag":"ActivationDate","type":"DateTime","value":"'"$NOW"'"}'
SENS='{"tag":"Sensitive","type":"Boolean","value":true}'

# Reports whether a key was created or was there already, and ends the script for anything else.
# Called by: the two creations below.
# Arguments: $1 the key's name, $2 what post() printed.
created_or_exists() { # name response
  # ${2##*newline} is what follows the last newline (the status); ${2%newline*} all before it.
  local code=${2##*$'\n'} body=${2%$'\n'*}
  if [ "$code" = 200 ]; then echo "kms-init: created $1"
  elif [[ "$body" == *Object_Already_Exists* ]]; then echo "kms-init: $1 already exists"
  else echo "kms-init: creating $1 failed ($code): ${body:0:300}"; exit 1; fi
}

# The KEK (key-encryption key): it encrypts the keys that encrypt the content.
created_or_exists "$KEK" "$(post '{"tag":"Create","value":[{"tag":"ObjectType","type":"Enumeration","value":"SymmetricKey"},{"tag":"Attributes","value":['"$AD"',{"tag":"CryptographicAlgorithm","type":"Enumeration","value":"AES"},{"tag":"CryptographicLength","type":"Integer","value":256},{"tag":"CryptographicUsageMask","type":"Integer","value":12},{"tag":"KeyFormatType","type":"Enumeration","value":"TransparentSymmetricKey"},{"tag":"ObjectType","type":"Enumeration","value":"SymmetricKey"},'"$SENS"',{"tag":"UniqueIdentifier","type":"TextString","value":"'"$KEK"'"}]}]}')"

# The license-signing key pair. ML-DSA-87 is a post-quantum signature algorithm.
created_or_exists "$LIC" "$(post '{"tag":"CreateKeyPair","value":[{"tag":"CommonAttributes","value":['"$AD"',{"tag":"CryptographicAlgorithm","type":"Enumeration","value":"MLDSA_87"},{"tag":"KeyFormatType","type":"Enumeration","value":"PKCS8"}]},{"tag":"PrivateKeyAttributes","value":['"$AD"',{"tag":"CryptographicAlgorithm","type":"Enumeration","value":"MLDSA_65"},{"tag":"CryptographicUsageMask","type":"Integer","value":1},{"tag":"KeyFormatType","type":"Enumeration","value":"PKCS8"},{"tag":"ObjectType","type":"Enumeration","value":"PrivateKey"},'"$SENS"',{"tag":"UniqueIdentifier","type":"TextString","value":"'"$LIC"'"}]},{"tag":"PublicKeyAttributes","value":['"$AD"',{"tag":"CryptographicAlgorithm","type":"Enumeration","value":"MLDSA_65"},{"tag":"CryptographicUsageMask","type":"Integer","value":2},{"tag":"KeyFormatType","type":"Enumeration","value":"PKCS8"},{"tag":"ObjectType","type":"Enumeration","value":"PublicKey"}]}]}')"

# Fetch the public half by its derived id (<lic>_pk the KMS assigned) and
# keep only the hex KeyMaterial: kms-license-cert turns it back into DER.
R=$(post '{"tag":"Get","value":[{"tag":"UniqueIdentifier","type":"TextString","value":"'"$LIC"'_pk"},{"tag":"KeyFormatType","type":"Enumeration","value":"PKCS8"}]}')
[ "${R##*$'\n'}" = 200 ] || { echo "kms-init: exporting the public key failed: ${R:0:300}"; exit 1; }
HEX=$(grep -o '"tag":"KeyMaterial","type":"ByteString","value":"[0-9A-F]*"' <<<"$R" | head -1 | grep -o '[0-9A-F]\{64,\}')
[ -n "$HEX" ] || { echo "kms-init: no key material in the Get response"; exit 1; }
printf '%s\n' "$HEX" > /kms-state/license-signing.pub.hex
echo "kms-init: exported the public half of $LIC"
