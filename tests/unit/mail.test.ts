/** Sending mail for invitations (utils/mail.ts), with nodemailer stubbed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createTransport = vi.fn();
vi.mock("../../server/node_modules/nodemailer/dist/esm/nodemailer.js", () => ({
  createTransport,
}));

const mail = await import("../../server/server/utils/mail.ts");

const clear = () => {
  delete process.env.SMTP_URL;
  delete process.env.MAIL_FROM;
};
beforeEach(() => {
  createTransport.mockReset();
  clear();
});
afterEach(clear);

describe("mail", () => {
  it("is set up only when both SMTP_URL and MAIL_FROM are given", () => {
    expect(mail.mailSettings({})).toBeUndefined();
    expect(
      mail.mailSettings({ SMTP_URL: " smtp://x ", MAIL_FROM: " " }),
    ).toBeUndefined();
    expect(
      mail.mailSettings({ SMTP_URL: " smtp://x ", MAIL_FROM: " a@b.test " }),
    ).toEqual({ url: "smtp://x", from: "a@b.test" });
  });

  it("refuses to send when mail isn't set up", async () => {
    await expect(mail.sendMail("to@x.test", "s", "t")).rejects.toThrow(
      /not set up/,
    );
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("sends one plain-text message and closes the transport, even when it fails", async () => {
    process.env.SMTP_URL = "smtp://mail.test:25";
    process.env.MAIL_FROM = "noreply@rudrm.test";
    const sendMail = vi.fn(async () => ({}));
    const close = vi.fn();
    createTransport.mockReturnValue({ sendMail, close });
    await mail.sendMail("to@x.test", "Subject", "Body");
    expect(createTransport).toHaveBeenCalledWith({
      url: "smtp://mail.test:25",
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    expect(sendMail).toHaveBeenCalledWith({
      from: "noreply@rudrm.test",
      to: { name: "", address: "to@x.test" },
      subject: "Subject",
      text: "Body",
    });
    expect(close).toHaveBeenCalledOnce();

    sendMail.mockRejectedValueOnce(new Error("refused"));
    await expect(mail.sendMail("to@x.test", "s", "t")).rejects.toThrow(
      "refused",
    );
    expect(close).toHaveBeenCalledTimes(2);
  });
});
