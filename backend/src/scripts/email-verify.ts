/**
 * SMTP check (F4.5):
 *   npm run email:verify                connects, starts TLS and logs in; sends nothing
 *   npm run email:verify -- --send-test sends ONE test message to SMTP_NOTIFICATION_TO only
 * Prints whether each step succeeded and a short error code; never the user, password or the
 * server's reply text. The test message can only go to the configured business inbox.
 */
import { randomUUID } from "node:crypto";
import { describeEmailConfig, emailConfig, readEnv } from "../config/env.ts";
import { classifySendError, createSmtpTransport } from "../email/mailer.ts";
import { escapeHtml } from "../email/templates.ts";
import { business } from "../../../src/lib/site.ts";

const env = readEnv();
const smtp = emailConfig(env);
const summary = describeEmailConfig(env);
console.log(`SMTP: ${summary.smtp}; ${summary.smtpEndpoint ?? "no host"}; ${summary.smtpTls}`);
if (!smtp.ok) {
  console.error("Not checked: fill in the missing variables in backend/.env (see .env.example).");
  process.exit(2);
}

const transport = createSmtpTransport(smtp.config);
try {
  await transport.verify();
  console.log("Connection, TLS and authentication: OK");
  if (process.argv.includes("--send-test")) {
    const when = new Date().toISOString();
    await transport.send({
      to: smtp.config.notificationTo,
      replyTo: null,
      subject: "Testbericht Autowascenter-website (SMTP-controle)",
      text: `Dit is een testbericht van npm run email:verify, verstuurd op ${when}.\nGeen actie nodig.`,
      html: `<p>Dit is een testbericht van <code>npm run email:verify</code>, verstuurd op ${escapeHtml(when)}.</p><p>Geen actie nodig.</p>`,
      messageId: `<${randomUUID()}@${business.email.split("@")[1]}>`,
    });
    console.log("Test message to SMTP_NOTIFICATION_TO: accepted by the SMTP server");
  }
} catch (error) {
  const { code } = classifySendError(error);
  console.error(`SMTP check failed: ${code}`);
  process.exitCode = 1;
} finally {
  transport.close();
}
