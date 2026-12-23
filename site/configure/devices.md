# Enroll a device

Installing the agent on a PC (the MSI, [Windows install guide](/install/windows-msi)) comes first.

A device belongs to no one. Any enrolled person can use any enrolled device, and is proven by
their own certificate; the device is proven by its key. The machine needs a TPM 2.0 and the RUDRM
MSI. **Nobody runs a command on the machine.** The device service makes the key in the TPM the
first time it starts, asks the server to enroll it, and keeps asking until it is admitted. The
tray menu shows where it stands ("Device: Enrolled", "Waiting for approval. Code: AB12-CD34-EF56").

There are two ways in:

1. **A company machine certificate (nobody approves).** If your fleet already gets a certificate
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

2. **The approval queue.** A PC with no usable certificate waits. **Admin → Devices** lists it with
   its name, a code and the key fingerprint. Check that the code matches the one on the machine
   (the installer's last page, which also says why it waits, the tray menu, or `C:\ProgramData\RUDRM\enrollment.json`), tick it and choose **Approve
   selected**. The machine picks the answer up within 5 minutes (it asks the server again every
   5 minutes while waiting; restarting its `RudrmDevice` service makes it ask immediately).
   Several can be ticked at once.
   Requests that nobody decides expire after 30 days, and the queue holds 1000.

**Retiring a device.** **Admin → Devices → Retire…** ends it: it can't attest or lease, and every
license it holds is revoked. To enroll the machine again, delete
`C:\ProgramData\RUDRM\device\seed.sealed` and `device.json` and restart the `RudrmDevice` service.

## Hardware checks (TPM attestation)

Off by default. When on, the server checks two things:

1. **At enrollment:** the machine's signing key is inside a TPM from a maker you trust.
2. **On every request:** the machine booted with Secure Boot on, code integrity on, and without
   test signing, kernel debugging or boot debugging.

| `DEVICE_ATTESTATION` | What happens |
| -------------------- | ------------ |
| `off` (default)      | Nothing is checked. |
| `report`             | Results are recorded and shown under **Admin → Devices**. Nothing is refused. |
| `require`            | A device works only if its TPM is verified and the boot it is on passed, or an administrator has allowed it. A company certificate alone no longer admits a PC. Any other value means `require`. |

**Before turning it on**, put your TPM makers' certificates, roots **and intermediates**, as
`*.crt` or `*.pem` files in the folder `DEVICE_EK_CA_DIR` names (Docker Compose uses `/pki/ek-ca`).
The PC sends only its own certificate. Makers publish these files; the server does not check them
for revocation.

**Roll out in this order:** set `report`, wait for your fleet to show **Verified** and **Boot
checked**, deal with the rest, then set `require`. A PC enrolled earlier asks again each day until
its TPM is recorded; restarting its `RudrmDevice` service makes it ask at once. The service sends
its boot log when it starts and whenever the boot measurements change (it looks every minute).

**Machines that don't pass.** **Admin → Devices** offers **Allow without check…** under `require`,
for a PC whose TPM was not verified or whose boot was rejected. It is audited, and that PC is not
checked again. Reasons you may see:

- a TPM with no maker certificate (common on virtual machines), or with only an ECC one;
- a certificate without the TCG endorsement-key purpose;
- *the boot manager was not authorized by Windows*: something other than Windows' boot manager was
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
