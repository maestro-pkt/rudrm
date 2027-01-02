# Software bill of materials

What RUDRM is built from, as [CycloneDX](https://cyclonedx.org/) JSON.

| File                                                                                 | Covers                                                                                                             | Components                                                                 |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| <a href="/sbom/rudrm-source.cdx.json" download>rudrm-source.cdx.json</a>             | The lockfiles: server, agent, tests, site, presentation and the Office add-in tests, development packages included | 1,318 npm packages, 206 Rust crates, 29 NuGet packages                     |
| <a href="/sbom/rudrm-server-image.cdx.json" download>rudrm-server-image.cdx.json</a> | The server's release image                                                                                         | 948 npm entries (766 different packages), 91 Debian packages, 6 Go modules |

In the repository they are in `site/public/sbom/`. Both were made on 2026-12-31 with Trivy 0.67.2,
from commit `1ad6425`. They list components, not vulnerabilities, and are a snapshot: check the
date before you rely on them. For the files of any later commit, download the `sbom` artifact of
its CI run.

The agent's Rust libraries are the crates in the source file, from `agent/Cargo.lock`. Crates that
only its tests use are left out. The list is the lockfile's, so it can name crates for other
platforms than Windows, and C code that a crate compiles in appears only as that crate.

## Not in those files

The Office add-ins' shipped projects have no lockfile, so the scanner doesn't see them. Apart from
what comes with .NET Framework 4.8 and the Office runtime, they use NuGet packages only for tests
and builds; those of the add-in tests are in the source file, those of the core tests
(`Rudrm.Office.Tests`) are not.

[Verovio](https://www.verovio.org/), the server's `verovio` npm package which engraves imported
music, is licensed under the **LGPL-3.0**. It is used unmodified and is served to authors' browsers
as its own worker file.

The Compose files also run other projects' images, which are not listed component by component:
PostgreSQL, nginx, OpenBao or Cosmian KMS, RustFS, OpenSearch and its Dashboards, Vector,
Prometheus, Grafana, `postgres-exporter`, curl and OpenSSL. See `deploy/docker-compose*.yml` for
the tags.

## Make them again

With git and Docker, from the commit to describe:

```sh
deploy/ci/sbom.sh               # writes site/public/sbom/
deploy/ci/sbom.sh some/folder   # or elsewhere
```

It scans a clean copy of the commit, and builds the server image to scan it. Trivy runs from its
container, pinned by digest, with no network access. CI runs the same script on every push. The
copies offered here change only when someone runs it and commits the result.
