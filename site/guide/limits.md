# Honest limits

These are properties of the design, not bugs to fix.

- Tier D only deters. A web page cannot block a screenshot, so Tier D relies on watermarking and copy
  blocking. A recipient who scripts the download gets clean text: the text watermark is drawn in the
  browser. Image watermarks are burned in by the server.
- Tier E blocks the OS screenshot and recording APIs, but not a phone camera or a kernel-level capture
  tool. A photo may show the visible marks, but the hidden ones are made for screenshots and may
  not survive it.
- The hidden marks tie a screenshot to the person it was shown to ([Trace a leak](/maintain/trace-a-leak)).
  Retyping the text removes every mark, and on Tier D a recipient with browser tools can swap the font.
  Short passages, letters other than plain ASCII, heavy blurring and copies combined by several people may
  not be traceable. A result shows whose copy leaked, not who leaked it.
- A signed-in user who adds their own root certificate and proxy can tamper with the page in the
  protected viewer and read what it shows (threat model T-20). Tier E is not proof against a determined
  recipient.
- Revocation of a license reaches a browser through a server-sent event and the next lease check. A
  revoked certificate is refused within a few seconds of the CRL file changing, but the server reads
  the CRL file, not the CA: someone must publish a fresh CRL to it (the test PKI's OCSP responders
  are not queried per request). See [OCSP and CRL](/maintain/revocation-crl).
- The device key is held by a Windows service: sealed by the machine's TPM where one is present,
  or a DPAPI-encrypted file key (always administrator-approved) where it is not. The server checks that
  the TPM is genuine and how the PC booted only when `DEVICE_ATTESTATION` is `report` or `require`; it
  is `off` by default. With it off, enrollment trusts the administrator who approves the device, or the
  company machine certificate that admits it. Programs running as the signed-in user can still use the
  key, not copy it. See [Enroll a device](/configure/devices).

## How content can reach someone you didn't choose

Read this before you protect something valuable.

| Situation                                                                               | What can happen                                                                                                                                                                                      | What helps                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else has a recipient's certificate file (`.p12`) and its password               | They can open that person's Tier D items on any computer                                                                                                                                             | Nothing in RUDRM prevents it: there is no second factor. Send the password separately, delete spare copies, revoke a lost certificate at once, and use Tier E only for content that matters, which also needs an enrolled PC |
| Screen sharing, remote support, recording or Windows Recall while a Tier D item is open | Others see it, or a copy is kept                                                                                                                                                                     | Tier E                                                                                                                                                                                                                       |
| Browser extensions on a Tier D page                                                     | An extension allowed to read every page may read it                                                                                                                                                  | Managed browsers with an extension allowlist; Tier E                                                                                                                                                                         |
| A clip on screen in Word or PowerPoint                                                  | PowerPoint's AutoRecover, dragging text out of PowerPoint, or another program that controls Office can keep plaintext. Clipped text carries no hidden mark; clipped pictures do                      | Leave the Office rights off for sensitive items; turn PowerPoint's AutoRecover off by [policy](/install/browser-policy#office-autorecover)                                                                                   |
| An approved print                                                                       | Paper, or a file if the person picks a PDF printer. Neither can be revoked                                                                                                                           | Approve rarely; avoid "without visible watermark"                                                                                                                                                                            |
| An unattended, unlocked PC                                                              | An open item stays readable: the viewer has no idle timeout                                                                                                                                          | A Windows lock policy                                                                                                                                                                                                        |
| The title and tags                                                                      | They are not encrypted, and a recipient sees them before the opening date                                                                                                                            | Keep secrets out of them                                                                                                                                                                                                     |
| [Annotations](/scenarios/annotate)                                                      | Only their author sees them, but that is enforced by the server, not by encryption the author holds: whoever runs it can unwrap the key. Database backups keep deleted ones until the backup expires | Treat them like the item itself                                                                                                                                                                                              |
| Server operators                                                                        | The server handles plaintext and can unwrap keys. An administrator who can also issue certificates can act as a recipient; the audit log records it                                                  | Separate the two roles; keep keys in a KMS or HSM                                                                                                                                                                            |
| Tier E over Remote Desktop or in a virtual machine                                      | Not tested                                                                                                                                                                                           | Don't rely on it                                                                                                                                                                                                             |

The [threat model](/security/threat-model) records the full review and the open items.
