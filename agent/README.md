# rudrm-agent

The full agent documentation (subcommands, configuration, device service, native host,
protected viewer, Office pipe, capture exclusion, and the findings to know before changing
the code) lives on the documentation site:

**[Agent install and internals](../site/install/agent.md)**

This stub stays so existing links from `CLAUDE.md` and code comments keep resolving. Quick
start:

```sh
cargo build        # or cargo build --release
cargo test
```

For install/enrollment/configuration, follow the site page above (and
[Enroll a device](../site/configure/devices.md)).
