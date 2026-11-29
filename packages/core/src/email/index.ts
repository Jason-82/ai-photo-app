import { getDb } from "../db/client";
import { devMailbox } from "../db/schema";
import { env } from "../env";

export type Email = { to: string; subject: string; text: string; html?: string };

export interface EmailService {
  send(email: Email): Promise<void>;
}

/** Development: store mail in the dev_mailbox table (shown at /dev/mailbox) and log it. */
class DevMailbox implements EmailService {
  async send(email: Email): Promise<void> {
    await getDb().insert(devMailbox).values(email);
    console.log(`[email:dev] to=${email.to} subject="${email.subject}"\n${email.text}\n`);
  }
}

class ResendEmail implements EmailService {
  async send(email: Email): Promise<void> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env().RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env().EMAIL_FROM, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
    });
    if (!res.ok) throw new Error(`Resend HTTP ${res.status}: ${await res.text()}`);
  }
}

let instance: EmailService | undefined;
export function getEmail(): EmailService {
  instance ??= env().EMAIL_DRIVER === "resend" ? new ResendEmail() : new DevMailbox();
  return instance;
}

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

function layout(title: string, body: string): string {
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px;margin:auto;padding:24px">
<h2 style="font-weight:600">${esc(title)}</h2>${body}<p style="color:#666;font-size:13px;margin-top:32px">${esc(env().APP_NAME)}</p></body></html>`;
}

export const templates = {
  magicLink(url: string): Omit<Email, "to"> {
    const app = env().APP_NAME;
    return {
      subject: `Your ${app} sign-in link`,
      text: `Sign in to ${app}:\n${url}\n\nThis link expires in 15 minutes. If you didn't ask for it, ignore this email.`,
      html: layout(
        `Sign in to ${app}`,
        `<p><a href="${esc(url)}" style="background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Sign in</a></p><p style="color:#666">This link expires in 15 minutes. If you didn't ask for it, ignore this email.</p>`,
      ),
    };
  },
  takedownReceived(number: string, dueAt: Date): Omit<Email, "to"> {
    const due = dueAt.toUTCString();
    return {
      subject: `We received your removal request ${number}`,
      text: `Your request number is ${number}. We review every request and act within 48 hours (by ${due}). We'll email you the outcome.`,
      html: layout(
        "We received your removal request",
        `<p>Your request number is <b>${esc(number)}</b>.</p><p>We review every request and act within 48 hours (by ${esc(due)}). We'll email you the outcome.</p>`,
      ),
    };
  },
  takedownOutcome(number: string, outcome: "removed" | "rejected" | "need_info", note?: string | null): Omit<Email, "to"> {
    const line =
      outcome === "removed"
        ? "We removed the image and any copies we hold, and blocked it from being used again."
        : outcome === "need_info"
          ? "We need more information to find the image. Please reply with a link to it or a copy of it."
          : "We couldn't match your request to an image made with our app.";
    return {
      subject: `Update on removal request ${number}`,
      text: `${line}${note ? `\n\n${note}` : ""}\n\nRequest ${number}.`,
      html: layout(`Update on request ${number}`, `<p>${esc(line)}</p>${note ? `<p>${esc(note)}</p>` : ""}`),
    };
  },
  takedownStaffAlert(number: string, dueAt: Date): Omit<Email, "to"> {
    return {
      subject: `[Takedown] ${number} due ${dueAt.toUTCString()}`,
      text: `New removal request ${number}. Due by ${dueAt.toUTCString()}. Review it in the admin takedown queue.`,
    };
  },
  accountDeleted(): Omit<Email, "to"> {
    return {
      subject: `Your ${env().APP_NAME} account was deleted`,
      text: "Your account, verified selfie, uploads and results have been deleted. Backups rotate out within 35 days.",
    };
  },
};
