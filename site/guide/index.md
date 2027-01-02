# What RUDRM is

**RUDRM** (_roo dee-ar-em_: say RU as "roo"): **R**easonable **U**se **D**igital **R**ights **M**anagement.

A digital-rights-management system for text and images, with post-quantum cryptography and mutual-TLS
authentication against your own PKI (a throwaway test PKI for development, your company CA for real use). A creator restricts who may view, copy, and share an item; readers can ask for more time, share a part, clip, or ask to print within those rules, and the creator decides each ask.
Readers view it in Chrome or Edge, and can clip it into Word or PowerPoint where an add-in keeps
protecting it. An Outlook add-in for reading protected clips is built, but not yet run in real Outlook. There is no audio or video support.

Here's [a PowerPoint that summarizes RUDRM for your leadership](/rudrm.pptx){target="_self" download}.

[This repository](https://github.com/maestro-pkt/rudrm) is the working implementation. The pages here tell operators how to install and run it. If you plan to change a subsystem, read
its design decisions in `CLAUDE.md` first. `plan.md` is the original plan and is out of date.

## Two endpoint tiers

A creator picks the allowed tier or tiers per content item.

- Tier E (Enforced) runs on a managed Windows machine with the browser extension and the `rudrm-agent`
  helper installed. It adds OS-level screen-capture blocking and device attestation. Tier E content is
  shown only inside the agent's own protected viewer window, never in a browser tab.
- Tier D (Deterrence) runs in any Chrome or Edge with nothing installed. It adds watermarking, copy
  blocking, and a scrambled-font canvas rendering pipeline. It cannot block an OS screenshot.

Addressing and sharing are distinct. At creation the creator addresses an item to specific recipients
and picks each recipient's tiers and lease lifetime. A recipient can later share access with someone
new, bounded by the recipient's own tier, window, and rights.

## A licensed script, for example

A theatre licenses a work for a run, and the script has to come back at the end. In RUDRM the licensor
addresses the script for the run's dates, and the theatre addresses parts to cast, crew and stage
managers for theirs. People join and leave during a run: a new cast member is addressed mid-run, and
when someone leaves their access ends then, with nothing to collect. When the run closes, the licensor
closes the item and every copy stops opening, no returns to chase, no scripts to lose. Each reader's
watermark stays on the page throughout, so a photographed page still names who was reading it.

## Where to start

| You are                                   | Start with                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Trying it on your own machine             | [Quick start](/install/quick-start)                                                                                        |
| Following what happens behind the scenes  | [Scenarios](/scenarios/): enrollment, Tier D/E, clips, print                                                               |
| Planning a company deployment             | [How a deployment fits together](/guide/deployment-overview), then [What each setup still needs](/install/production-gaps) |
| Rolling it out to Windows PCs             | [Install with the MSI](/install/windows-msi)                                                                               |
| An administrator adding people or devices | [Add and remove people](/configure/people), [Enroll a device](/configure/devices)                                          |
| Running it day to day                     | [Run RUDRM](/run/), [Maintain RUDRM](/maintain/)                                                                           |
| Reviewing the security                    | [Authentication and cryptography](/guide/crypto), [Honest limits](/guide/limits), [Threat model](/security/threat-model)   |
