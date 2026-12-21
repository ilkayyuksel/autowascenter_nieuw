/**
 * SMTP sending (F4.5). One place builds every message: the sender is always the configured
 * mailbox ("Autowascenter <info@autowascenter.be>"), never a form value. Internal notifications go
 * only to the fixed SMTP_NOTIFICATION_TO; a customer's address may only be a confirmation
 * recipient or the Reply-To of an internal notification, and only after `plainAddress` accepted it.
 *
 * TLS: port 465 with implicit TLS, or 587 with STARTTLS required. Certificates are always verified
 * (`rejectUnauthorized` is never turned off) and TLS 1.2 is the minimum.
 */
import nodemailer from "nodemailer";
import type { EmailConfig } from "../config/env.ts";
import { headerText, type RenderedEmail } from "./templates.ts";

export interface OutgoingMessage {
  to: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  /** Stable Message-ID (`<id@domain>`), identical on every retry of the same job. */
  messageId: string;
}

/** The part of a transport the worker uses; tests pass a fake. */
export interface MailTransport {
  send(message: OutgoingMessage): Promise<void>;
  verify(): Promise<void>;
  close(): void;
}

const plainAddressPattern =
  /^[^\s@<>"(),;:\\[\]]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * A single address without display name, comments, groups or line breaks, or null. Stops header
 * injection ("a@b.be\r\nBcc: x@y.be") and multiple recipients ("a@b.be, c@d.be").
 */
export function plainAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > 254 || !plainAddressPattern.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export class EmailAddressError extends Error {
  readonly field: "to" | "replyTo" | "from";
  constructor(field: "to" | "replyTo" | "from") {
    super(`Invalid ${field} address`);
    this.field = field;
  }
}

/** The nodemailer message for a rendered e-mail; throws when an address is not a plain address. */
export function buildMessage(config: EmailConfig, message: OutgoingMessage) {
  const from = plainAddress(config.fromEmail);
  const to = plainAddress(message.to);
  if (!from) throw new EmailAddressError("from");
  if (!to) throw new EmailAddressError("to");
  let replyTo: string | undefined;
  if (message.replyTo !== undefined && message.replyTo !== null) {
    const parsed = plainAddress(message.replyTo);
    if (!parsed) throw new EmailAddressError("replyTo");
    replyTo = parsed;
  }
  return {
    from: { name: headerText(config.fromName, 60), address: from },
    to,
    ...(replyTo ? { replyTo } : {}),
    subject: headerText(message.subject),
    text: message.text,
    html: message.html,
    messageId: message.messageId,
    // Transactional mail only: no tracking, no list headers.
    headers: { "Auto-Submitted": "auto-generated" },
    disableUrlAccess: true,
    disableFileAccess: true,
  };
}

export function smtpTransportOptions(config: EmailConfig) {
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    // 587: refuse to continue without STARTTLS, never send credentials in plain text.
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: { minVersion: "TLSv1.2" as const, servername: config.host },
    // Nodemailer's own logger could print protocol lines; it stays off.
    logger: false,
    debug: false,
  };
}

export function createSmtpTransport(config: EmailConfig): MailTransport {
  const transporter = nodemailer.createTransport(smtpTransportOptions(config));
  return {
    async send(message) {
      await transporter.sendMail(buildMessage(config, message));
    },
    async verify() {
      await transporter.verify();
    },
    close() {
      transporter.close();
    },
  };
}

export type SendFailure = { permanent: boolean; code: string };

/**
 * Classifies a send error into a short code (stored and logged; never the server's text, which may
 * echo addresses) and whether retrying can help. Permanent: the server refused the recipient or
 * the message (5xx except auth), or our own address check failed. Everything else (network,
 * timeouts, TLS, 4xx, authentication that the owner may still fix) is retried with back-off.
 */
export function classifySendError(error: unknown): SendFailure {
  if (error instanceof EmailAddressError) {
    return { permanent: true, code: `INVALID_${error.field.toUpperCase()}` };
  }
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof e.code === "string" && /^[A-Z_]{2,30}$/.test(e.code) ? e.code : "UNKNOWN";
  const smtp = typeof e.responseCode === "number" ? e.responseCode : null;
  if (code === "EAUTH") return { permanent: false, code: smtp ? `EAUTH_${smtp}` : "EAUTH" };
  if (smtp !== null && smtp >= 500 && smtp < 600) return { permanent: true, code: `SMTP_${smtp}` };
  if (code === "EENVELOPE") return { permanent: true, code };
  if (smtp !== null) return { permanent: false, code: `SMTP_${smtp}` };
  return { permanent: false, code };
}

export type { RenderedEmail };
