# Software bill of materials

What RUDRM is built from, as [CycloneDX](https://cyclonedx.org/) JSON.

| File | Covers | Components |
|---|---|---|
| <a href="/sbom/rudrm-source.cdx.json" download>rudrm-source.cdx.json</a> | The lockfiles: server, agent, tests, site and presentation | 755 npm packages, 206 Rust crates |
| <a href="/sbom/rudrm-server-image.cdx.json" download>rudrm-server-image.cdx.json</a> | The server's container image | 754 npm packages, 91 Debian packages, 6 Go modules |

Both were made on 2026-12-24 with Trivy 0.67.2, from commit `c009021`. The image is the one
built for the example instance. They list components, not vulnerabilities, and are a snapshot:
check the date before you rely on them.

## Not in those files

The Office add-ins have no lockfile, so the scanner doesn't see them. Apart from what comes with
.NET Framework 4.8 and the Office runtime, their only NuGet packages are used for tests:

| Package | Version |
|---|---|
| `coverlet.msbuild` | 10.1.1 |
| `Microsoft.NET.Test.Sdk` | 17.11.1 |
| `MSTest.TestAdapter` | 3.6.4 |
| `MSTest.TestFramework` | 3.6.4 |

The two files were made before [Verovio](https://www.verovio.org/) was added (the server's
`verovio` npm package, which engraves imported music). It is licensed under the **LGPL-3.0**, is
used unmodified, and is served to authors' browsers as its own worker file. Make the files again to
list it.

The Compose files also run other projects' images, which are not listed component by component:
PostgreSQL, nginx, OpenBao or Cosmian KMS, RustFS, OpenSearch and its Dashboards, Vector,
Prometheus, Grafana, `postgres-exporter`, curl and OpenSSL. See `deploy/docker-compose*.yml` for
the tags.

## Make them again

From a clean checkout, and for the image after building it:

```sh
trivy fs --format cyclonedx --output rudrm-source.cdx.json .
trivy image --format cyclonedx --output rudrm-server-image.cdx.json <server image>
```
