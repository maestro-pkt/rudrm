#!/bin/sh
# One-shot (compose service openbao-init, OpenBao image for its `bao` CLI), dev only. Safe to rerun.
#
# 1. Initialises OpenBao on first start (1 unseal key share) and unseals it on every start.
#    The unseal key and root token are kept in volume openbao_init, mounted only here: a dev
#    shortcut. Production uses auto-unseal (an HSM or cloud KMS seal) and revokes the root
#    token after setup.
# 2. Creates the Transit keys, neither exportable:
#      rudrm-kek       aes256-gcm96   wraps every segment DEK
#      rudrm-license   mldsa-65       signs licenses (pure ML-DSA-65)
# 3. Lets the RUDRM server in by certificate: cert role rudrm-server trusts our classical CA,
#    accepts only CN=rudrm-server, and maps to a policy allowing encrypt/decrypt on the KEK and
#    sign on the license key. Nothing else: no export, no key reads, no rotation.
# 4. Exports the license key's public half (raw ML-DSA-65, base64) for openbao-license-cert.
#
# Environment: OPENBAO_KEK_KEY / OPENBAO_LICENSE_KEY / OPENBAO_TRANSIT_MOUNT
# (defaults rudrm-kek / rudrm-license / transit). Inputs: the certs volume
# (/certs) and, after first start, /init/init.json. Sealed-after-restart is
# normal: this job is the unseal step, and re-running `up` re-runs it.
set -eu
export BAO_ADDR=https://openbao:8200 BAO_CACERT=/certs/ca-bundle.pem \
       BAO_CLIENT_CERT=/certs/rudrm-server.crt BAO_CLIENT_KEY=/certs/rudrm-server.key
KEK=${OPENBAO_KEK_KEY:-rudrm-kek}
LIC=${OPENBAO_LICENSE_KEY:-rudrm-license}
MOUNT=${OPENBAO_TRANSIT_MOUNT:-transit}

# bao status exit codes: 0 = unsealed, 2 = sealed, 1 = unreachable - the
# loop waits for either state, not just success, or a sealed store would
# look like a dead one. (Inline comment on the until line says the same.)
i=0
until bao status >/dev/null 2>&1 || [ $? -eq 2 ]; do   # 0 unsealed, 2 sealed, 1 unreachable
  i=$((i + 1)); [ $i -ge 30 ] && { echo "openbao-init: OpenBao not reachable"; exit 1; }; sleep 2
done

if ! bao status -format=json | grep -q '"initialized": true'; then
  umask 077
  bao operator init -key-shares=1 -key-threshold=1 -format=json > /init/init.json
  echo "openbao-init: initialised (dev: unseal key and root token in volume openbao_init)"
fi
UNSEAL=$(grep -A1 '"unseal_keys_b64"' /init/init.json | tail -1 | tr -d ' ",')
ROOT=$(grep '"root_token"' /init/init.json | sed 's/.*: *"\([^"]*\)".*/\1/')
if bao status -format=json | grep -q '"sealed": true'; then
  bao operator unseal "$UNSEAL" >/dev/null
  echo "openbao-init: unsealed"
fi
export BAO_TOKEN="$ROOT"

bao secrets list -format=json | grep -q "\"$MOUNT/\"" || bao secrets enable -path="$MOUNT" transit >/dev/null
bao read "$MOUNT/keys/$KEK" >/dev/null 2>&1 \
  || { bao write -f "$MOUNT/keys/$KEK" type=aes256-gcm96 exportable=false >/dev/null; echo "openbao-init: created $KEK"; }
bao read "$MOUNT/keys/$LIC" >/dev/null 2>&1 \
  || { bao write -f "$MOUNT/keys/$LIC" type=mldsa-65 exportable=false >/dev/null; echo "openbao-init: created $LIC"; }

bao policy write rudrm-server - >/dev/null <<POLICY
path "$MOUNT/encrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/decrypt/$KEK" { capabilities = ["update"] }
path "$MOUNT/sign/$LIC"    { capabilities = ["update"] }
POLICY
bao auth list -format=json | grep -q '"cert/"' || bao auth enable cert >/dev/null
bao write auth/cert/certs/rudrm-server display_name=rudrm-server policies=rudrm-server \
  certificate=@/certs/ca-bundle.pem allowed_common_names=rudrm-server \
  token_ttl=1h token_max_ttl=24h >/dev/null
echo "openbao-init: cert role rudrm-server ready"

# The newest version's public key. One version is expected: rotating the license key means a
# new key name and a new certificate (deploy/README.md "Key backends").
bao read -format=json "$MOUNT/keys/$LIC" | grep '"public_key"' | tail -1 \
  | sed 's/.*: *"\([^"]*\)".*/\1/' > /state/license-signing.pub.b64
[ -s /state/license-signing.pub.b64 ] || { echo "openbao-init: no public key in the key read"; exit 1; }
echo "openbao-init: exported the public half of $LIC"
