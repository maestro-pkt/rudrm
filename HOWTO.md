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
