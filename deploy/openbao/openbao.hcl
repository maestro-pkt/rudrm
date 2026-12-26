# OpenBao server for the `openbao` compose profile. On the network: TLS 1.3 only, and every client must
# present a certificate from the CA of this link; the RUDRM server then logs in with it (cert auth
# method, role rudrm-server, set up by openbao-init.sh).
# Read by: the openbao service in deploy/docker-compose.yml, at start.

# No web pages. The other two are the addresses it gives out for itself.
ui           = false
api_addr     = "https://openbao:8200"
cluster_addr = "https://openbao:8201"

# OpenBao 2.x has no `file` storage any more; a one-node raft is the simple choice.
storage "raft" {
  path    = "/openbao/file"
  node_id = "openbao-1"
}

# Unseals itself at start with a key kept outside the data directory (make-unseal-key.sh).
seal "static" {
  current_key_id = "rudrm-1"
  current_key    = "file:///openbao/unseal/unseal.key"
}

# Loopback only, for openbao-init, which shares this network namespace. It alone may make a root
# token from the recovery key; the network listener below refuses that (OpenBao's default).
listener "tcp" {
  address                                  = "127.0.0.1:8202"
  cluster_address                          = "127.0.0.1:8203"
  tls_disable                              = true
  disable_unauthed_generate_root_endpoints = false
}

# The network listener. The certificates come from kms/make-kms-certs.sh; tls_client_ca_file is the CA
# a client's certificate has to come from.
listener "tcp" {
  address                            = "0.0.0.0:8200"
  tls_cert_file                      = "/certs/openbao.crt"
  tls_key_file                       = "/certs/openbao.key"
  tls_client_ca_file                 = "/certs/ca-bundle.pem"
  tls_require_and_verify_client_cert = true
  tls_min_version                    = "tls13"
}
