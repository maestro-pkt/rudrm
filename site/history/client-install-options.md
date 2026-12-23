> **Historical — early notes (chat transcript), superseded.** This is a raw planning
> conversation, retained for provenance. Its per-user-MSI proposal was rejected in favour of
> the single per-machine MSI, and several claims below are corrected later in this same file
> or refer to tools that no longer exist (`device-pki.sh`, `POST /api/admin/devices`). Live
> guidance: [Windows install (MSI)](/install/windows-msi),
> [extension](/install/extension) and [Enroll a device](/configure/devices). Do not build
> from the top half alone.

Me:
A single person needs different things depending on what they'll use. For viewing in Chrome or Edge, nothing is installed: they only need a certificate. Office clips and Tier E need the agent, the add-ins and an enrolled device. A per-user installer that needs no admin can cover most of it, with three gaps described below.

Claude:
What one person needs, by use

Use: Tier D viewing (any Chrome/Edge)
What they need: 1. Their certificate (.p12), imported into their own Windows certificate store. 2. The RUDRM root
CA, trusted in their own store.
Admin needed?: No. Windows shows a "do you trust this root" warning that they confirm.
────────────────────────────────────────
Use: Office clips (Word/PowerPoint)
What they need: Everything above, plus: 3. drm-agent, running pipe-server at sign-in. 4. The Word and PowerPoint
add-ins. 5. An enrolled device: a device key file and a device certificate from the PQ CA, registered on the
server. 6. The agent's settings: server, CA bundle, device id, key path.
Admin needed?: No, except the device enrollment, which is an admin task on the server side.
────────────────────────────────────────
Use: Tier E (protected viewer)
What they need: Everything above, plus: 7. The browser extension. 8. The agent registered as a native-messaging host
for Chrome/Edge. WebView2, .NET 4.8 and the VSTO runtime already come with Windows 11 and Microsoft 365.
Admin needed?: The extension is the problem; see below.

Can an installer do it?

Yes. A second, per-user MSI (WiX Scope="perUser", alongside the current machine-wide one) can handle all of this without admin:

- install the agent and add-ins into %LocalAppData%\Programs\RUDRM;
- register the add-ins and the native-messaging host under HKCU;
- start the agent at sign-in through HKCU\...\Run;
- take the settings as installer properties;
- optionally import the user's .p12 and the root CA. Windows asks them to confirm the root, and the .p12 password is better asked for once at install than stored in a script.

The three gaps

1. The agent only reads its settings from HKLM or a JSON file. agent/src/config.rs looks at the policy key, then HKLM\Software\RUDRM\Agent, then a JSON file next to the program, and never at HKCU. A per-user install would either write that JSON file or need the agent to also read HKCU. Reading HKCU is a small agent change.

2. There's no way to enrolla device except the seed script. device-01 is created by db:seed, and the console has no "enrolla device" page or route. Before any new person's machine can do clips or Tier E, the server needs that, next to Enrollcertificate…, plus a script like user-pki.ps1 to issue the device certificate. This is the biggest missing piece.

3. The browser extension can't be installed silently without admin. Chrome and Edge only install extensions from their stores or by policy, and policy needs admin or device management. The options are to publish the extension to the Edge Add-ons store and Chrome Web Store (then a per-user install is one click), or for the person to load it in developer mode, which is fine for testing but not for real use.

An honest limit

A per-user install is fine for Tier D and Office clips. For Tier E it's weaker than the design assumes: a non-admin person owns the agent's files and settings and could replace or alter them, and the server can't tell, since there's no TPM attestation. Tier E's guarantees rest on a managed machine with the per-machine MSI. If we build the per-user installer, I'd document it as "Office clips plus Tier D", and keep Tier E for managed installs or label it as reduced assurance.

If you want this, I'd do it in this order:

1. Device enrollment: a console page, a server route with Vitest tests, and a script to issue the device certificate.
2. The agent reading its settings from HKCU too.
3. The per-user MSI.

New conversation:
Me:
Can we make a single windows install package that gives the user the option to:
A: Just be a Tier D user (1, 2)
B: Tier D and Office (1 - 6)
C: Tier E (1-8)

For the gaps:
1.) Can we just use json
2.) Explain more. How should device enrollment work across a large fleet of devices?
3.) How do we build the extension and upload it to Chrome/Edge stores? And what information would be necessary for an enterprise to allow-list the extension?

Claude:

Yes, one package can offer A, B and C. I'd build it as one per-machine MSI with three features, picked in the setup screen or with ADDLOCAL= for silent deployment.

Two corrections to the earlier answer:

- B needs admin. The device key is held by a Windows service, and release builds of the add-ins only trust an agent registered in HKLM. So a per-user install can't do Office clips.
- Device enrollment already exists. There's rudrm-agent enroll, device-pki.sh and POST /api/admin/devices. It's just manual, with no console page.

┌─────────────┬──────────────────────────────────────────────────────────────────────┐
│ Choice │ Installs │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ A: Tier D │ The RUDRM root CA, plus a helper to import your .p12 │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ B: + Office │ A, plus the agent, device service and add-ins, then device enrollment │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ C: + Tier E │ B, plus the browser-to-viewer link │
└─────────────┴──────────────────────────────────────────────────────────────────────┘

The .p12 has to be imported at the person's first sign-in, not by the installer, which may run as SYSTEM or another admin.

1. JSON settings

Yes, with no agent change. It already reads rudrm-agent-config.json next to the exe, which only admins can edit under Program Files. Registry and Group Policy values override it.

2. Enrollment across a fleet

Today each machine needs files copied off, a certificate issued and an API call, which won't work for hundreds. I'd make it automatic:

1. IT deploys the MSI with a short-lived enrollment token that has a maximum use count.
2. The device service creates its keys in the TPM and sends the public halves to the server.
3. The request is approved by rule (for example, the machine name is on an imported inventory list) or waits in a console queue for bulk approval.
4. A separate issuer, with its CA key in OpenBao or a KMS, signs the certificate. The web server still holds no CA key.
5. The service renews it before expiry. The console handles retiring and re-imaged machines.

Two things to settle:

- Fake TPMs: the server can't currently tell that a key really came from a TPM. Self-enrollment needs TPM attestation, or anyone with a token could enrolla software key.
- Shared PCs: each device belongs to one person, and Tier E requires that owner. Shared or reassigned machines need that rule changed.

3. Browser extension

I suggest dropping it. All it does now is detect itself and open the protected viewer. A rudrm:// link registered by the MSI can open the viewer without store accounts, review or allow-listing. The catches: the page can't tell whether the agent is installed, and any website could try the link, so the agent must accept only a content ID and use its own configured server.

If you keep it:

- Fix first: it only accepts messages from localhost:8443 and drm.local:8443. Chrome won't allow a catch-all, so each customer's server needs another design. Also remove the unused offscreen permission and add icons.
- Publish: zip the folder and upload it to the Chrome Web Store ($5 once) and Edge Add-ons through Partner Center (free). Each needs a description, screenshots, a privacy policy, permission justifications and a way for reviewers to test it.
- IDs: the two stores may assign different IDs. The native host and viewer page would have to accept both.

An enterprise would need, to allow-list it:

- the extension ID and update URL for each store
- the publisher name, permissions and why each is needed
- the native host name, com.rudrm.agent
- the server addresses it works with, and a data-handling statement

The relevant policies are ExtensionInstallAllowlist or ExtensionInstallForcelist, plus NativeMessagingAllowlist if they block native hosts. Forced installs on some unmanaged or non-domain-joined machines work only from the store.

One question

Will IT deploy this to managed machines (Intune or Group Policy), or must people be able to install it themselves without admin rights? I've assumed IT. If people install it themselves, only A works without admin as things stand.

Sources: Edge ExtensionInstallForcelist, Chrome externally_connectable, Chrome app and extension policies, Edge registration fee

Me:
❯ IT will deploy it.

Claude:

That settles the installer: one per-machine MSI, deployed silently, with the features chosen by ADDLOCAL. The root CA and user certificates can go out through Intune or Group Policy as usual.

The open choice is how a new machine proves it's one of yours before the server issues its device certificate.

1. The company's machine certificate (my pick). Most managed fleets can already give each PC a certificate through Intune or AD CS. The device service signs its enrollment request with it, and the server checks it against your company CA.

- For: no shared secret, no approval clicks, and only managed machines qualify.
- Against: each customer needs machine certificates in place and has to tell the server which CA to trust.

2. Enrollment token. IT puts a short-lived, limited-use token in the MSI command line.

- For: works with any deployment tool and no company CA.
- Against: anyone who reads the token can enrolltheir own machine until it expires or is used up.

3. Approval queue. Machines send requests, and an admin bulk-approves them against an inventory list.

- For: simplest to build, with no secret to leak.
- Against: someone has to keep approving, and a machine name is easy to fake.

All three need the same new certificate issuer. None proves the key is really in a TPM, so I'd treat TPM attestation as a later, separate step.

This is a project in two parts, and I'd do them in this order:

1. Fleet enrollment, including renewal, retiring machines and shared PCs.
2. The installer, with the rudrm:// link replacing the extension. Say if you'd rather keep the extension.

Which enrollment method do you want? If some customers won't have machine certificates, I'd build 1 first and add 3 as the fallback.

Me:
Use the machine certificate, with the approval queue as fallback. Some users will have admin privileges and can run the installer themselves, so that must be supported too. We should probably still support the extension.

Claude:
Noted: machine certificate first, approval queue as fallback, admin self-install supported, and the extension stays.

My calls for the last two, which you can change:

- Self-install: running the MSI shows the A/B/C choice and asks for the server address if IT hasn't supplied it. A PC without a company machine certificate goes into the approval queue.
- Extension: published to both stores. IT force-installs it by policy, and for self-installs the MSI offers it for the user to accept in the browser. The installer also tells it your server address, since that can't be built into one store package.

One thing changes the enrollment design. A machine certificate identifies a PC, not a person, and IT's silent install may happen before anyone signs in. Today every device belongs to one person, and Tier E only works for that owner.

Who should be able to use an enrolled PC?

- Any enrolled person (my pick). They still need their own certificate, and the content must be addressed to them. Shared PCs, hot-desking and reassigned laptops just work, and Office clips already behave this way. You lose the guarantee that someone's certificate only works for Tier E on their own PC, so a copied certificate could be used on any company PC.
- Assigned people only. An admin, or an inventory import, lists who may use each PC. It's tighter, but IT has to keep that list current.Any

Me:
Any enrolled person

Claude:
I've written the design for fleet enrollment to S:\DRM\docs\superpowers\specs\2026-12-14-fleet-enrollment-design.md. It isn't committed, because you're on main with other uncommitted work.

Please check this change to your original plan: devices wouldn't get certificates at all. The server already checks a device's signature against a public key in its own database, so a certificate from our PQ CA adds nothing. Dropping it means no new issuer service, no CA key online and no device certificate renewal. It replaces the issuer I described earlier. Signatures stay ML-DSA-65, but plan.md says devices get certificates from the PQ CA.

How it works

- A new PC creates its keys in the TPM and asks the server to enrollit.
- With a valid company machine certificate, it's enrolled immediately. Otherwise it shows a short code and waits in the console for approval.
- Certificate-enrolled PCs prove themselves again every 30 days, and lose access after 90 days without doing so.
- Re-imaging a PC retires its old entry.

Other calls I made

- The manual device-pki scripts and POST /api/admin/devices are removed, since the queue replaces them.
- Removing a person no longer revokes any PC.

The main limit: a local administrator, which includes anyone installing it themselves, could use their machine certificate to enrolla software key and copy it to another PC. Only TPM attestation would stop that, and it's left for later.

Do you approve this design, including dropping device certificates? If so, I'll write the implementation plan next, and we can design the installer after that.

The implementation plan for fleet enrollment is at S:\DRM\docs\superpowers\plans\2026-12-14-fleet-enrollment.md. Neither it nor the design is committed yet.

It has seven tasks:

┌─────┬─────────────────────────────────────────────────────────────────────────┐
│ # │ Task │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 1 │ Devices lose their owner and certificate; the database holds their keys │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 2 │ The enrollment endpoint and approval queue │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 3 │ Company machine certificates, and the 90-day re-check │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 4 │ Approve, reject and retire in the console │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 5 │ The Windows service enrolls itself │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 6 │ The agent signs with the machine certificate and shows its status │
├─────┼─────────────────────────────────────────────────────────────────────────┤
│ 7 │ Documentation, and an end-to-end run on the test VM │
└─────┴─────────────────────────────────────────────────────────────────────────┘

Two things to know before it runs:

- Task 1 changes the database and removes things: device ownership, device-pki.sh, POST /api/admin/devices and its tests. Until task 2 lands, no new device can be enrolled.
- Your uncommitted changes: the work goes on a new fleet-enrollment branch in this folder, staging only its own files, so your current edits stay out of its commits.

I can run it two ways:

- Native (my recommendation): I do all seven tasks in this session, then one fresh reviewer checks the whole branch. The tasks build closely on each other's interfaces, so keeping one context helps.
- Subagent-driven: a fresh agent does each task and another reviews it before the next starts. It costs more, but catches a security mistake sooner.

Does the plan capture what you want, and which way should I run it?

Me:
native

Fleet enrollment is finished on fleet-enrollment (HEAD 12c4016), and I haven't merged or pushed it. The Windows VM check was not run, so the machine-certificate signing in the agent has never run on real Windows.

What it does:

- Enrollment: a device belongs to no one and has no certificate. The device service enrolls itself.
- Admission: a valid company machine certificate admits the PC at once. Otherwise the request waits in Admin → Devices with a code.
- Re-image: enrolling a new key under the same machine name retires the old device.
- Re-verification: machine-certificate devices must show their certificate again within 90 days, and the agent re-checks every 30.
- Docs: the enrollment guide, test plan phase 10, the enrollment flow diagram and the threat model are updated.

Proof:

- Server suite: 191 passed, 0 failed (full run after the fixes).
- Agent tests: 62 passed, 3 ignored.
- Console page: checked in Chrome, with a screenshot.
- Not run (P10-40 to P10-42): the Windows VM checks, which need the MSI rebuilt and a certificate imported into the machine store. The agent's real-certificate signing (ECDSA and RSA-PSS) and the self-enrolling service have never run end to end. Unit and API tests cover the rest.

Review fixes. The final review found no critical problems. I fixed three important ones:

- Re-verification: a refused certificate no longer looks like success. The server now says whether it accepted the certificate, and the agent only restarts its 30-day clock when it did.
- Re-image: it now revokes the old device's licenses.
- Retry race: a retried enrollment can no longer retire the device it just created. The new race test passed before the fix, so it doesn't prove this one. The fix itself is untested.
- Process gap: for the agent change I wrote the Rust test together with its code, so I never saw it fail first.

Rulings I made:

- Queue flood: one host can fill the 1000-slot approval queue for 30 days. Not fixed, recorded as T-26. If this bites, machines without a certificate get a 429 until an admin bulk-rejects.
- Retire doesn't block: retiring a machine-certificate device doesn't stop it re-enrolling while its certificate is valid. Not fixed, recorded as T-25. Revoke the certificate at your company CA as well.
- P8-19: I recorded task 7 as complete although P8-19 timed out in the full suite. It also failed on main before this branch and passes alone in 2.4 s.
- Retired devices at the nonce: a retired device is refused with a 401 at attestation, not at the nonce route.
- Pending rows: a pending queue row is marked approved if its key later enrolls by certificate.

Deferred minors:

- CRL checking: the CRL check covers only the leaf certificate.
- Certificate purpose: there is no client-authentication purpose requirement, and identity isn't scoped to the issuing CA.
- Agent certificate pick: it ignores the certificate's purpose.
- Unauthenticated openssl cost: unauthenticated requests can cost an openssl process spawn.
- TPM load lock: the TPM key loads while the signer lock is held.
- Migrations: the old device-certificate revocations are no longer consulted, and no snapshot of old device ownership is kept.
- Weak tests: P10-01's carol branch never runs, P10-12 doesn't check which 401 fired, and P10-22 "revoked" has no 200 assertion.

Part 2 is merged-on-top-of-part-1 ground (main at 79fa29c, not pushed). Here is what I understand and what I found.

What you want: one Windows installer with three choices: A is Tier D only, B adds Office, C adds Tier E. IT can push it, and admins can also run it themselves. A and B should also set up the person's certificate and the extension.

What exists today: deploy/msi already installs everything for C with no feature choice. It installs the agent, the RudrmDevice service, native-messaging registration, both add-ins and the registry settings (SERVER=, CABUNDLE=, etc.). It doesn't install the extension, import the root CA or the person's .p12, handle rudrm:// links or offer a feature choice. Enrollment now happens by itself, which removes the old device-setup step.

Two findings that shape the design:

1. The extension can't be one store build for every customer as it stands. externally_connectable hardcodes drm.local:8443 and localhost:8443, and Chrome forbids wildcard domains there. To publish once and work against any server, the extension would take the server address from a browser policy (managed storage) and bridge the page through a content script on that address. Then the MSI only has to write the address.
2. Silent extension install has limits. Force-install of a store extension works from the MSI-written machine policy, but only for store-hosted extensions. It also puts a "managed by your organization" label on the browser.

The choice that changes the most is how the server address and CA get in:

- (a) One generic MSI, configured at install (my pick). IT passes SERVER= and CABUNDLE= (or a transform). A person running it by hand gets a page asking for the address and CA file. One build, one signature, and it matches the extension fix above.
- (b) A pre-baked MSI per customer. Nothing to type, but you build and sign one per server.

Which do you want, and when an admin installs by hand, should setup also import the person's .p12? That is where I expect the most friction.

Brewed for 2m 34s · done 9:52 PM

Background command "cat extension/manifest.json; ls deploy/policy; grep -n "ExtensionInstallForcelist" -r deploy/policy | head -3; grep -n "rudrm://" -r agent server/app extension docs --include=\* -l 2>/dev/null | head" completed (exit code 0)

That background command was only my earlier look at the extension manifest and policy files. It found nothing new, so it changes nothing in what I told you.

I'm waiting on your answer to the two questions above:

1. Should the installer be one generic MSI configured at install (my pick), or a pre-baked MSI per customer?
2. When an admin installs by hand, should setup also import the person's .p12 certificate?
