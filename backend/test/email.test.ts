/**
 * F4.5: forms → database → email_outbox → worker → SMTP. Runs on a temporary, migrated and seeded
 * database as a least-privilege role (like the API and worker containers). Nothing is sent to a
 * real mail server: the worker gets a recording fake transport, and the nodemailer path is tested
 * against a closed port and a tiny local SMTP server.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type AddressInfo, type Server } from "node:net";
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { createDatabase } from "../src/db/client.ts";
import { grantApplicationRole } from "../src/db/migrate.ts";
import { emailOutbox, enquiries } from "../src/db/schema/index.ts";
import { describeEmailConfig, emailConfig, readEnv, type EmailConfig } from "../src/config/env.ts";
import {
  buildMessage,
  classifySendError,
  createSmtpTransport,
  plainAddress,
  smtpTransportOptions,
  type MailTransport,
  type OutgoingMessage,
} from "../src/email/mailer.ts";
import { claimDueJobs, retryDelaySeconds } from "../src/email/outbox.ts";
import { escapeHtml, headerText } from "../src/email/templates.ts";
import { processBatch, type WorkerLogger } from "../src/email/worker.ts";
import { adminUrl, createTestDatabase, tomorrow, withDatabase } from "./helpers.ts";
import { configurePlanning, slotSequence } from "./planning.ts";

const SECRET_PASSWORD = "Sup3r-Secret-Mailbox-Pass!";
const config: EmailConfig = {
  host: "smtp.hostinger.com",
  port: 465,
  secure: true,
  user: "info@autowascenter.be",
  pass: SECRET_PASSWORD,
  fromEmail: "info@autowascenter.be",
  fromName: "Autowascenter",
  notificationTo: "info@autowascenter.be",
  pollSeconds: 10,
  maxAttempts: 4,
};

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let appDb: ReturnType<typeof createDatabase>;
let app: FastifyInstance;
let role: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

/** A fake transport that records every message and can fail on demand. */
function fakeTransport(failWith?: (message: OutgoingMessage) => unknown) {
  const sent: OutgoingMessage[] = [];
  const transport: MailTransport = {
    async send(message) {
      // The real transport builds the nodemailer message: run the same checks here.
      buildMessage(config, message);
      const failure = failWith?.(message);
      if (failure) throw failure;
      sent.push(message);
    },
    async verify() {},
    close() {},
  };
  return { transport, sent };
}

function recordingLogger() {
  const lines: string[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) =>
    lines.push(JSON.stringify({ level, message, ...fields }));
  const log: WorkerLogger = { info: write("info"), warn: write("warn"), error: write("error") };
  return { log, lines };
}

async function post(path: string, body: Json, headers: Record<string, string> = {}) {
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/${path}`,
    headers: { "idempotency-key": randomUUID(), ...headers },
    payload: body,
  });
  return { status: response.statusCode, json: JSON.parse(response.body) as Json };
}

let sequence = 0;
const contact = (overrides: Json = {}) => ({
  name: "Sam Voorbeeld",
  email: `sam+${++sequence}@example.be`,
  phone: "0470 12 34 56",
  subject: "Vraag over polijsten",
  message: "Hoe lang duurt een polijstbehandeling?\nGroeten, Sam",
  ...overrides,
});
const businessQuote = () => ({
  company: "Voorbeeld BV",
  contact: "Kim Voorbeeld",
  email: `kim+${++sequence}@example.be`,
  phone: "0470 11 22 33",
  count: 12,
  vehicle: "Bestelwagens",
  services: ["Wagenparkreiniging aan vaste prijs per wagen", "Maandelijkse serviceformule"],
  frequency: "Maandelijks",
  information: "Graag een prijs per wagen.",
});
const giftCard = () => ({
  amountCents: 7500,
  recipient: "Jo Ontvanger",
  sender: "Kim Gever",
  email: `kim+${++sequence}@example.be`,
  phone: "0470 11 22 33",
  message: "Proficiat!",
});
const nextSlot = slotSequence(2);
const booking = (overrides: Json = {}) => ({
  location: "on_site",
  address: { postcode: "9000", street: "Voorbeeldstraat 1", city: "Gent" },
  coveredGarage: null,
  vehicle: { category: "suv", makeModel: "Voorbeeldmerk X3" },
  services: ["interior", "exterior", "seats"],
  slot: { startAt: nextSlot() },
  customer: {
    firstName: "Alex",
    lastName: "Voorbeeld",
    email: `alex+${++sequence}@example.be`,
    phone: "0470 00 00 00",
  },
  notes: "Hondenharen op de achterbank.",
  expectedTotalCents: 39700,
  ...overrides,
});

const outboxFor = async (column: "enquiry_id" | "booking_request_id", id: string) =>
  (
    await t.pool.query(
      `SELECT template, audience, status, attempts, message_id FROM app.email_outbox
        WHERE ${column} = $1 ORDER BY template::text`,
      [id],
    )
  ).rows as Json[];
const enquiryId = async (reference: string) =>
  (await t.pool.query(`SELECT id FROM app.enquiries WHERE reference = $1`, [reference])).rows[0]
    .id as string;
const bookingId = async (reference: string) =>
  (await t.pool.query(`SELECT id FROM app.booking_requests WHERE reference = $1`, [reference]))
    .rows[0].id as string;

/** Marks every queued job sent, so each test only sees its own jobs. */
const settleOutbox = () =>
  t.pool.query(
    `UPDATE app.email_outbox SET status = 'sent', sent_at = now(), locked_until = NULL
      WHERE status <> 'sent'`,
  );

before(async () => {
  t = await createTestDatabase();
  // F4.16 test fixture: bookings carry a chosen start time, which needs configured planning.
  await configurePlanning(t.pool);
  role = `aw_test_mail_${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await admin.end();
  await grantApplicationRole(t.pool, role);
  appDb = createDatabase(withDatabase(adminUrl(), t.name, { user: role, password }), { max: 5 });
  const generous = { max: 10_000, timeWindow: "1 minute" };
  app = await buildApp({
    config: {
      logLevel: "silent",
      corsOrigins: [],
      trustProxy: false,
      abuse: { bookingRequestsPerDay: 10_000 },
    },
    database: appDb,
    logger: false,
    rateLimits: {
      default: generous,
      quotes: generous,
      postcodeLookup: generous,
      bookingRequests: generous,
      enquiries: generous,
    },
  });
});

after(async () => {
  await app?.close();
  await appDb?.close();
  await t?.pool.query(`DROP OWNED BY ${role}`);
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP ROLE IF EXISTS ${role}`);
  await admin.end();
  await t?.drop();
});

beforeEach(settleOutbox);

describe("forms queue their e-mails in the same transaction", () => {
  test("contact: stored in enquiries with an internal notification and a confirmation", async () => {
    const response = await post("enquiries/contact", contact());
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const jobs = await outboxFor("enquiry_id", await enquiryId(response.json["data"].reference));
    assert.deepEqual(
      jobs.map((j) => [j.template, j.audience, j.status, j.attempts]),
      [
        ["contact_confirmation", "customer", "pending", 0],
        ["contact_internal", "business", "pending", 0],
      ],
    );
    assert.notEqual(jobs[0]!.message_id, jobs[1]!.message_id);
    assert.match(jobs[0]!.message_id, /^<[0-9a-f-]{36}@autowascenter\.be>$/);
  });

  test("business quote and gift card: stored and queued", async () => {
    const quote = await post("enquiries/business-quote", businessQuote());
    assert.equal(quote.status, 201, JSON.stringify(quote.json));
    assert.deepEqual(
      (await outboxFor("enquiry_id", await enquiryId(quote.json["data"].reference))).map(
        (j) => j.template,
      ),
      ["business_quote_confirmation", "business_quote_internal"],
    );
    const gift = await post("enquiries/gift-card", giftCard());
    assert.equal(gift.status, 201, JSON.stringify(gift.json));
    assert.deepEqual(
      (await outboxFor("enquiry_id", await enquiryId(gift.json["data"].reference))).map(
        (j) => j.template,
      ),
      ["gift_card_confirmation", "gift_card_internal"],
    );
  });

  test("detailing booking request: stored and queued", async () => {
    const response = await post("booking-requests", booking());
    assert.equal(response.status, 201, JSON.stringify(response.json));
    assert.deepEqual(
      (await outboxFor("booking_request_id", await bookingId(response.json["data"].reference))).map(
        (j) => [j.template, j.audience],
      ),
      [
        ["booking_confirmation", "customer"],
        ["booking_internal", "business"],
      ],
    );
  });

  test("the outbox holds no copy of personal data or content", async () => {
    const columns = (
      await t.pool.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = 'email_outbox'`,
      )
    ).rows.map((r) => r.column_name as string);
    for (const forbidden of [
      "email",
      "to",
      "recipient",
      "subject",
      "body",
      "html",
      "text",
      "name",
    ]) {
      assert.ok(!columns.includes(forbidden), forbidden);
    }
  });

  test("an idempotent replay queues nothing new; a duplicate key never sends twice", async () => {
    const headers = { "idempotency-key": randomUUID() };
    const body = contact();
    const first = await post("enquiries/contact", body, headers);
    const replay = await post("enquiries/contact", body, headers);
    assert.equal(first.status, 201);
    assert.equal(replay.status, 200);
    assert.equal(replay.json["data"].reference, first.json["data"].reference);
    assert.equal(
      (await outboxFor("enquiry_id", await enquiryId(first.json["data"].reference))).length,
      2,
    );

    const bookingHeaders = { "idempotency-key": randomUUID() };
    const bookingBody = booking();
    const b1 = await post("booking-requests", bookingBody, bookingHeaders);
    const b2 = await post("booking-requests", bookingBody, bookingHeaders);
    assert.equal(b1.status, 201);
    assert.equal(b2.status, 200);
    assert.equal(
      (await outboxFor("booking_request_id", await bookingId(b1.json["data"].reference))).length,
      2,
    );
  });

  test("nothing is queued when nothing is stored (validation, honeypot, PRICE_CHANGED)", async () => {
    const before = (await t.pool.query(`SELECT count(*)::int AS n FROM app.email_outbox`)).rows[0]
      .n;
    assert.equal((await post("enquiries/contact", contact({ email: "geen-adres" }))).status, 400);
    assert.equal((await post("enquiries/contact", { ...contact(), website: "bot" })).status, 201);
    const changed = await post("booking-requests", booking({ expectedTotalCents: 100 }));
    assert.equal(changed.status, 409);
    assert.equal(changed.json["error"].code, "PRICE_CHANGED");
    assert.equal(changed.json["error"].quote.totalCents, 39700);
    const after = (await t.pool.query(`SELECT count(*)::int AS n FROM app.email_outbox`)).rows[0].n;
    assert.equal(after, before);
  });
});

describe("the worker sends from the outbox", () => {
  test("internal mail to the fixed inbox with Reply-To; confirmation to the customer", async () => {
    const body = contact({ phone: "" });
    const response = await post("enquiries/contact", body);
    const { transport, sent } = fakeTransport();
    const result = await processBatch(appDb.db, transport, config);
    assert.deepEqual(result, { claimed: 2, sent: 2, retried: 0, failed: 0 });

    const internal = sent.find((m) => m.to === config.notificationTo)!;
    const confirmation = sent.find((m) => m.to === body.email)!;
    assert.equal(internal.replyTo, body.email);
    assert.equal(confirmation.replyTo, null);
    const reference = response.json["data"].reference as string;
    for (const value of [reference, body.name, body.email, body.subject, "Groeten, Sam"]) {
      assert.ok(internal.text.includes(value), value);
    }
    assert.ok(internal.subject.includes(reference));
    assert.ok(
      confirmation.text.includes(
        "Wij hebben je bericht goed ontvangen en nemen contact met je op.",
      ),
    );
    assert.ok(confirmation.text.includes(reference));

    const jobs = await outboxFor("enquiry_id", await enquiryId(reference));
    assert.deepEqual(
      jobs.map((j) => j.status),
      ["sent", "sent"],
    );
    // Nothing left: a second run sends nothing (no double delivery).
    const again = await processBatch(appDb.db, transport, config);
    assert.equal(again.claimed, 0);
    assert.equal(sent.length, 2);
  });

  test("the sender is always the business mailbox, never the customer", () => {
    const message = buildMessage(config, {
      to: "klant@example.be",
      replyTo: null,
      subject: "x",
      html: "<p>x</p>",
      text: "x",
      messageId: "<a@autowascenter.be>",
    });
    assert.deepEqual(message.from, { name: "Autowascenter", address: "info@autowascenter.be" });
  });

  test("business quote, gift card and booking: honest Dutch content", async () => {
    const quote = await post("enquiries/business-quote", businessQuote());
    const gift = await post("enquiries/gift-card", giftCard());
    const req = await post("booking-requests", booking());
    assert.equal(req.status, 201);
    const { transport, sent } = fakeTransport();
    await processBatch(appDb.db, transport, config);
    assert.equal(sent.length, 6);
    const by = (reference: string, internal: boolean) =>
      sent.find(
        (m) => m.subject.includes(reference) && (m.to === config.notificationTo) === internal,
      )!;

    const qRef = quote.json["data"].reference as string;
    assert.ok(
      by(qRef, false).text.includes(
        "Wij hebben je offerteaanvraag ontvangen en bekijken je aanvraag.",
      ),
    );
    for (const value of [
      "Voorbeeld BV",
      "Kim Voorbeeld",
      "Bestelwagens",
      "Maandelijkse serviceformule",
      "Maandelijks",
      "12",
    ]) {
      assert.ok(by(qRef, true).text.includes(value), value);
    }

    const gRef = gift.json["data"].reference as string;
    const giftMail = by(gRef, false);
    assert.ok(giftMail.text.includes("Dit is nog geen betaalde of aangemaakte cadeaubon."));
    assert.ok(giftMail.text.includes("75,00"));
    assert.doesNotMatch(
      giftMail.text,
      /\b(gekocht|betaling ontvangen|bon is betaald|cadeauboncode:)/i,
    );
    assert.ok(by(gRef, true).text.includes("er is niets betaald"));

    const bRef = req.json["data"].reference as string;
    for (const mail of [by(bRef, true), by(bRef, false)]) {
      assert.ok(
        mail.text.includes("Dit is een boekingsaanvraag, geen definitief bevestigde afspraak."),
      );
      // F4.16: the chosen start time, reserved but explicitly not confirmed.
      for (const value of [
        bRef,
        "Interieur",
        "Op locatie",
        "9000",
        "397,00",
        "Gekozen tijdstip (gereserveerd, nog niet bevestigd)",
        "09:00–10:30",
      ]) {
        assert.ok(mail.text.toLowerCase().includes(value.toLowerCase()), value);
      }
      assert.doesNotMatch(mail.subject, /bevestigd|gereserveerd/i);
    }
    assert.ok(
      by(bRef, false).text.includes(
        "Wij hebben je boekingsaanvraag ontvangen en het gekozen tijdstip voor je gereserveerd. Je afspraak is nog niet definitief bevestigd",
      ),
    );
    assert.equal(by(bRef, true).replyTo?.startsWith("alex+"), true);
  });

  test("requests survive a worker outage and are sent later", async () => {
    const references: string[] = [];
    for (let i = 0; i < 3; i++)
      references.push((await post("enquiries/contact", contact())).json["data"].reference);
    // No worker ran: everything is stored and pending.
    for (const reference of references) {
      const jobs = await outboxFor("enquiry_id", await enquiryId(reference));
      assert.deepEqual(
        jobs.map((j) => j.status),
        ["pending", "pending"],
      );
    }
    const { transport, sent } = fakeTransport();
    await processBatch(appDb.db, transport, config);
    assert.equal(sent.length, 6);
  });
});

describe("retries and failures", () => {
  test("a temporary SMTP failure is retried with exponential back-off, then sent", async () => {
    const response = await post("enquiries/contact", contact());
    const id = await enquiryId(response.json["data"].reference);
    const now = new Date();
    const failing = fakeTransport(() =>
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNECTION" }),
    );
    const r1 = await processBatch(appDb.db, failing.transport, config, { now });
    assert.deepEqual(r1, { claimed: 2, sent: 0, retried: 2, failed: 0 });
    const [row] = await t.db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.enquiryId, id))
      .limit(1);
    assert.equal(row?.status, "pending");
    assert.equal(row?.attempts, 1);
    assert.equal(row?.lastError, "ECONNECTION");
    assert.equal(row!.nextAttemptAt.getTime() - now.getTime(), 60_000);

    // Not due yet: nothing is claimed.
    assert.equal((await processBatch(appDb.db, failing.transport, config, { now })).claimed, 0);
    // Second failure doubles the delay.
    const later = new Date(now.getTime() + 61_000);
    await processBatch(appDb.db, failing.transport, config, { now: later });
    const [second] = await t.db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.enquiryId, id))
      .limit(1);
    assert.equal(second?.attempts, 2);
    assert.equal(second!.nextAttemptAt.getTime() - later.getTime(), 120_000);

    const ok = fakeTransport();
    const r3 = await processBatch(appDb.db, ok.transport, config, {
      now: new Date(later.getTime() + 121_000),
    });
    assert.equal(r3.sent, 2);
    assert.deepEqual(retryDelaySeconds(1), 60);
    assert.deepEqual(retryDelaySeconds(5), 960);
    assert.deepEqual(retryDelaySeconds(30), 6 * 3600);
  });

  test("a permanent refusal (5xx) is marked failed at once; attempts are capped", async () => {
    const r = await post("enquiries/contact", contact());
    const id = await enquiryId(r.json["data"].reference);
    const refused = fakeTransport(() =>
      Object.assign(new Error("550 mailbox unavailable for x@y"), {
        code: "EENVELOPE",
        responseCode: 550,
      }),
    );
    const result = await processBatch(appDb.db, refused.transport, config);
    assert.equal(result.failed, 2);
    const rows = await outboxFor("enquiry_id", id);
    assert.deepEqual(
      rows.map((j) => j.status),
      ["failed", "failed"],
    );
    const [stored] = await t.db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.enquiryId, id))
      .limit(1);
    assert.equal(stored?.lastError, "SMTP_550");

    await settleOutbox();
    const r2 = await post("enquiries/contact", contact());
    const id2 = await enquiryId(r2.json["data"].reference);
    const down = fakeTransport(() => Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    let now = new Date();
    for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
      await processBatch(appDb.db, down.transport, config, { now });
      now = new Date(now.getTime() + retryDelaySeconds(attempt) * 1000 + 1000);
    }
    assert.deepEqual(
      (await outboxFor("enquiry_id", id2)).map((j) => [j.status, j.attempts]),
      [
        ["failed", config.maxAttempts],
        ["failed", config.maxAttempts],
      ],
    );
  });

  test("a job whose worker died mid-send is taken again after its lock, with the same Message-ID", async () => {
    const r = await post("enquiries/contact", contact());
    const id = await enquiryId(r.json["data"].reference);
    const now = new Date();
    const claimed = await claimDueJobs(appDb.db, { limit: 10, now }); // …and the worker dies here
    assert.equal(claimed.length, 2);
    assert.equal((await claimDueJobs(appDb.db, { limit: 10, now })).length, 0);
    const { transport, sent } = fakeTransport();
    await processBatch(appDb.db, transport, config, { now: new Date(now.getTime() + 121_000) });
    assert.deepEqual(sent.map((m) => m.messageId).sort(), claimed.map((j) => j.messageId).sort());
    assert.deepEqual(
      (await outboxFor("enquiry_id", id)).map((j) => [j.status, j.attempts]),
      [
        ["sent", 2],
        ["sent", 2],
      ],
    );
  });

  test("two workers never claim the same job (FOR UPDATE SKIP LOCKED)", async () => {
    for (let i = 0; i < 5; i++) await post("enquiries/contact", contact());
    const second = createDatabase(t.url, { max: 2 });
    try {
      const [a, b] = await Promise.all([
        claimDueJobs(appDb.db, { limit: 6 }),
        claimDueJobs(second.db, { limit: 6 }),
      ]);
      const ids = [...a, ...b].map((j) => j.id);
      assert.equal(ids.length, 10);
      assert.equal(new Set(ids).size, 10);
    } finally {
      await second.close();
    }
  });

  test("an invalid stored recipient fails permanently, never reaching SMTP", async () => {
    const r = await post("enquiries/contact", contact());
    const id = await enquiryId(r.json["data"].reference);
    await t.db
      .update(enquiries)
      .set({ email: "victim@example.be\r\nBcc: list@example.be" })
      .where(eq(enquiries.id, id));
    const { transport, sent } = fakeTransport();
    const result = await processBatch(appDb.db, transport, config);
    // The internal notification still goes to the fixed inbox, but the bad Reply-To is refused;
    // the confirmation to the bad address is refused as well.
    assert.equal(result.failed, 2);
    assert.equal(sent.length, 0);
    const rows = (
      await t.pool.query(
        `SELECT template, last_error FROM app.email_outbox WHERE enquiry_id = $1 ORDER BY template::text`,
        [id],
      )
    ).rows;
    assert.deepEqual(rows, [
      { template: "contact_confirmation", last_error: "INVALID_TO" },
      { template: "contact_internal", last_error: "INVALID_REPLYTO" },
    ]);
  });

  test("worker logs hold ids and codes only: no addresses, content or secrets", async () => {
    const body = contact({ subject: "Geheim onderwerp", message: "Vertrouwelijke inhoud" });
    await post("enquiries/contact", body);
    const { log, lines } = recordingLogger();
    const leaky = fakeTransport(() =>
      Object.assign(
        new Error(`Invalid login: 535 ${config.user} ${SECRET_PASSWORD} ${body.email}`),
        {
          code: "EAUTH",
          responseCode: 535,
          response: `535 auth failed for ${config.user}`,
        },
      ),
    );
    await processBatch(appDb.db, leaky.transport, config, { log });
    const all = lines.join("\n");
    assert.ok(lines.length === 2 && all.includes("EAUTH_535"));
    for (const secret of [
      SECRET_PASSWORD,
      config.user,
      body.email,
      body.name,
      "Geheim onderwerp",
      "Vertrouwelijke",
    ]) {
      assert.ok(!all.includes(secret), secret);
    }
    const stored = (
      await t.pool.query(
        `SELECT string_agg(coalesce(last_error, ''), ' ') AS e FROM app.email_outbox`,
      )
    ).rows[0].e as string;
    assert.ok(!stored.includes(SECRET_PASSWORD) && !stored.includes("@"));
  });
});

describe("escaping and header safety", () => {
  test("form values are escaped in HTML and cannot add headers", async () => {
    const body = contact({
      name: `<script>alert("x")</script>`,
      subject: "Hallo\r\nBcc: list@example.be",
      message: `<img src=x onerror=alert(1)> & "quotes"`,
    });
    const response = await post("enquiries/contact", body);
    assert.equal(response.status, 201, JSON.stringify(response.json));
    const { transport, sent } = fakeTransport();
    await processBatch(appDb.db, transport, config);
    assert.equal(sent.length, 2);
    for (const mail of sent) {
      assert.ok(!mail.html.includes("<script>"));
      assert.ok(!mail.html.includes("<img src=x"));
      assert.ok(!/[\r\n]/.test(mail.subject), mail.subject);
      const built = buildMessage(config, mail);
      assert.ok(!/[\r\n]/.test(built.subject));
    }
    const internal = sent.find((m) => m.to === config.notificationTo)!;
    assert.ok(internal.html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
    assert.ok(
      internal.html.includes("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;"),
    );
    assert.ok(!internal.html.includes("<img"));
    assert.ok(!internal.html.includes("http"), "no external images, links or tracking");
  });

  test("escapeHtml, headerText and plainAddress", () => {
    assert.equal(
      escapeHtml(`<a href="x">'&'</a>`),
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
    assert.equal(headerText("a\r\nBcc: x@y.be\u2028z"), "a Bcc: x@y.be z");
    assert.equal(headerText("x".repeat(400)).length, 150);
    assert.equal(plainAddress(" Klant@Example.BE "), "klant@example.be");
    for (const bad of [
      "a@b.be\r\nBcc: x@y.be",
      "a@b.be, c@d.be",
      "a@b.be;c@d.be",
      "Naam <a@b.be>",
      '"x"@b.be',
      "a@b",
      "@b.be",
      "a b@c.be",
      "",
      null,
      42,
    ]) {
      assert.equal(plainAddress(bad), null, String(bad));
    }
    assert.throws(() =>
      buildMessage(config, {
        to: "a@b.be, c@d.be",
        subject: "x",
        html: "",
        text: "",
        messageId: "<x@y.be>",
      }),
    );
  });
});

describe("SMTP configuration and transport", () => {
  test("missing configuration is reported by name only; values are never described", () => {
    const env = readEnv({ SMTP_HOST: "smtp.hostinger.com", SMTP_USER: "info@autowascenter.be" });
    const result = emailConfig(env);
    assert.deepEqual(result, {
      ok: false,
      missing: ["SMTP_PASS", "SMTP_FROM_EMAIL", "SMTP_NOTIFICATION_TO"],
    });
    const full = readEnv({
      SMTP_HOST: "smtp.hostinger.com",
      SMTP_PORT: "465",
      SMTP_SECURE: "true",
      SMTP_USER: "info@autowascenter.be",
      SMTP_PASS: SECRET_PASSWORD,
      SMTP_FROM_EMAIL: "info@autowascenter.be",
      SMTP_NOTIFICATION_TO: "info@autowascenter.be",
    });
    assert.equal(emailConfig(full).ok, true);
    const described = JSON.stringify(describeEmailConfig(full));
    assert.ok(!described.includes(SECRET_PASSWORD) && !described.includes("info@"));
    assert.throws(() => readEnv({ SMTP_PORT: "587", SMTP_SECURE: "true" }), /SMTP_SECURE/);
    assert.throws(() => readEnv({ SMTP_PORT: "465", SMTP_SECURE: "false" }), /SMTP_SECURE/);
    assert.throws(
      () => readEnv({ SMTP_NOTIFICATION_TO: "a@b.be\r\nBcc: c@d.be" }),
      /SMTP_NOTIFICATION_TO/,
    );
    try {
      readEnv({ SMTP_PASS: "", SMTP_USER: SECRET_PASSWORD });
      assert.fail("should throw");
    } catch (error) {
      assert.ok(!String(error).includes(SECRET_PASSWORD), "errors never echo values");
    }
  });

  test("TLS: implicit on 465, STARTTLS required on 587, certificates always verified", () => {
    const ssl = smtpTransportOptions(config);
    assert.equal(ssl.secure, true);
    assert.equal(ssl.requireTLS, false);
    const starttls = smtpTransportOptions({ ...config, port: 587, secure: false });
    assert.equal(starttls.secure, false);
    assert.equal(starttls.requireTLS, true);
    for (const options of [ssl, starttls]) {
      assert.equal("rejectUnauthorized" in options.tls, false);
      assert.equal(options.tls.minVersion, "TLSv1.2");
      assert.ok(options.connectionTimeout <= 15_000 && options.socketTimeout <= 30_000);
    }
  });

  test("an unreachable SMTP server is a temporary failure", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const transport = createSmtpTransport({ ...config, host: "127.0.0.1", port, secure: false });
    try {
      await assert.rejects(transport.verify(), (error: unknown) => {
        const failure = classifySendError(error);
        assert.equal(failure.permanent, false);
        assert.equal(failure.code, "ESOCKET");
        return true;
      });
    } finally {
      transport.close();
    }
  });

  test("port 587 without STARTTLS: refused before any credentials are sent", async () => {
    const commands: string[] = [];
    const server: Server = createServer((socket) => {
      socket.write("220 fake.local ESMTP\r\n");
      socket.on("data", (data) => {
        for (const line of data.toString().split("\r\n").filter(Boolean)) {
          commands.push(line.split(" ")[0]!.toUpperCase());
          if (/^(EHLO|HELO)/i.test(line))
            socket.write("250-fake.local\r\n250 AUTH PLAIN LOGIN\r\n");
          else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
          else socket.write("250 ok\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const transport = createSmtpTransport({ ...config, host: "127.0.0.1", port, secure: false });
    try {
      await assert.rejects(transport.verify());
      assert.ok(commands.includes("EHLO"));
      assert.ok(!commands.includes("AUTH"), "never authenticates without TLS");
    } finally {
      transport.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("database rules of the outbox", () => {
  test("one source per job, one job per template and record", async () => {
    const r = await post("enquiries/contact", contact());
    const id = await enquiryId(r.json["data"].reference);
    await assert.rejects(
      t.db.execute(sql`INSERT INTO app.email_outbox (template, audience, enquiry_id, message_id)
                       VALUES ('contact_internal', 'business', ${id}, ${`<${randomUUID()}@x.be>`})`),
    );
    await assert.rejects(
      t.db.execute(sql`INSERT INTO app.email_outbox (template, audience, message_id)
                       VALUES ('contact_internal', 'business', ${`<${randomUUID()}@x.be>`})`),
    );
  });
});
