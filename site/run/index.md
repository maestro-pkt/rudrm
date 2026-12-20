# Run RUDRM

Everything here is run from `deploy/` unless it says otherwise. Compose profiles switch optional parts of the stack on (`--profile <name>`):

| Profile | Adds |
|---|---|
| *(none)* | `proxy` (the nginx front door, the only published port, `127.0.0.1:443`), `nuxt-mtls` (the real server), `nuxt` (dev server), `postgres`, `rustfs`. Needs a PKI chosen in `deploy/.env` ([Pick a scenario file](/configure/settings#pick-a-scenario-file)); the test PKI's `local.env` also adds both OCSP responders. |
| `kms` | Eviden KMS for the KEK and the signing key |
| `openbao` | OpenBao Transit |
| `opensearch` | OpenSearch, Dashboards, Vector and the audit shipper |

- [Day to day](/run/day-to-day): start, stop, rebuild, migrate.
- [How people reach it](/run/clients): browsers, the agent and the Office add-ins.

## Which port is which

Only what the host needs is published: `127.0.0.1:443` (the front door, the only way to the app) and `127.0.0.1:5601` (OpenSearch Dashboards). The mTLS app (8443) and the dev UI (3000) are not published. Postgres, RustFS, the OCSP responders, the metrics port and OpenSearch stay on the Compose network. For a manual check, add `-f docker-compose.yml -f docker-compose.debug.yml` to publish them on `127.0.0.1`. Do not add `ports:` to the main file for convenience.
