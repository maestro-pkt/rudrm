---
layout: home
hero:
  name: RUDRM
  text: Sharing that keeps both sides in control
  tagline: Self-hosted rights management for text and images. Readers ask, creators decide — and the file is never handed over. Open source, Apache-2.0.
  image:
    src: /icon-yellow.svg
    alt: RUDRM logo
  actions:
    - theme: brand
      text: Try RUDRM
      link: /try
    - theme: alt
      text: Run it on one machine
      link: /install/quick-start
    - theme: alt
      text: What RUDRM is
      link: /guide/
    # PLACEHOLDER until the public repository exists (TODO.md). Also in .vitepress/config.ts.
    - theme: alt
      text: Source code
      link: https://example.com/rudrm-source
features:
  - title: Install
    details: Run the server, build the PKI, pick a key backend, then put the agent, extension and Office add-ins on Windows PCs.
    link: /install/quick-start
  - title: Configure
    details: Every server setting, how people and devices are added, and the policy templates that lock the browsers down.
    link: /configure/settings
  - title: Run
    details: Daily commands, what to start and stop, and how clients connect.
    link: /run/day-to-day
  - title: Monitor
    details: Metrics, alerts, the audit log and container logs — in OpenSearch, plus Prometheus and Grafana with the monitoring profile.
    link: /monitor/metrics
  - title: Maintain
    details: Back up, upgrade, rotate keys, rebuild the PKI, and revoke certificates.
    link: /maintain/
  - title: Know the limits
    details: The threat model lists what is fixed and what is still open. Read it before you trust it with anything.
    link: /security/threat-model
---

<HomeLanding />

## Built with AI assistance

AI was used to develop both RUDRM and the RUDRM PKI, the certificate authority built for it. I have
more than 30 years of experience building software systems, large and small. I guided and evaluated
what the AI produced. Neither project has had an independent security review.
