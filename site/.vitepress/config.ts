/**
 * @module site/.vitepress/config
 * The documentation site: build options, navigation and sidebar. Read by VitePress for
 * `npm run docs:dev` and `npm run docs:build` in site/ (package.json). A new page needs an entry in
 * `sidebar` to be found; a link to a page that doesn't exist fails the build.
 */
import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

/**
 * The site's configuration. withMermaid() adds rendering of ```mermaid blocks.
 * Called by: VitePress, when it starts.
 */
export default withMermaid(
  defineConfig({
    // fastdom (a mermaid dependency) is UMD; the dev server must pre-bundle it
    // or the browser fails with "does not provide an export named 'default'".
    vite: { optimizeDeps: { include: ["mermaid", "fastdom"] } },
    mermaid: {
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily: "Arial, Helvetica, sans-serif",
      themeVariables: { fontFamily: "Arial, Helvetica, sans-serif" },
    },
    title: "RUDRM",
    description:
      "Install, configure, run, monitor and maintain RUDRM, post-quantum rights management for text and images.",
    lang: "en",
    cleanUrls: true,
    lastUpdated: false,
    head: [["link", { rel: "icon", href: "/favicon.svg" }]],
    // Links to a stack on the reader's own machine can't be checked when the
    // site is built. Every other dead link fails the build.
    ignoreDeadLinks: [/^https?:\/\/localhost/],
    themeConfig: {
      logo: { light: "/symbol-black.svg", dark: "/symbol-on-black.svg" },
      siteTitle: "RUDRM",
      search: { provider: "local" },
      socialLinks: [
        {
          icon: "git",
          link: "https://github.com/maestro-pkt/rudrm",
          ariaLabel: "Source code",
        },
      ],
      // The top bar.
      nav: [
        { text: "Try RUDRM", link: "/try" },
        { text: "Get started", link: "/install/quick-start" },
        { text: "What RUDRM is", link: "/guide/" },
        { text: "See it in action", link: "/scenarios/" },
        { text: "Set it up", link: "/configure/settings" },
        { text: "Run it", link: "/run/" },
        { text: "Keep it healthy", link: "/maintain/" },
        { text: "Know the limits", link: "/security/threat-model" },
      ],
      // One sidebar for all pages, in the order someone would need them.
      sidebar: [
        {
          text: "Understand",
          items: [
            { text: "What RUDRM is", link: "/guide/" },
            { text: "Architecture", link: "/guide/architecture" },
            { text: "Authentication and cryptography", link: "/guide/crypto" },
            {
              text: "How a deployment fits together",
              link: "/guide/deployment-overview",
            },
            { text: "Message flows", link: "/guide/message-flows" },
            { text: "Honest limits", link: "/guide/limits" },
          ],
        },
        {
          text: "Try it on one machine",
          items: [
            { text: "Try the public demo", link: "/try" },
            { text: "Quick start", link: "/install/quick-start" },
            { text: "Build the test PKI", link: "/install/pki" },
            { text: "Use a certificate", link: "/install/pki-clients" },
          ],
        },
        {
          text: "Install for real",
          items: [
            {
              text: "What each setup still needs",
              link: "/install/production-gaps",
            },
            {
              text: "HSM, TPM, enterprise PKI",
              link: "/install/production-hardware",
            },
            {
              text: "SoftHSM, file keys, local PKI",
              link: "/install/production-simulated",
            },
            { text: "PKI for production", link: "/install/production-pki" },
            {
              text: "Example: enterprise step-ca PKI",
              link: "/install/example-enterprise-pki",
            },
          ],
        },
        {
          text: "Server add-ons",
          items: [
            { text: "Key backends", link: "/install/key-backends" },
            { text: "Single front door", link: "/install/front-door" },
          ],
        },
        {
          text: "Install on Windows PCs",
          items: [
            { text: "Install with the MSI", link: "/install/windows-msi" },
            { text: "rudrm-agent", link: "/install/agent" },
            { text: "Browser extension", link: "/install/extension" },
            {
              text: "Word and PowerPoint add-ins",
              link: "/install/office-addins",
            },
            {
              text: "Browser policy templates",
              link: "/install/browser-policy",
            },
          ],
        },
        {
          text: "Build and publish (maintainers)",
          items: [
            { text: "Build the MSI", link: "/install/msi-build" },
            {
              text: "Publish the extension",
              link: "/install/extension-publishing",
            },
          ],
        },
        {
          text: "Configure",
          items: [
            { text: "Server settings", link: "/configure/settings" },
            { text: "Add and remove people", link: "/configure/people" },
            { text: "Enroll a device", link: "/configure/devices" },
          ],
        },
        {
          text: "Run",
          items: [
            { text: "Run RUDRM", link: "/run/" },
            { text: "Day to day", link: "/run/day-to-day" },
            { text: "How people reach it", link: "/run/clients" },
          ],
        },
        {
          text: "Monitor",
          items: [
            { text: "Metrics and alerts", link: "/monitor/metrics" },
            { text: "Logs and audit events", link: "/monitor/logs-and-audit" },
          ],
        },
        {
          text: "Maintain",
          items: [
            { text: "Overview", link: "/maintain/" },
            { text: "Backup and restore", link: "/maintain/backup" },
            { text: "Upgrade", link: "/maintain/upgrade" },
            {
              text: "Move to the RUDRM PKI",
              link: "/maintain/move-to-rudrm-pki",
            },
            { text: "Changing a CA", link: "/maintain/change-ca" },
            { text: "OCSP and CRL", link: "/maintain/revocation-crl" },
            { text: "Trace a leak", link: "/maintain/trace-a-leak" },
            {
              text: "Rebuild or remove the PKI",
              link: "/maintain/rebuild-pki",
            },
            {
              text: "PKI troubleshooting",
              link: "/maintain/pki-troubleshooting",
            },
            { text: "Troubleshooting", link: "/maintain/troubleshooting" },
          ],
        },
        {
          text: "Security",
          items: [
            { text: "Threat model", link: "/security/threat-model" },
            { text: "Software bill of materials", link: "/security/sbom" },
          ],
        },
        {
          text: "Verify",
          items: [
            { text: "Automated tests", link: "/verify/automated-tests" },
            { text: "Manual test plan", link: "/verify/test-plan" },
            { text: "Test machines", link: "/verify/test-vms" },
          ],
        },
        {
          text: "Scenarios",
          items: [
            { text: "Behind the scenes (map)", link: "/scenarios/" },
            { text: "1 · No TPM: rejected", link: "/scenarios/no-tpm" },
            { text: "2 · With TPM: approved", link: "/scenarios/with-tpm" },
            { text: "3 · Tier E viewing", link: "/scenarios/tier-e" },
            { text: "4 · Clip to Word / PowerPoint", link: "/scenarios/clip" },
            { text: "5 · Request a print", link: "/scenarios/print" },
            { text: "6 · Revocation mid-read", link: "/scenarios/revoke" },
            { text: "7 · Sharing a snippet", link: "/scenarios/share" },
            { text: "8 · Extension request", link: "/scenarios/extend" },
            { text: "9 · Policy edit cascade", link: "/scenarios/cascade" },
            { text: "10 · Person removed", link: "/scenarios/person" },
            {
              text: "11 · Device retired / re-imaged",
              link: "/scenarios/device",
            },
            { text: "12 · Monitoring and audit", link: "/scenarios/monitor" },
            { text: "13 · Cross-site refusals", link: "/scenarios/csrf" },
            { text: "14 · Key-backend switch", link: "/scenarios/kms" },
            { text: "15 · Offline / degraded", link: "/scenarios/offline" },
            { text: "16 · Annotate an item", link: "/scenarios/annotate" },
            { text: "More scenarios (index)", link: "/scenarios/more" },
          ],
        },
        {
          text: "Reference",
          items: [
            { text: "HTTP API routes", link: "/reference/api" },
            { text: "Scripts", link: "/reference/scripting" },
            { text: "MCP server", link: "/reference/mcp" },
            { text: "Outside services (OAuth)", link: "/reference/oauth" },
          ],
        },
        {
          text: "History",
          collapsed: true,
          items: [
            {
              text: "Client install options (early notes)",
              link: "/history/client-install-options",
            },
            { text: "Agent hardening plan", link: "/history/agent-hardening" },
            {
              text: "Fleet enrollment: design",
              link: "/history/fleet-enrollment-design",
            },
            {
              text: "Fleet enrollment: plan",
              link: "/history/fleet-enrollment-plan",
            },
            {
              text: "Single installer: design",
              link: "/history/single-installer-design",
            },
            {
              text: "Single installer: plan",
              link: "/history/single-installer-plan",
            },
            {
              text: "Rich content into Office: design",
              link: "/history/rich-clip-design",
            },
            {
              text: "TPM attestation: design",
              link: "/history/tpm-attestation-design",
            },
            {
              text: "Classic Outlook clips: design",
              link: "/history/outlook-clip-design",
            },
            {
              text: "Clip viewer line: design",
              link: "/history/clip-text-mark-design",
            },
            {
              text: "Clip frame: design",
              link: "/history/clip-frame-design",
            },
            {
              text: "Clip viewer line: plan",
              link: "/history/clip-text-mark-plan",
            },
            {
              text: "Create flow: design",
              link: "/history/create-flow-design",
            },
            {
              text: "Create flow: plan",
              link: "/history/create-flow-plan",
            },
            {
              text: "Android and iOS: design note",
              link: "/history/mobile-design",
            },
            {
              text: "Integration API: plan",
              link: "/history/integration-plan",
            },
            {
              text: "Outside services (OAuth): design",
              link: "/history/integration-oauth-design",
            },
            {
              text: "Send to RUDRM: Windows directions",
              link: "/history/word-send-directions",
            },
          ],
        },
      ],
      outline: { level: [2, 3] },
      footer: { message: "Apache-2.0", copyright: "RUDRM" },
    },
  }),
);
