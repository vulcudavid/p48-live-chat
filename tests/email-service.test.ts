import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runMigrations } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import {
  listConversationEmails,
  sendNotificationEmail,
  validateEmailAddress,
} from "../src/notifications/email.js";

const dbUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("Email service: strict validation (anti header-injection) & DB outbox fallback (D-005)", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("validates email addresses strictly and blocks CRLF header injection", () => {
    expect(validateEmailAddress("Student.Test@example.com")).toBe("student.test@example.com");
    expect(validateEmailAddress("bad\r\nBcc: evil@attacker.com")).toBeNull();
    expect(validateEmailAddress("bad\n@example.com")).toBeNull();
    expect(validateEmailAddress("bad@example")).toBeNull();
    expect(validateEmailAddress("not-an-email")).toBeNull();
    expect(validateEmailAddress("a,b@example.com")).toBeNull();
  });

  it("persists email to email_outbox when SMTP is not configured and sanitizes subject headers", async () => {
    const res = await sendNotificationEmail(
      pool,
      {
        recipientEmail: "vizitator@example.com",
        subject: "Confirmare tichet\r\nBcc: evil@example.com",
        bodyText: "Am primit mesajul tău.",
        kind: "ticket_confirmation",
      },
      null
    );

    expect(res.ok).toBe(true);
    expect(res.deliveryMode).toBe("outbox");
    expect(res.status).toBe("queued");

    const rows = await listConversationEmails(pool, null, res.outboxId);
    expect(rows[0]?.subject).not.toContain("\r");
    expect(rows[0]?.subject).not.toContain("\n");
    expect(rows[0]?.recipientEmail).toBe("vizitator@example.com");
  });
});
