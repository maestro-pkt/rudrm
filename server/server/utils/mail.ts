/**
 * @module utils/mail
 * Sending mail, through whatever SMTP_URL names (nodemailer). Used only for invitations.
 */
import { createTransport } from "nodemailer";

/** Where mail goes and who it is from, or undefined when mail isn't set up. */
export function mailSettings(
  env = process.env,
): { url: string; from: string } | undefined {
  const url = env.SMTP_URL?.trim();
  const from = env.MAIL_FROM?.trim();
  return url && from ? { url, from } : undefined;
}

/**
 * Send one plain-text message.
 * Called by: api/invitations/index.post.ts.
 * @throws when mail isn't set up or the server refuses it.
 */
export async function sendMail(
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  const settings = mailSettings();
  if (!settings) throw new Error("mail is not set up");
  const transport = createTransport({
    url: settings.url,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    // An address object, so that the address can't be read as a list.
    await transport.sendMail({
      from: settings.from,
      to: { name: "", address: to },
      subject,
      text,
    });
  } finally {
    transport.close();
  }
}
