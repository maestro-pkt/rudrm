## add a new pki user

```
PS S:\DRM> .\pki\user-pki.ps1 add goober@pq-drm.test
issued goober@pq-drm.test
serial 1013
sha-256 DBAC8AC653EBF344D40E223AEFA1733835F8583131B77CCE8916BE11A87DD408
expires Mar 13 22:06:54 2029 GMT
certificate pki/out/classical/users/goober@pq-drm.test.crt (enrollthis in the console)
bundle pki/out/classical/users/goober@pq-drm.test.p12 (give this to the person)
password qIm1VXpm9xsb9dGYsZkk
Send the password separately from the .p12. Nothing has been imported anywhere.
```

```
db:seed is only for the sample identities (alice, bob, …) and leaves the certs table mapped by fingerprint. An ad-hoc person goes through the admin console instead:
1. Admin → People → Add person… creates the account (POST /api/admin/users, server/server/api/admin/users/index.post.ts:27) and shows a pkiCommand.
2. Run .\pki\user-pki.ps1 add <email> on the CA machine.
3. In the Enroll a certificate dialog (or the row's Enroll certificate…) upload the resulting .crt . That calls POST /api/admin/users/:id/certs (server/server/api/admin/users/id/certs.post.ts:15), which validates it via checkUserCertificate() and inserts the certs row.
Full steps are in site/configure/people.md.

```

## To start the agent for alice (PowerShell, with the server running; its container was up when I checked):

```
cd S:\DRM\agent
cargo run -- pipe-server --config target\release\rudrm-agent-config.json --user alice@rudrm.test --tray
```

It should print listening on \\.\pipe\rudrm-agent.<you> and then acting for alice@rudrm.test. Stop it with Ctrl+C or Quit on the tray icon. --user locks it to alice, so the tray menu can't switch users.

That starts the background server that Word and PowerPoint talk to. For them to accept an agent run from the source tree, you need a Debug build of the add-in and this registry value, which isn't set on this machine:

```
New-ItemProperty HKCU:\Software\RUDRM -Force -Name TestAgentPath -Value S:\DRM\agent\target\debug\rudrm-agent.exe
```

If you meant the protected viewer window instead:

```
cargo run -- viewer --content <content-id> --user alice@rudrm.test --config target\release\rudrm-agent-config.json
```

To build and test, from S:\DRM\agent:

```
cargo build
cargo test
```

## since we are using mTLS, why isn't that enough for Tier E? Why do we need a device key too?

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

## Manually re-register a device to the server

To send a fresh join request (the service posts automatically — there is no manual join command; a restart makes it ask immediately instead of within 5 minutes):

1. Open an elevated PowerShell, delete the orphaned seed so fresh TPM keys and a new device identity are created:

```powershell
Stop-Service RudrmDevice
Remove-Item C:\ProgramData\RUDRM\device\seed.sealed -Force
Remove-Item C:\ProgramData\RUDRM\enrollment.json, C:\ProgramData\RUDRM\enrolment.json -Force -ErrorAction SilentlyContinue
Start-Service RudrmDevice
Get-Content C:\ProgramData\RUDRM\enrollment.json   # expect status "pending" + a code
```

2. Approve that code under Admin → Devices on the server. If it still errors, the detail is in C:\ProgramData\RUDRM\device\service.log.

## Why does RUDRM require a TPM?

In RUDRM the TPM is what makes a “device” a physical machine instead of a copyable file — but only the parts the server actually checks count. There are three separate uses, and they’re often conflated:

1. The device keys can’t be copied off the machine (always, when the agent enrolls via TPM)

- Finding (T-15) this fixes: with a PEM file, “copying the file copies the device” — anyone with the file can attest as that machine from anywhere (site/security/threat-model.md:80).
- The agent creates two non-exportable TPM keys via PCP: an ECDSA P-256 signing key, and an RSA-2048 key that seals the ML-DSA seed, because a TPM can’t hold an ML-DSA key itself (agent/src/tpm.rs:1-4, agent/src/enroll.rs:141-142). Only the SYSTEM service RudrmDevice can unseal/sign, and only for the installed viewer/pipe-server.
- Every device-authenticated request (Tier E attest/lease, clip redeem/lease) then needs both signatures: ML-DSA (PQ half) + TPM ECDSA over the same nonce\npurpose (server/server/utils/device-auth.ts:224-232). DEVICE_REQUIRE_TPM=1 refuses devices with no TPM key at all.
- Value: exfiltrating/cloning a device identity now requires the physical TPM (or compromising the SYSTEM service on that machine), not copying a file over a share/backup. Retiring the device actually retires the identity.

2. The server can prove the key really is in a genuine TPM (only when DEVICE_ATTESTATION is on)

- Before this, the server accepted any P-256 public key as a “TPM key” — software could fake it (site/history/tpm-attestation-design.md:5-9).
- At enrollment the agent proves possession via MakeCredential to the TPM endorsement key, and TPM2_Certify shows the signing key is restricted/fixedTPM/fixedParent inside a TPM whose EK certificate chains to a maker root in DEVICE_EK_CA_DIR with the TCG purpose OID (server/server/utils/attestation.ts:106-166). Result is stored as devices.hardware = verified|unverified|exempt.
- This is also why “TPM present/verified” locally can differ from the Admin → Devices queue: the MSI/agent can see a TPM exists, but the server only marks verified after the EK chain checks pass. With an empty EK CA dir, nothing verifies.

3. The server can check how the machine booted (only under DEVICE_ATTESTATION=require)

- Every request carries a TPM2_Quote over PCRs 0,2,4,7,11–14, bound to that request’s nonce+purpose so it can’t be replayed (device-auth.ts:143-162,236-244). The server replays the TCG boot log to the quoted digest and enforces: Secure Boot on, Windows-authorized boot manager, no kernel/boot debugging, no test-signing, code integrity on (server/server/utils/boot-log.ts:187-245).
- authenticateDevice is the single gate, so attest, Tier E leases, and clip routes all get it (device-auth.ts:196-198). Modes: off (default) = nothing checked, report = record only, require = unverified or bad-boot devices refused (admin exempt excepted).
  Posture delta: Tier E and Office clipping move from “possession of a copyable software key” to “this specific TPM, on this machine, booted with these settings, signing this exact request.” That’s what justifies giving Tier E the longer lease / capture-protected viewer / clip rights that Tier D doesn’t get.
  What it does not buy (honest limits):
- The ML-DSA key is still software — only its seed is sealed; the unsealed seed lives in the service’s memory. TPM evidence is classical RSA/ECDSA, not PQ (tpm-attestation-design.md:14-16).
- A boot quote proves how it started, not what ran since: later malware, a vulnerable signed driver, or the signed-in user’s own root CA/proxy (T-20) are unaffected.
- It stops cloning a device, not misuse on the device: an enrolled person on an enrolled machine can still view/clip within their rights, and a phone camera / kernel capture tool remains out of scope.
- Default is off, so out of the box the server gets (1) but cannot distinguish (2)/(3) — a software key still works unless DEVICE_REQUIRE_TPM=1. VMs without a maker EK cert, ECC-only EKs, and PCs whose boot manager isn’t Windows-authorized will fail require until an admin exempts them (audited, site/configure/devices.md:65-76).
  Rollout implication: report first across the fleet, populate DEVICE_EK_CA_DIR, then require.
