# Deploying RUDRM

The deployment guide now lives in the documentation site (`site/`).

- Run it on one machine: [Quick start](../site/install/quick-start.md)
- Key backends, front door, production setups: `site/install/`
- Settings: [Server settings](../site/configure/settings.md)
- Metrics and logs: `site/monitor/`
- Backup, upgrade, troubleshooting: `site/maintain/`

Read it in a browser with `cd site && npm install && npm run docs:dev`.

This folder holds the Compose files, the scenario env files (`local.env`, `enterprise.env`, `production.env`, ...), `docker-compose.pki-local.yml` (the optional test-PKI add-on), the proxy, KMS, OpenBao and logging configs, the policy templates and the MSI build (`msi/`).
