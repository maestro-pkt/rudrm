# Enroll a device

Installing the agent on a PC (the MSI, [Windows install guide](/install/windows-msi)) comes first.

A device belongs to no one. Any enrolled person can use any enrolled device, and is proven by
their own certificate; the device is proven by its key. The machine needs the RUDRM MSI, and
should have a TPM 2.0. **Nobody runs a command on the machine.** The device service makes the key, in the TPM if there is one, the
first time it starts, asks the server to enroll it, and keeps asking until it is admitted. The
tray menu shows where it stands ("Device: Enrolled", "Waiting for approval. Code: AB12-CD34-EF56").

There are three ways in:

1. **A verified TPM (nobody approves).** With TPM checking on (`DEVICE_ATTESTATION` set to `report`
   or `require`), a PC whose TPM 2.0 is proven genuine is admitted at once. You don't need machine
   certificates for this, only the TPM makers' certificates on the server
   ([Hardware checks](#hardware-checks-tpm-attestation)). A re-imaged PC replaces its old entry,
   because it is the same TPM.

   **This proves a real PC, not one of yours.** Any PC with a genuine TPM that can reach the server
   can enroll. It still can't open anything by itself: a person needs their own certificate, and
   the content must be addressed to them. If only your own PCs may be used, keep the server on
   your network or VPN, or set `DEVICE_ATTESTATION=off` and approve each PC.

2. **A company machine certificate (nobody approves).** If your fleet already gets a certificate
   per PC (Intune SCEP or PKCS, AD CS auto-enrollment), RUDRM accepts it. The server needs your CA:
   - export the CA certificate (and any intermediates) as PEM into one folder as `*.crt`;
   - export its CRL as PEM into the same folder as `*.crl` (`certutil -urlcache` or the CDP
     address in the certificate; AD CS publishes it on a schedule). **Keep the CRL current:** an
     expired CRL sends every machine to the approval queue;
   - set `DEVICE_ENROLL_CA_DIR` to that folder ([deployment guide](/install/quick-start));
   - set `MachineCertIssuer` on the PCs to your CA's common name (Group Policy or Intune, the RUDRM
     ADMX; or the registry value under `HKLM\SOFTWARE\RUDRM\Agent`).

   The certificate needs the client-authentication purpose and a DNS name, and must be in the
   Local Computer personal store with a key the service (SYSTEM) can use. The DNS name is the
   machine's identity: enrolling a new key under the same name (a re-image) retires the old device.
   Such a PC shows its certificate again every 30 days, and the server stops accepting it after
   90 days without one (`DEVICE_REVERIFY_DAYS`).

3. **The approval queue.** Every other PC waits: no TPM 2.0, a TPM the server can't verify, or one
   an administrator turned away before. While any wait, **Admin** in the menu and its **Devices** tab
   show how many. **Admin → Devices** lists it with
   its name, a code, the key fingerprint and the reason it waits. Check that the code matches the one on the machine
   (the installer's last page, which also says why it waits, the tray menu, or `C:\ProgramData\RUDRM\enrollment.json`), tick it and choose **Approve
   selected**. The machine picks the answer up within 5 minutes (it asks the server again every
   5 minutes while waiting; restarting its `RudrmDevice` service makes it ask immediately).
   Several can be ticked at once.
   Requests that nobody decides expire after 30 days, and the queue holds 1000.

| Reason shown                                           | What it means                                                                                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| this PC has no TPM 2.0, or it is turned off            | Turn it on in the firmware (BIOS/UEFI) settings if there is one, then follow **Changing the key** below. Otherwise approve or reject the PC. |
| this PC has only a TPM 1.2, not a TPM 2.0              | Too old to check. Approve or reject the PC.                                                                                                  |
| TPM certificate: was not issued by a trusted TPM maker | The server has no certificate for that maker. Run `pki/tpm-makers.ps1` again. Virtual machines usually end up here.                          |
| the TPM could not be verified (the PC says: …)         | The PC couldn't take part in the check. The text in brackets comes from the PC, so don't take it as proof of anything.                       |
| this server does not check TPMs                        | `DEVICE_ATTESTATION` is `off`.                                                                                                               |
| an administrator turned this PC away before            | Its TPM was rejected or its device retired. Approving it lets the TPM in again.                                                              |

**A PC without a TPM 2.0** keeps its key in a file that only Windows' SYSTEM account can decrypt.
An administrator of that PC can still copy the key and use it on another computer. Approve one only if you accept
that. Approving is recorded in the audit log as an exemption from the hardware check, and such a PC
works although devices without a TPM key are refused by default. A company machine certificate doesn't admit it.

**Changing the key.** A PC keeps the kind of key it first made. If you turn its TPM on later, retire
the device, delete `C:\ProgramData\RUDRM\device\seed.dpapi` and `device.json`, and restart the
`RudrmDevice` service.

**Retiring a device.** **Admin → Devices → Retire…** ends it: it can't attest or lease, and every
license it holds is revoked. To enroll the machine again, delete
`C:\ProgramData\RUDRM\device\seed.sealed` (or `seed.dpapi`) and `device.json` and restart the
`RudrmDevice` service. It then waits for approval, even with a verified TPM: the server remembers
the TPM of a PC an administrator retired or rejected.

## Hardware checks (TPM attestation)

On by default, in `require` mode. When on, the server checks two things:

1. **At enrollment:** the machine's signing key is inside a TPM from a maker you trust.
2. **On every request:** the machine booted with Secure Boot on, code integrity on, and without
   test signing, kernel debugging or boot debugging.

| `DEVICE_ATTESTATION` | What happens                                                                                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`                | Nothing is checked. Without a company certificate, every PC waits for approval.                                                                                                                                   |
| `report`             | A verified TPM admits a PC at once. Boot results are recorded and shown under **Admin → Devices**, and block nothing.                                                                                             |
| `require` (default)  | As `report`, and a device works only if its TPM is verified and the boot it is on passed, or an administrator has allowed it. A company certificate alone no longer admits a PC. Any other value means `require`. |

**Before turning it on**, the TPM makers' certificates should already be in place: building the
PKI (`make-pki.sh`, which `setup.ps1` runs) seeds `ek-ca/tpm-makers.pem` from the committed
snapshot in `pki/tpm-makers.pem`. To refresh that snapshot from Microsoft's current list (and
fill the folder again) run:

```powershell
.\pki\tpm-makers.ps1            # for pki/out
.\pki\tpm-makers.ps1 -Out mine  # for pki/mine
```

It downloads the list Microsoft keeps of the TPM makers' roots and intermediates (AMD, Infineon,
Intel, Nuvoton, STMicroelectronics and others), checks Microsoft's signature on Windows, and writes
`ek-ca/tpm-makers.pem` in that PKI folder, where Docker Compose looks (`DEVICE_EK_CA_DIR`). It also
refreshes the committed snapshot `pki/tpm-makers.pem`, so commit that file when you run it and the
next PKI build starts current. No restart is needed. Run it again when a new model of PC isn't recognized. You can add your own
`*.crt` or `*.pem` files beside it (a PKI rebuild wipes those; the bundled list is put back). The
server does not check these certificates for revocation.

A few STMicroelectronics intermediates in the list are malformed and are skipped, so some PCs with
that maker's chips wait for approval.

**Roll out in this order:** set `report`, wait for your fleet to show **Verified** and **Boot
checked**, deal with the rest, then set `require`. A PC enrolled earlier asks again each day until
its TPM is recorded; restarting its `RudrmDevice` service makes it ask at once. The service sends
its boot log when it starts and whenever the boot measurements change (it looks every minute).

**Machines that don't pass.** **Admin → Devices** offers **Allow without check…** under `require`,
for a PC whose TPM was not verified or whose boot was rejected. It is audited, and that PC is not
checked again. Reasons you may see:

- a TPM with no maker certificate (common on virtual machines), or with only an ECC one;
- a certificate without the TCG endorsement-key purpose;
- _the boot manager was not authorized by Windows_: something other than Windows' boot manager was
  allowed to run, including an add-in card whose firmware is signed under Microsoft's third-party
  UEFI certificate;
- a key in a PEM file (development setups) has no TPM to check.

A PC whose boot is rejected keeps any lease it already holds until the lease expires.

**What this does not prove.** The ML-DSA key is still software (no TPM holds one); the TPM only
seals its seed. The boot check says how the machine started, not what has run since, and nothing
about the signed-in user's own root certificates or proxy (threat model T-20). With
`DEVICE_ATTESTATION` off, the server cannot tell that the keys are in a TPM at all, so a local
administrator with a company certificate could enroll a software key and copy it elsewhere.

Anyone who can read an approval code off a machine could be tricked into approving the wrong one.
Because a device has no owner, a copied person certificate can be used for Tier E on any enrolled
PC: the content must be addressed to them.
