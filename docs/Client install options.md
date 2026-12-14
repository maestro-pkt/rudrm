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
Admin needed?: No, except the device enrolment, which is an admin task on the server side.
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

2. There's no way to enrol a device except the seed script. device-01 is created by db:seed, and the console has no "enrol a device" page or route. Before any new person's machine can do clips or Tier E, the server needs that, next to Enrol certificate…, plus a script like user-pki.ps1 to issue the device certificate. This is the biggest missing piece.

3. The browser extension can't be installed silently without admin. Chrome and Edge only install extensions from their stores or by policy, and policy needs admin or device management. The options are to publish the extension to the Edge Add-ons store and Chrome Web Store (then a per-user install is one click), or for the person to load it in developer mode, which is fine for testing but not for real use.

An honest limit

A per-user install is fine for Tier D and Office clips. For Tier E it's weaker than the design assumes: a non-admin person owns the agent's files and settings and could replace or alter them, and the server can't tell, since there's no TPM attestation. Tier E's guarantees rest on a managed machine with the per-machine MSI. If we build the per-user installer, I'd document it as "Office clips plus Tier D", and keep Tier E for managed installs or label it as reduced assurance.

If you want this, I'd do it in this order:

1. Device enrolment: a console page, a server route with Vitest tests, and a script to issue the device certificate.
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
- Device enrolment already exists. There's rudrm-agent enroll, device-pki.sh and POST /api/admin/devices. It's just manual, with no console page.

┌─────────────┬──────────────────────────────────────────────────────────────────────┐
│ Choice │ Installs │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ A: Tier D │ The RUDRM root CA, plus a helper to import your .p12 │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ B: + Office │ A, plus the agent, device service and add-ins, then device enrolment │
├─────────────┼──────────────────────────────────────────────────────────────────────┤
│ C: + Tier E │ B, plus the browser-to-viewer link │
└─────────────┴──────────────────────────────────────────────────────────────────────┘

The .p12 has to be imported at the person's first sign-in, not by the installer, which may run as SYSTEM or another admin.

1. JSON settings

Yes, with no agent change. It already reads rudrm-agent-config.json next to the exe, which only admins can edit under Program Files. Registry and Group Policy values override it.

2. Enrolment across a fleet

Today each machine needs files copied off, a certificate issued and an API call, which won't work for hundreds. I'd make it automatic:

1. IT deploys the MSI with a short-lived enrolment token that has a maximum use count.
2. The device service creates its keys in the TPM and sends the public halves to the server.
3. The request is approved by rule (for example, the machine name is on an imported inventory list) or waits in a console queue for bulk approval.
4. A separate issuer, with its CA key in OpenBao or a KMS, signs the certificate. The web server still holds no CA key.
5. The service renews it before expiry. The console handles retiring and re-imaged machines.

Two things to settle:

- Fake TPMs: the server can't currently tell that a key really came from a TPM. Self-enrolment needs TPM attestation, or anyone with a token could enrol a software key.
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

1. The company's machine certificate (my pick). Most managed fleets can already give each PC a certificate through Intune or AD CS. The device service signs its enrolment request with it, and the server checks it against your company CA.

- For: no shared secret, no approval clicks, and only managed machines qualify.
- Against: each customer needs machine certificates in place and has to tell the server which CA to trust.

2. Enrolment token. IT puts a short-lived, limited-use token in the MSI command line.

- For: works with any deployment tool and no company CA.
- Against: anyone who reads the token can enrol their own machine until it expires or is used up.

3. Approval queue. Machines send requests, and an admin bulk-approves them against an inventory list.

- For: simplest to build, with no secret to leak.
- Against: someone has to keep approving, and a machine name is easy to fake.

All three need the same new certificate issuer. None proves the key is really in a TPM, so I'd treat TPM attestation as a later, separate step.

This is a project in two parts, and I'd do them in this order:

1. Fleet enrolment, including renewal, retiring machines and shared PCs.
2. The installer, with the rudrm:// link replacing the extension. Say if you'd rather keep the extension.

Which enrolment method do you want? If some customers won't have machine certificates, I'd build 1 first and add 3 as the fallback.

Me:
Use the machine certificate, with the approval queue as fallback. Some users will have admin privileges and can run the installer themselves, so that must be supported too. We should probably still support the extension.

Claude:
Noted: machine certificate first, approval queue as fallback, admin self-install supported, and the extension stays.

My calls for the last two, which you can change:

- Self-install: running the MSI shows the A/B/C choice and asks for the server address if IT hasn't supplied it. A PC without a company machine certificate goes into the approval queue.
- Extension: published to both stores. IT force-installs it by policy, and for self-installs the MSI offers it for the user to accept in the browser. The installer also tells it your server address, since that can't be built into one store package.

One thing changes the enrolment design. A machine certificate identifies a PC, not a person, and IT's silent install may happen before anyone signs in. Today every device belongs to one person, and Tier E only works for that owner.

Who should be able to use an enrolled PC?

- Any enrolled person (my pick). They still need their own certificate, and the content must be addressed to them. Shared PCs, hot-desking and reassigned laptops just work, and Office clips already behave this way. You lose the guarantee that someone's certificate only works for Tier E on their own PC, so a copied certificate could be used on any company PC.
- Assigned people only. An admin, or an inventory import, lists who may use each PC. It's tighter, but IT has to keep that list current.Any

Me:
Any enrolled person
