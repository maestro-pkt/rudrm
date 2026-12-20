TODO:

The OpenSearch logins:

┌──────────────────────────────────────────────────────────┬────────┬─────────────────┐
│ Where │ User │ Password │
├──────────────────────────────────────────────────────────┼────────┼─────────────────┤
│ OpenSearch Dashboards, http://127.0.0.1:5601 │ admin │ Rudrm-Dev-2026 │
├──────────────────────────────────────────────────────────┼────────┼─────────────────┤
│ Vector's shipping account (internal, not for logging in) │ vector │ Rudrm-Ship-2026 │
└──────────────────────────────────────────────────────────┴────────┴─────────────────┘

Both are the compose defaults; set OPENSEARCH_ADMIN_PASSWORD to change the admin one.

- make git.thegoobs.com auto-build and run tests
- when someone creates new content and shares it with me, why do I not see it in the /inbox? It seems like I have to first enter the uuid in "Open Content"

PS S:\DRM> .\pki\user-pki.ps1 add goober@pq-drm.test
issued goober@pq-drm.test
serial 1013
sha-256 DBAC8AC653EBF344D40E223AEFA1733835F8583131B77CCE8916BE11A87DD408
expires Mar 13 22:06:54 2029 GMT
certificate pki/out/classical/users/goober@pq-drm.test.crt (enrollthis in the console)
bundle pki/out/classical/users/goober@pq-drm.test.p12 (give this to the person)
password qIm1VXpm9xsb9dGYsZkk
Send the password separately from the .p12. Nothing has been imported anywhere.

---

3. Monitoring performance

- Server timing: OpenTelemetry for Node, sent to a self-hosted Prometheus + Grafana (or Tempo/Jaeger). Add spans around the steps most likely to be slow:
  - license signing (ML-DSA);
  - lease issuance (unwrapping each content key, plus ML-KEM encapsulation);
  - image watermarking (sharp);
  - generating the per-session font (opentype.js + WOFF2), probably the most expensive step.
- The Node process: everything runs in one process, so event-loop delay is the most important health number (perf_hooks.monitorEventLoopDelay). Use clinic doctor / clinic flame or node --cpu-prof to find hot spots. Image and font work run on the main thread.
- Postgres: pg_stat_statements plus postgres_exporter. Also watch the lock that serializes audit-log writes (pg_locks); it's a likely bottleneck under load.
- Containers: docker stats or cAdvisor. Measure object-store latency from the server side.
- Load testing: a Node script built on tests/lib/drm.mjs (license → lease → segment → font) is the surest option, since the server only accepts the hybrid post-quantum key exchange and curl on Windows can't do it. autocannon or k6 should also work, but check that they negotiate the hybrid post-quantum key exchange (X25519MLKEM768) first.
- Agent and Office: the tracing crate for timings inside drm-agent; Windows Performance Recorder/Analyzer or PerfView for the add-ins. Also check Office's own add-in load times, because Office disables add-ins it decides are slow to start.
- Browser viewer: performance.mark around decryption and rendering, collected through the Playwright scripts. DevTools is turned off by policy on Tier E machines.
- Privacy: keep keys, plaintext, emails and certificate fingerprints out of traces and metrics, and keep the monitoring stack self-hosted.

If you want, I can add a /metrics endpoint that requires a client certificate, plus timing around those hot spots.

I've done the remaining work: I confirmed and fixed a cross-site request forgery hole, added monitoring with four Grafana dashboards, and stopped publishing ports the host doesn't need. The docs, flow diagrams and presentation are updated to match. Nothing is committed, and the drm-agent pipe server is still stopped from earlier.

Cross-site request forgery: confirmed and fixed (threat model T-21, High)

- The hole: the browser presents the client certificate automatically, the way it sends a cookie. In real Edge, a plain HTML form on another website made bob's signed-in browser share a whole Tier E item with carol. The server returned 200.
- The fix: server/middleware/cross-site.ts now checks every /api request that changes something:
  - a request marked as coming from another site, or carrying another site's Origin, gets 403;
  - a body that isn't JSON gets 415.
- After the fix: the same attack gets 403 and no share is created. drm-agent and the scripts are unaffected, because they already send JSON and no browser headers.

Monitoring

- Metrics: the server exposes Prometheus metrics on its own port, 9464, which isn't published to the host. They cover:
  - requests by route and status;
  - timings for each expensive step (ML-DSA, ML-KEM, key wrapping, watermarking, font generation, object store, audit-log writes and lock waits);
  - audited events by type;
  - certificate refusals, rate limiting and cross-site refusals;
  - live viewer connections and the Node runtime.
- Privacy: no metric label carries a person or a piece of content, and test P9-52 checks this.
- Running it: docker compose --profile pki --profile monitoring up -d, then Grafana at http://127.0.0.1:3300 (admin / pq-drm-dev).
- Dashboards: Overview, Crypto & pipeline, Security signals and Postgres. All four load with live data, and every panel query returns results. The status-class graph had a broken query; I fixed it in build-dashboards.py.
- Alerts: 9 rules, which Prometheus's own checker accepts. Only the cross-site alert is firing, from the attack test.
- One quirk: on this Windows bind mount Grafana didn't pick up regenerated dashboards by itself. deploy/README.md now gives the reload command.

Mainstream free alternatives you can self-host

- Grafana Loki plus Grafana alert rules: the smallest step, since Grafana is now running. Send the container logs and the audit log there and alert on queries.
- Wazuh (GPL): a full SIEM with rules, agents and compliance reports. Heavier to run.
- OpenSearch (Apache 2.0): has Security Analytics (Sigma rules) and Anomaly Detection.
- Elastic (has an AGPL option), Graylog Open (SSPL), and Security Onion (a whole network-security distribution).

Recommendation: send the audit events to Loki or OpenSearch and write alert rules for the patterns we care about first, such as many leases in a short time, clips at unusual hours, or share chains. Consider tirreno later only if you want a per-person risk score with a review screen. Either way, the hash-chained audit log stays the record of truth.

---

REDRUM

trying to think of a name for this project. I like the sound of the word redrum; but i dont want to name a project after murder spelled backwards.

Here are some words that that describe this project:

reasonable
use
rights
management
users

The name of the project should probably be an acronym.

LOAD TESTING of different size notezs

- ~~is nuxt the reverse proxy to all other services or is a bigger reverse proxy needed? nuxt or nginx? if nginx, then the cert username needs to be passed to nuxt.~~

~~is admin mode required to install the word/pptx add-ins?~~

```
No, not for one person on their own machine. The add-ins can be registered per user, without admin rights. But the MSI we ship installs for every user, and that needs admin.
```

Things that matter either way:

- Prerequisites: the VSTO runtime and .NET Framework 4.8 come with Microsoft 365 desktop and Windows 11, so normally nothing extra needs installing.
- The trust prompt:
  - A per-user add-in signed with our self-signed certificate makes Office ask the user whether to trust it on first load. Answering doesn't need admin, but a managed machine may block the prompt by policy.
  - To skip the prompt, the signing certificate must be trusted by Windows. Putting it in the machine-wide trusted stores needs admin, or it can be pushed by Group Policy.
  - Microsoft documents that an add-in installed per machine into Program Files and registered in HKLM loads without the prompt. That's from Microsoft's documentation, not something we've tested here.
- Managed fleets: the intended route is software deployment (Intune, SCCM or Group Policy) installing the MSI as SYSTEM. Users then never need admin.

For Tier E as a whole, admin (or a deployment tool) is effectively required anyway. The agent's machine-wide settings and the native-messaging host for all users live in HKLM, and device enrolment sits at the machine level. A per-user install fits dev or a single Word/PowerPoint user, not a managed endpoint.

Caveat: the MSI has been built and validated but never installed on a test machine. The HKLM registration and the no-prompt behaviour are untested here. Running it on the Windows test VM (tests/vm/windows-vm.ps1 -Msi …) would settle both.

- there is an extension directory in the repo, how is it used and how does the extension get installed?

- Would Eviden KMS (https://docs.cosmian.com/key_management_system/) be a good placeholder for an enterprise KMS? Would it also be a good drop-in for our PKI? Would using SoftHSM also indicate that some of the compoents in our project should be replaced with enterprise grade components? Would it make the transition to enterprise components easier from an API/interface perspective?

docker compose --profile pki --profile proxy up -d

Routes:

- https://localhost/ goes to the app.
- https://grafana.localhost/ and https://logs.localhost/ go to the admin tools. For these, nginx does the TLS itself, using a certificate a one-shot job issues from the dev CA, so browsers here don't warn.

The server change: behind a passthrough proxy every connection appears to come from the proxy. That would have made all callers without a certificate (device attestation) share one rate limit. So nginx now tells the server who the real client is, using the standard PROXY protocol, on a second, unpublished server port (8445).

- That port only accepts connections from the proxy container. Anything else is cut off before TLS, even with a well-formed header.
- The header only affects which address those rate limits count. It can't change who someone is; that still comes from the certificate.
- The normal port, 8443, is unchanged and still works alongside the proxy.

Running KMS_PROVIDER=kmip docker compose --profile pki --… · 11s
⎿ $ KMS_PROVIDER=kmip docker compose --profile pki --profile kms up -d nuxt-mtls 2>&1 | tail -3; for i in $(seq 1 60); do docker compose logs --since 3m nuxt-mtls 2>&1 | grep -q "RUDRM listening" && break; sleep 5; done; docker compose logs --since 3m nuxt-mtls 2>&1 | grep -i -E "error|listening|warn… (11s · 3 lines)

Since Eviden KMS uses BSL 1.1 and only allows 2 vCPUs, would Openstack Barbican, Infiscal KMS or https://github.com/jeltjongsma/KMS be a better example of integrating with a KMS?

Tier E needs more than the MSI. It also needs an enrolled device key, -- why is a device key required? What does the device key do?

certificate request instead.

- Left out on purpose: TPM key attestation and PCR quotes, a device enrolment page in the console, Authenticode-signing the agent, and protecting the WebView2 renderer processes.

Does the plan cover what you want? And how should it be carried out?

- Subagent-driven: a fresh agent implements each task and another reviews it before the next one starts. I recommend this one. The tasks depend heavily on each other's interfaces across Rust, TypeScript and C#, and a mistake in the service or the signed request strings would quietly weaken the security work.
- Native: I implement every task in this session, with one review of the whole branch at the end.

Left out on purpose: TPM key attestation and PCR quotes, a device enrolment page in the console, Authenticode-signing the agent, and protecting the WebView2 renderer processes.

- **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrolment. This needs its own plan.
- **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.
- **Protecting WebView2's renderer processes**, where plaintext lives, and anything against admin or kernel readers.

- **A device enrolment page in the admin console.** Enrolment is by script plus `POST /api/admin/devices`.

---

- ~~use new logo and apply that style to the ui. allow switching between a light mode/dark mode~~

---

All 13 tasks in the hardening plan are done, along with the review's fixes, on branch agent-hardening (20 commits, nothing pushed or merged). 53 Rust tests and 168 API tests pass (8 skipped; 2 of the 168 are another session's uncommitted theme tests), and the Tier E viewer script passes in Edge.

One thing for you to decide: Tier E doesn't stop the person viewing. By analysis (I didn't try it), they can add their own root certificate and proxy, without admin rights, alter the page inside the protected viewer and read Tier E text. I documented this (T-20) but didn't change the code. Running the viewer without the proxy, or checking the server certificate against the machine's CA bundle, would address it, but could break networks that require a proxy.

Review fixes

- The device service now restarts after a crash (checked on the test VM). It also no longer treats a failed connection as fatal; I couldn't reproduce that failure, so its test guards it but never failed first.
- The pipe server now starts without the device service and uses it once it's there.
- A viewer opened from the extension now shows startup errors in a message box.
- Docs no longer say every Tier E lease needs a fresh token. It needs the device's signature.

Rulings I made (cost if wrong in brackets; "none" means I saw no cost)

Setup and tasks 1–6

1. Worked on a branch in place, not a worktree, because Docker mounts S:\DRM\server (none).
2. attest flags became optional, and only attest builds a signer in the native host (none).
3. With the device service, server and CA come only from machine settings (managed users can't override them per run).
4. The service refuses pipe-server --allow-any-client (manual testing with it needs a key file).
5. The service's pipe name is a parameter, and users get read/write without creating instances (none).
6. The pipe server may sign clip-pending, which the plan left out (none).
7. The service runs even when not enrolled (a running but useless service until enrolment).
8. The helpers open the service pipe with minimal rights and don't let it impersonate them (none).
9. VM checks moved after task 6, when a TPM key existed (service bugs found later).
10. The clip-route check is its own test (none).
11. The C runtime is linked statically, or the agent won't start on clean Windows (bigger exe; runtime fixes need a rebuild).
12. enroll refuses to overwrite a key (an admin deletes two files to re-enrol).
13. An enrolled machine never falls back to a key file (a broken enrolment stops Tier E).
14. Device certificates are revoked only in the server database, not the CRL (a CRL-only revocation is ignored).
15. The key folder is checked by owner, not permissions (permissions an admin loosened are trusted).

Tasks 7–13

16. Tasks 10–12 ran before task 9 while another session was editing the viewer page (none).
17. The browser viewer test waited for task 9 (a permissions fault would have surfaced late).
18. The Microsoft signature check skips revocation lookup (a revoked signing certificate is accepted).
19. Word was pointed at the Debug add-in for one test run, then restored (none).
20. WebView2's own processes aren't restricted (your own programs can read rendered text).
21. The agent's process restrictions stay as planned (taskkill and Stop-Process are refused unless elevated).
22. The add-ins' test override exists only in Debug builds (a Release add-in needs an installed agent).
23. Task 9 went ahead after the other session ended; only my changes to the viewer page are committed (its work has to merge around mine).
24. The key holder gained a cached() method (none).
25. I also updated the README, test plan and slide figures (none).

After the review

26. The proxy and certificate gap is documented, not fixed (see above).
27. Corrected false statements in the threat model (none).
28. No TPM key attestation or quote, as out of scope (enrolment rests on an admin's word).
29. No enrolment screen (admins use commands).
30. The agent and installer aren't code-signed (users can't verify the installer).
31. Admin or kernel access, code injected into Word and similar stay documented limits (as documented).
32. The device's post-quantum key is held unsealed in service memory (a SYSTEM compromise gets it).
33. An older fragility in the Office pipe's accept loop is unchanged (your own programs can stop it).
34. Left the theme and TODO changes alone (none).
35. Left a PowerPoint save prompt that stalls one test script (scripted runs need a manual "No").
36. Two tests sometimes timed out at 30 s and I couldn't reproduce it in three full runs (the slowness is unexplained).

Deferred minors

- The Office client check verifies the file on disk, not the running program.
- The service parses caller command lines differently from the agent.
- The viewer still requests an unused token before each Tier E lease, and its comment is stale.
- A locked-out enroll wrongly suggests elevating.
- Cleanup after a half-finished key creation is untested.
- A running helper keeps the old device ID after re-enrolment.
- A busy service is reported as "not running", and a hung one ties up a thread per request.
- The viewer doesn't check which license a pending key unwrap belongs to.
- The database doesn't require TPM keys to be unique.
- PowerPoint's "Save changes?" prompt stalls ppt-phase7.

Your machine: the test VM is powered off again. It still has the new installer and its enrolment, and the snapshot before-agent-hardening restores it. The dev database keeps the migration, that device and test data.

---

To start the agent for alice (PowerShell, with the server running; its container was up when I checked):

cd S:\DRM\agent
cargo run -- pipe-server --config target\release\rudrm-agent-config.json --user alice@rudrm.test --tray

It should print listening on \\.\pipe\rudrm-agent.<you> and then acting for alice@rudrm.test. Stop it with Ctrl+C or Quit on the tray icon. --user locks it to alice, so the tray menu can't switch users.

That starts the background server that Word and PowerPoint talk to. For them to accept an agent run from the source tree, you need a Debug build of the add-in and this registry value, which isn't set on this machine:

New-ItemProperty HKCU:\Software\RUDRM -Force -Name TestAgentPath -Value S:\DRM\agent\target\debug\rudrm-agent.exe

If you meant the protected viewer window instead:

cargo run -- viewer --content <content-id> --user alice@rudrm.test --config target\release\rudrm-agent-config.json

To build and test, from S:\DRM\agent:

cargo build
cargo test

The comments

- Start with src/main.rs. The top of the file is a short guide to reading Rust in C++, Python and JavaScript terms, plus a map of what each file does.
- In the other files, comments explain the Rust syntax and Windows API patterns where they appear, and what each part is for.
- Out-of-date comments: I corrected several, such as ones saying the device service didn't exist yet. One of them is also the program's --help description, so that text changes too.
- Code: a check of the diff showed only comment lines changed, apart from one blank line that I then put back. Nothing is committed.

cargo build had finished with 2 warnings before you asked me not to build. I stopped cargo test partway, so it has no result, and I haven't run the agent.

---

DONE: since we are using mTLS, why isn't that enough for Tier E? Why do we need a device key too?

mTLS tells the server who is asking. Tier E also needs to know what is asking, because Tier E is a promise about the software that will show the content: its window is excluded from capture, it has no DevTools, and it keeps the keys itself.

The client certificate on the connection is the person's. Alice's cert looks the same to the server whether it comes from:

- the protected viewer on a managed machine,
- ordinary Edge on that same machine,
- a script on Alice's home PC, after copying the key or enrolling the cert there.

Alice may well be the one you're defending against, since a DRM recipient is authorized to read but not to copy. Without a second credential, she could request Tier E with her own valid cert from any client, decrypt the content herself and ignore every protection.

The device key supplies the missing half:

- It belongs to the machine. The ML-DSA seed is sealed in the TPM, and a second TPM key signs alongside it, so copying files to another PC doesn't bring the identity along.
- The user can't use it directly. The RudrmDevice service runs as SYSTEM and signs only for the installed agent, and only for the purposes that role is allowed.
- It controls where the content keys go. Every Tier E lease needs a device signature over that lease's ML-KEM public key. Only the agent holds the matching private key, so a browser can't substitute its own key and receive the content keys.

Couldn't the TLS client cert be the device's instead? A connection carries one client cert, so you would lose the person's identity, which access, sharing, revocation and audit all depend on. Also, rustls can't present an ML-DSA client cert. So the person authenticates with mTLS, and the device signs at the application layer.

What the device key doesn't prove:

- There is no TPM quote or EK chain, so it doesn't show that the machine booted clean or is unmodified. You are trusting the admin who enrolled it.
- The signed-in user can still tamper with the page inside the protected viewer using their own root cert and proxy (T-20). Tier E raises the cost a lot, but it doesn't make the content safe from a determined recipient.
- In dev, the key is a PEM file (DeviceKey), so there it proves only that someone has the file.

---

DONE with sample.env how to switch to using the KMS and Openbao?

---

## names

RUDRM
Reasonable Use Digital Rights Management (RUDRM)
Reasonable Use Rights Management (RURM)
Fair Use Digital Rights Management (FUDRM)
Fair Use Rights Management (FURM)

## infrastructure

- postgres encryption? Can the KMS manage it?
- does rustfs have encryption? Can the KMS manage it?
- reinsert grafana and prometheus metrics for more robust metrics collection/visualization

## App

- ~~create a landing page for RUDRM. The landing page should have screenshots and should provide reasons why RUDRM is unique and highlight how it compares to other commercial and open-source offerings.~~
- ~~if the user doesnt have a key, they should see the landing page.~~

- ~~things missing from the landing page:~~
  -- ~~What is unique about RUDRM? The fact that end users can request additional usage of the content (sharing) and export to MS Word and MS PowerPoint.~~
  -- ~~What are some use cases for this type of content and rights management?~~
  -- ~~Morse code between the lines, so it has the user's id on every line and it is still easy to read.~~

- ~~bob is trying to send alice a large "sun paper" and it hasn't arrive. How do i debug that?~~
- how to delete content from my list?
- ~~rename "passed on to you" to "Shared with you"~~
- ~~add a refresh to the shared with me listboxes~~
- ~~the implementation of the share on is not what we need. The share on (partial/full) was supposed to be implemented in the viewer. The user is allowed highlight text and then request to share the highlighted snippet with one or more users. Also from the viewer, the user should be able to request to share the entire content with one or more users. Both of these options should only be present if the features are enabled on the content~~

- ~~/content and other pages are pulling back everything that I have created. The list should be paginated for speed. Switch these types of lists to use pagination~~
- why is there a lag after approving a machine before the viewer can be used to open protected content?
- Here is the info from a protected document from /inbox: solar system
  from Alice (creator, admin) (alice@rudrm.test), on Managed device (Tier E) or Any browser (Tier D). However, when I click open this message is displayed in the browser: "This item opens in the protected viewer
  It's allowed only on a managed device, in the RUDRM protected viewer, where screenshots and recording are blocked. It isn't shown in the browser.

Opened in the RUDRM protected viewer. Look for its window." That message isn't true because the document supports Tier D and Tier E. The message should be more up front and say something about this device supporting Tier E which is more secure and allows more functionality. However click here to view the document with Tier D.

## viewer

- ~~copy snippet isn't present in the viewer~~
- ~~just like the share/copy to word/powerpoint is able to be toggled by the creator, add a new option to request to print~~
- ~~in the viewer add a request print privilege - opens a justification dialog where the requestor types their text. The justification is passed back to the creator to either approve/reject. Once the creator decides the requestor must receive a notification~~

- ~~request print privilege without watermark - opens a justification dialog where the requestor types their text. The justification is passed back to the creator to either approve/reject. if the creator clicks approve, this should open a modal dialog that asks the approver if they are sure. Once the creator decides the requestor must receive a notification~~

- wrap the viewing area in the browser with some kind of border
- in viewer, a citation function (tier D and E) always available by snippet or entire document

- ~~in the viewer, replace the toolbar's menu with copy to word, copy to powerpoint, copy snippet, request print, etc.~~
- ~~in the content creation window, an additional expandable set of tag:value metadata should exist below the content and above the next:rules button. this metadata should go along with the content. In the viewer the metadata should be hidden behind an accordian expander above the content and below the toolbar.~~
- ~~formatting, images and rich content should be able to be shared to word and pptx~~
- ~~when protected mode isn't available, either do not show the button or if it isn't possible to detect, then when clicking open in protected viewer and in the console the message "Failed to launch 'rudrm:' because the scheme does not have a registered handler." is found, the error should be propigated back to the UI and either displays as a dialog error box or something similar.~~
- ~~The toolbar in the viewer is getting too many top level buttons. Let's create some top level menu called:~~
  ~~Copy to...~~
  ~~Share with...~~
  ~~Print...~~

~~Under copy to... there should be two options:~~
~~Word~~
~~Powerpoint~~

~~Under Share with... there is two options:~~
~~selected text~~
~~entire document~~

~~Under Print... there are two options:~~
~~Protected Document~~
~~Without watermark~~~~

## agent

- use RUDRM logo for agent in the taskbar
- The dialog message that is displayed when the device hasn't been approved is not clear. It says "The protected viewer couldn't open. device service: this device isn't enrolled; not enrolled yet; the service is asking the server to enroll this machine (or set DeviceKey)"

## documentation

- ~~create a vitepress site for RUDRM documentation. Use/convert the information in @docs and the various README.md files to create comprehensive documentation to install, configure, run, monitor, and maintain RUDRM~~

- ~~generate an example on how to configure and run against a separate PKI infrastructure that supports both classical and pq (@example.com instead of rudrm.test)~~
- ~~generate an example on how to configure and run with someone's enterprise classicial PKI (use stepca) and still run our PQ pki. For this example, run the enterprise pki in a separate docker compose to force the integration points to be demonstrated.~~

use the information from @.agents/product-marketing.md and the landing page to better describe what RUDRM is.

- where we say the RUDRM CA, we should caveat that it is only required if you're using your own trust chain. If you certificates are "decended" from a known trusted root CA, then you dont need to install the RUDRM CA.

- Why does it say enrollinstead of enroll?

on /install/windows-msi, this doesn't make sense: "Office needs TierD, and TierE needs Office: the protected viewer is the agent, and Tier E needs the enrolled device."

## landing page

- use the information from @.agents/product-marketing.md in landing and in the vitepress.
- can vitepress use the landing page as well?

## Office addins

- BUG: successfully copied "test" from Alice into word; but powerpoint is saying "unknown - rudrm-agent isn't answering" "the process serving the RUDRM pipe is not rudrm-agent"
- how does office-addin work for word/ppt online?
- Copying into Word or PowerPoint takes text with its formatting and pictures (steps 1-5 of `site/history/rich-clip-design.md` done 2026-12-19; run in real Word and PowerPoint by script). Still by hand: picture right-click/copy/drag-out, AutoRecover, a crash mid-insert in PowerPoint.
- Offline grace - Reserved for offline Office use; not enforced yet.
- in the agent, there should be a third window that shows the lease information of whatever clip is highlighted in authorized and protected listboxes. this allows the user to know how long they can use the content
- unknown - rudrm-agent isn't answering (from powerpoint) also says rudrm-agent is not running (no pipe rudrm-agent.peste), start rudrm-agent pipe-server

## Misc

- create a sample "authoring" app that creates protected content remotely
- what does an admin need to do for the device to create a device key and be trusted for Tier E?
- LOAD TESTING of different size notezs

- Limit with the install approach: The main limit: a local administrator, which includes anyone installing it themselves, could use their machine certificate to enroll a software key and copy it to another PC. Only TPM attestation would stop that, and it's left for later. Hardware Root Of Trust and Device Identity: TPM 2.0 supports a few options for proving a TPM identity to a third party. There are tradeoffs of privacy and security here. There are ways to prove to a remote system that a key is held by a TPM, without identifying a TPM device ID—this is known as anonymous attestation. You can also do the opposite—attesting a unique device ID—which is useful for, say, an enterprise VPN that requires signing in from a company-controlled device.

## installer

- ~~today the installer accepts command line parameters to override some settings. the installer should also offer the option to the user to enter those same parameters in the installation process. Also the extension (haladcckmbghcakifkgfmkkldpfpjbei) has been accepted by the Edge store, so we will now be able to test the full installation process~~

- in a previous conversation about creating the installer, claude said the following two topics were not covered by the existing installer. By covering the two topics, how does that improve RUDRM?
  - **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrolment. This needs its own plan.
  - **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.

```

Both close the same gap. Tier E currently trusts the enrolled device and the installed agent on the strength of enrolment and an install path. These two features would let the server and the add-ins check those claims.

TPM key attestation and PCR quote

What changes today:

- The device service makes a TPM key and the server checks its signatures. Nothing proves the key lives in a real TPM, so software that sends a self-made ECDSA key is accepted.
- DEVICE_REQUIRE_TPM=1 therefore only proves that a key was presented.
- Enrolment (admin approval, or a valid company machine certificate) is the only thing standing behind the claim that the key is non-exportable.

Key attestation (EK chain to the vendor, AIK, NCryptCreateClaim):

- The server can verify that the device key is non-exportable and held by a genuine TPM from a known vendor.
- An emulated or software-only "device" can no longer enrol or auto-admit.
- A leaked machine certificate alone would no longer be enough to enrol a fake device.
- The check happens at enrolment and can be repeated at the 90-day re-verification.

PCR quote:

- It proves the machine's boot state at lease time, using a fresh nonce.
- The server could refuse Tier E leases when Secure Boot is off, test-signing or kernel debugging is on, or the boot chain differs from policy.
- That targets the kernel-level capture tools and tampered OS that the docs name as a limit of Tier E.

What it doesn't change:

- It is a boot-time measurement, not runtime protection. Malware that loads after boot isn't caught.
- The recipient's own root certificate and proxy can still tamper with the page in the viewer (T-20).
- A phone camera still works.

Authenticode-signing the agent and the MSI

What changes today: The add-ins and the device service identify the agent by its install location (HKLM\...\InstallDir). That depends on Program Files staying write-protected. It says where the file is, not who built it or whether it was altered.

With signing:

- The device service and the add-ins can check publisher and integrity before they trust a peer. The pipe server already does this in the other direction for Word and PowerPoint, so the two sides would match.
- A replaced or patched rudrm-agent.exe is detected, and the device service can refuse to sign for it.
- A signed binary can be allow-listed through WDAC or AppLocker, and unsigned lookalikes can be blocked.
- The MSI installs without "unknown publisher" warnings, so Intune or GPO deployment is realistic.

What it doesn't change: A local admin recipient can still tamper with the machine. Signing only holds up when paired with measured boot and WDAC, which is where the two features meet.

Net effect

Together they turn "the device and agent are probably genuine" into something the server can verify. That makes Tier E's claims narrower and more honest, and it matters most for an enterprise buyer comparing RUDRM with vendors that have hardware-backed attestation. Neither feature adds new content protection by itself.

Signing is the cheaper one: it needs a certificate and a few verification calls. TPM attestation is a larger piece of work, because it needs vendor EK chain handling and a quote verifier on the server.

```

---

### Extension enrollment info

Microsoft assigned the extension ID haladcckmbghcakifkgfmkkldpfpjbei. I built a customer installer that uses it as the Edge extension ID: deploy/msi/out/rudrm-1.0.0.msi. I haven't installed it, and I haven't committed anything since the last commit. It passed check-msi.ps1.

What the 1.0.0 installer does:

- Native host: com.rudrm.agent.json allows only chrome-extension://haladcckmbghcakifkgfmkkldpfpjbei/.
- Policy: with Tier E and browser-policy writing on, it writes the Edge server policy under that ID and adds it to ExtensionInstallForcelist.
- Dev extension: it doesn't include the unpacked extension or the dev ID. Your dev copy, with jhkem…, won't work with this installer.
- Chrome: there's no Chrome ID yet, so it writes no Chrome extension policy.

The force-install only works once the listing is published. Until then Edge can't fetch the extension from the store URL. The installer's -EdgeExtensionId option writes that entry, so installs made before publication will pick the extension up automatically once the listing goes live. Policy refreshes about every 90 minutes, or you can use Reload policies on edge://policy.

To test the store copy before it's public: you can't load it unpacked. The ID's public key is for the store build, and a force-install entry also blocks loading an unpacked copy. Use the dev installer (0.9.7) for testing until publication.

Run the 1.0.0 installer with SERVER=https://drm.local:8443. The server policy value has to match the page's origin exactly, port included.

Extension status
RUDRM Tier E Helper Version 0.1.0
Live

Update

Unpublish
RUDRM Tier E Helper Extension logo
Category Productivity
Visibility Hidden
Languages English (United States)
Extension identity
You can share the direct link and Store ID to help customers find your app in the Store:

URL
https://microsoftedge.microsoft.com/addons/detail/haladcckmbghcakifkgfmkkldpfpjbei
Store ID
0RDCKBQGJWH7
CRX ID
haladcckmbghcakifkgfmkkldpfpjbei
Public key
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzBaTF+HrKorZsktbldSU JUbFQNbuFcfYlNcODwJtB4q5MY9bCMUh0OeIUSSb0FTa263IEeDjuBwD5JsBJNrA iVZ9PYty8x3EbslF3tKlRF68TgGK6vObGzv6NtS/EE2DMm28BXP7pF8WWZyV6hlU lrLjsVfnYvIEr5+LESWLeUiSxDkG2XcVRz6BSjID4f+xH31b2bL+rfizoW99sFs2 /qe7abV10Fjgn3OXNSZyjniwCfU1S7/Qakx7EkkdP+JlNqYh0he77vSxXvYQMzxa 1UilmqpITe+e0gq5eeNUwIUyAIpDS6UWR0h4gOyQo8drbERjswrshC6a1dyEmLDC OQIDAQAB
Product ID
73eda842-69a4-4657-9cd9-2a2a06841add

---

which skill generated the @docs\threat-model.md?
Read docs\threat-model.md (180 lines)

I can't tell from the file. docs/threat-model.md has no skill header, no generator note and no "generated by" line. It describes itself as the "Milestone 9 review, started 2026-12-08".

CLAUDE.md calls it the milestone 9 review and doesn't mention a skill either. The findings are numbered T-01 to T-28, each with a fix and a regression test in tests/api/p9-hardening.test.ts. That looks like hand-written work, updated across many sessions, not the output of one skill run.

The two security skills available here (security-auditor and security-review) don't fit. security-auditor persists its results to SECURITY_FINDINGS.md, which isn't this file.

I can check git log for the file's first commit and its message if you want. That might show how it was created.

brand-voice:brand-voice-enforcement locked by plugin · claude.ai sync · ~240 tokens
✔ brand-voice:discover-brand locked by plugin · claude.ai sync · ~180 tokens
✔ brand-voice:guideline-generation locked by plugin · claude.ai sync · ~200 tokens
❯ ✔ built-in-browser claude.ai sync · ~280 tokens
✔ design:accessibility-review locked by plugin · claude.ai sync · ~100 tokens
✔ design:design-critique locked by plugin · claude.ai sync · ~100 tokens
✔ design:design-handoff locked by plugin · claude.ai sync · ~90 tokens
✔ design:design-system locked by plugin · claude.ai sync · ~100 tokens
✔ design:research-synthesis locked by plugin · claude.ai sync · ~100 tokens
✔ design:user-research locked by plugin · claude.ai sync · ~90 tokens
✔ design:ux-copy locked by plugin · claude.ai sync · ~100 tokens

     claude-md-management:claude-md-improver            locked by

~~ competitor-profiling project · ~150 tokens~~
✔ competitors project · ~110 tokens
✔ content-strategy project · ~110 tokens

     product-marketing

~~ security-auditor user · ~100 tokens~~
✔ system-analysis locked by author · user-only · user · ~40 tokens

`/security-auditor`

Not covered:

- The rest of agent/src, the Office add-ins, deploy/policy and the PKI scripts were not reviewed.
- trivy's vulnerability scanner crashed on site/.vitepress/cache, so only its secret and misconfiguration scanners ran, and site/ was skipped.
- The previous audit's full read of server/server/\*\* was not repeated.

I haven't changed any code. Do you want me to make the Dockerfile non-root and upgrade drizzle-orm?

---

❯ /security-audit

I'll run the skill's read-only planner first, so you can see the cost and the questions before I start any agents.

Ran 1 shell command

A full audit of RUDRM is large, so I haven't started any agents. The planner is read-only and found 77 units across 514 files. It used the threat model at site/security/threat-model.md.

Plan, in order

1. Unit review plus second check: 84 agents, about 1.5 h.
2. Cross-unit pass, round 1: 5 agents, plus 1 for checking its new findings.
3. Dependency check: 10 agents, plus 1 for checking.
4. Cross-unit pass, round 2 with context: 5 agents, plus 1 for checking.
5. Lifecycle pass (sessions, tokens, grants, leases): 18 agents, plus 1 for checking.
6. Dependency parsers (sharp, parse5): 2 agents, plus 1 for checking.
7. Variant search: up to 10 agents, plus 1 for checking.
8. Chain step: 1 agent if two or more primitives turn up.
9. Final report.

Total: about 141 agents, 4 at a time, for about 2.6 h at medium effort.

Caveats

- Source only: no code runs, so nothing is confirmed by reproduction.
- No container detected: the skill recommends a disposable container or VM, because the agents read the repo and can run commands as you. You can continue on the host if you choose.
- Skipped files: the planner skipped 14 generated files and 27 large data files, so those aren't reviewed.
- No history lens: no commit is named as a security fix, so the history lens won't run.
- Uncommitted changes: SECURITY_FINDINGS.md is already modified in your working tree. The audit writes to a separate output directory, so I won't touch it.

Questions for you

1. Scope: do you want the full audit (about 141 agents), or a cheaper subset?
   - Unit review plus second check only: 84 agents.
   - Plus the lifecycle pass: adds 19 agents. It fits RUDRM best, because it covers licenses, leases and attestation nonces.
2. Network: may the dependency check send public package names and versions to OSV and the public registries?
3. Dependency source: may round 2 fetch the source of up to 5 recommended dependencies, such as iron-webcrypto and dompurify, and the parser step up to 3 (sharp, parse5)? These are registry archives with no install scripts.
4. Trusted systems: do any other repositories issue tokens or headers this code trusts? The proxy and OpenBao/KMS configs are already in this repo.
5. Second pass: do you want a second unit pass (about 26 more agents)? I'd skip it unless you want maximum coverage.

My recommendation is the unit review plus second check, round 1 of the cross-unit pass, and the lifecycle pass. Add the dependency steps if you approve the network access. Which option do you want?

```

```
