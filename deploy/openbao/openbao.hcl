# OpenBao server for the `openbao` compose profile (dev). TLS 1.3 only, and every client must
# present a certificate from our classical CA; the RUDRM server then logs in with it (cert auth
# method, role rudrm-server, set up by openbao-init.sh).
ui           = false
api_addr     = "https://openbao:8200"
cluster_addr = "https://openbao:8201"

# OpenBao 2.x has no `file` storage any more; a one-node raft is the simple choice.
storage "raft" {
  path    = "/openbao/file"
  node_id = "openbao-1"
}

listener "tcp" {
  address                            = "0.0.0.0:8200"
  tls_cert_file                      = "/certs/openbao.crt"
  tls_key_file                       = "/certs/openbao.key"
  tls_client_ca_file                 = "/certs/ca-bundle.pem"
  tls_require_and_verify_client_cert = true
  tls_min_version                    = "tls13"
}
