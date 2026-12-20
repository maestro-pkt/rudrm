# Run RUDRM

Everything here is run from `deploy/` unless it says otherwise. Compose profiles switch optional parts of the stack on (`--profile <name>`):

| Profile | Adds |
|---|---|
| *(none)* | `nuxt` (dev server, plain HTTP on `:3000`), `nuxt-mtls` (the real server on `:8443`), `postgres`, `rustfs`. Needs a PKI chosen in `deploy/.env` ([Pick a scenario file](/configure/settings#pick-a-scenario-file)); the test PKI's `local.env` also adds both OCSP responders. |
| `kms` | Eviden KMS for the KEK and the signing key |
| `openbao` | OpenBao Transit |
| `proxy` | nginx front door on `127.0.0.1:443` |
| `opensearch` | OpenSearch, Dashboards, Vector and the audit shipper |

- [Day to day](/run/day-to-day): start, stop, rebuild, migrate.
- [How people reach it](/run/clients): browsers, the agent and the Office add-ins.

## Which port is which

Only what the host needs is published: `3000` (dev UI), `8443` (the mTLS app), `127.0.0.1:5601` (OpenSearch Dashboards) and `127.0.0.1:443` (the proxy). Postgres, RustFS, the OCSP responders, the metrics port and OpenSearch stay on the Compose network. For a manual check, add `-f docker-compose.yml -f docker-compose.debug.yml` to publish them on `127.0.0.1`. Do not add `ports:` to the main file for convenience.
