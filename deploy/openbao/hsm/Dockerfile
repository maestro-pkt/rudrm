# OpenBao for an HSM seal (docker-compose.hsm.yml): SoftHSM2, a software stand-in, or a hardware HSM.
# The official OpenBao image has no PKCS#11 support, so this adds OpenBao's PKCS#11 KMS plugin, and
# SoftHSM2 from Debian. It is glibc based, as HSM vendors' libraries are; add here what yours needs.
FROM ghcr.io/openbao/openbao-ubi:2.7.3 AS bao
FROM ghcr.io/openbao/openbao-plugin-kms-pkcs11:v0.2.1@sha256:babba58243c7db7ffb9b906e25f35643704e8814792f5b678b3c215acba284f5 AS plugin
FROM debian:trixie-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends softhsm2 opensc openssl >/dev/null \
 && rm -rf /var/lib/apt/lists/* && groupadd -g 1000 openbao && useradd -u 100 -g 1000 -M openbao \
 && printf 'directories.tokendir = /hsm-keys/tokens\nobjectstore.backend = file\n' > /etc/softhsm/softhsm2.conf \
 && chmod 755 /etc/softhsm && chmod 644 /etc/softhsm/softhsm2.conf
COPY --from=bao /usr/bin/bao /usr/local/bin/bao
COPY --from=plugin --chmod=0755 /openbao-plugin-kms-pkcs11 /openbao/plugins/openbao-plugin-kms-pkcs11
