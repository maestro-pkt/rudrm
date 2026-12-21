# Enroll a device

Installing the agent on a PC (the MSI, [Windows install guide](/install/windows-msi)) comes first.

A device belongs to no one. Any enrolled person can use any enrolled device, and is proven by
their own certificate; the device is proven by its key. The machine needs a TPM 2.0 and the RUDRM
MSI. **Nobody runs a command on the machine.** The device service makes the key in the TPM the
first time it starts, asks the server to enroll it, and keeps asking until it is admitted. The
tray menu shows where it stands ("Device: Enrolled", "Waiting for approval. Code: AB12-CD34-EF56").

There are two ways in:

1. **A company machine certificate (nobody approves).** If your fleet already gets a certificate
   per PC (Intune SCEP or PKCS, AD CS auto-enrolment), RUDRM accepts it. The server needs your CA:
   - export the CA certificate (and any intermediates) as PEM into one folder as `*.crt`;
   - export its CRL as PEM into the same folder as `*.crl` (`certutil -urlcache` or the CDP
     address in the certificate; AD CS publishes it on a schedule). **Keep the CRL current:** an
     expired CRL sends every machine to the approval queue;
   - set `DEVICE_ENROL_CA_DIR` to that folder ([deployment guide](/install/quick-start));
   - set `MachineCertIssuer` on the PCs to your CA's common name (Group Policy or Intune, the RUDRM
     ADMX; or the registry value under `HKLM\SOFTWARE\RUDRM\Agent`).

   The certificate needs the client-authentication purpose and a DNS name, and must be in the
   Local Computer personal store with a key the service (SYSTEM) can use. The DNS name is the
   machine's identity: enrolling a new key under the same name (a re-image) retires the old device.
   Such a PC shows its certificate again every 30 days, and the server stops accepting it after
   90 days without one (`DEVICE_REVERIFY_DAYS`).

2. **The approval queue.** A PC with no usable certificate waits. **Admin → Devices** lists it with
   its name, a code and the key fingerprint. Check that the code matches the one on the machine
   (the tray menu, or `C:\ProgramData\RUDRM\enrolment.json`), tick it and choose **Approve
   selected**. The machine picks the answer up within 5 minutes (it asks the server again every
   5 minutes while waiting; restarting its `RudrmDevice` service makes it ask immediately).
   Several can be ticked at once.
   Requests that nobody decides expire after 30 days, and the queue holds 1000.

**Retiring a device.** **Admin → Devices → Retire…** ends it: it can't attest or lease, and every
license it holds is revoked. To enroll the machine again, delete
`C:\ProgramData\RUDRM\device\seed.sealed` and `device.json` and restart the `RudrmDevice` service.

**What this does not prove.** The server cannot tell that the keys really are in a TPM. A local
administrator with a valid company certificate could enroll a software key and copy it to another
PC, and anyone who can read an approval code off a machine could be tricked into approving the
wrong one. TPM attestation (an endorsement-key chain) would close the first and isn't built
([threat model](/security/threat-model) T-15, T-23). Because a device has no owner, a copied person certificate
can be used for Tier E on any enrolled PC: that person's own certificate is still needed, and
the content must be addressed to them.
