import net from "node:net";
import tls from "node:tls";
import type { Pool } from "pg";
import type { SmtpConfig } from "../config.js";

export type EmailKind = "ticket_confirmation" | "agent_reply";

export interface EmailOutboxRecord {
  id: string;
  conversationId: string | null;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  kind: EmailKind;
  deliveryMode: "smtp" | "outbox";
  status: "sent" | "queued" | "failed";
  errorMessage: string | null;
  createdAt: string;
  sentAt: string | null;
}

const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;

export function validateEmailAddress(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  if (/[\r\n\0]/.test(raw)) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 254) {
    return null;
  }
  if (!EMAIL_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function sanitizeEmailHeader(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, " ").trim();
}

function sendViaSmtp(
  smtp: SmtpConfig,
  params: { to: string; subject: string; bodyText: string }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = smtp.secure
      ? tls.connect({ host: smtp.host, port: smtp.port, servername: smtp.host })
      : net.connect({ host: smtp.host, port: smtp.port });

    socket.setTimeout(10_000);

    const steps: string[] = [
      `EHLO p48-live-chat.local`,
      ...(smtp.user
        ? [
            `AUTH PLAIN ${Buffer.from(`\0${smtp.user}\0${smtp.pass}`).toString("base64")}`,
          ]
        : []),
      `MAIL FROM:<${smtp.from}>`,
      `RCPT TO:<${params.to}>`,
      `DATA`,
      [
        `From: <${smtp.from}>`,
        `To: <${params.to}>`,
        `Subject: ${params.subject}`,
        `Content-Type: text/plain; charset=UTF-8`,
        `MIME-Version: 1.0`,
        ``,
        params.bodyText.replace(/\r?\n\./g, "\r\n.."),
        `.`,
      ].join("\r\n"),
      `QUIT`,
    ];

    let stepIndex = 0;
    let buffer = "";

    const cleanup = () => {
      socket.removeAllListeners();
      socket.destroy();
    };

    socket.on("timeout", () => {
      cleanup();
      reject(new Error("SMTP timeout"));
    });

    socket.on("error", (err) => {
      cleanup();
      reject(err);
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) {
          continue;
        }
        const code = Number(line.slice(0, 3));
        if (!Number.isFinite(code) || code >= 400) {
          cleanup();
          reject(new Error(`SMTP error: ${line}`));
          return;
        }
        if (stepIndex < steps.length) {
          socket.write(`${steps[stepIndex]}\r\n`);
          stepIndex += 1;
        } else {
          cleanup();
          resolve();
          return;
        }
      }
    });
  });
}

export async function sendNotificationEmail(
  pool: Pool,
  params: {
    conversationId?: string | null;
    recipientEmail: string;
    subject: string;
    bodyText: string;
    kind: EmailKind;
  },
  smtp: SmtpConfig | null
): Promise<{
  ok: boolean;
  outboxId: string;
  deliveryMode: "smtp" | "outbox";
  status: "sent" | "queued" | "failed";
}> {
  const safeRecipient = validateEmailAddress(params.recipientEmail);
  if (!safeRecipient) {
    throw new Error("Invalid recipient email address");
  }
  const safeSubject = sanitizeEmailHeader(params.subject).slice(0, 200);
  const safeBody = params.bodyText.replace(/\0/g, "").trim();

  if (!smtp) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO email_outbox (
         conversation_id, recipient_email, subject, body_text, kind, delivery_mode, status
       )
       VALUES ($1, $2, $3, $4, $5, 'outbox', 'queued')
       RETURNING id`,
      [params.conversationId ?? null, safeRecipient, safeSubject, safeBody, params.kind]
    );
    return {
      ok: true,
      outboxId: rows[0]!.id,
      deliveryMode: "outbox",
      status: "queued",
    };
  }

  let status: "sent" | "failed" = "sent";
  let errorMessage: string | null = null;
  try {
    await sendViaSmtp(smtp, {
      to: safeRecipient,
      subject: safeSubject,
      bodyText: safeBody,
    });
  } catch (err) {
    status = "failed";
    errorMessage = err instanceof Error ? err.message : "SMTP send error";
  }

  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO email_outbox (
       conversation_id, recipient_email, subject, body_text, kind, delivery_mode, status, error_message, sent_at
     )
     VALUES ($1, $2, $3, $4, $5, 'smtp', $6, $7, $8)
     RETURNING id`,
    [
      params.conversationId ?? null,
      safeRecipient,
      safeSubject,
      safeBody,
      params.kind,
      status,
      errorMessage,
      status === "sent" ? new Date() : null,
    ]
  );

  return {
    ok: status === "sent",
    outboxId: rows[0]!.id,
    deliveryMode: "smtp",
    status,
  };
}

export async function listConversationEmails(
  pool: Pool,
  conversationId: string | null,
  outboxId?: string
): Promise<EmailOutboxRecord[]> {
  const { rows } = outboxId
    ? await pool.query<{
        id: string;
        conversation_id: string | null;
        recipient_email: string;
        subject: string;
        body_text: string;
        kind: EmailKind;
        delivery_mode: "smtp" | "outbox";
        status: "sent" | "queued" | "failed";
        error_message: string | null;
        created_at: Date | string;
        sent_at: Date | string | null;
      }>(
        `SELECT id, conversation_id, recipient_email, subject, body_text, kind,
                delivery_mode, status, error_message, created_at, sent_at
         FROM email_outbox
         WHERE id = $1
         ORDER BY created_at ASC`,
        [outboxId]
      )
    : await pool.query<{
        id: string;
        conversation_id: string | null;
        recipient_email: string;
        subject: string;
        body_text: string;
        kind: EmailKind;
        delivery_mode: "smtp" | "outbox";
        status: "sent" | "queued" | "failed";
        error_message: string | null;
        created_at: Date | string;
        sent_at: Date | string | null;
      }>(
        `SELECT id, conversation_id, recipient_email, subject, body_text, kind,
                delivery_mode, status, error_message, created_at, sent_at
         FROM email_outbox
         WHERE conversation_id = $1
         ORDER BY created_at ASC`,
        [conversationId]
      );

  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    recipientEmail: r.recipient_email,
    subject: r.subject,
    bodyText: r.body_text,
    kind: r.kind,
    deliveryMode: r.delivery_mode,
    status: r.status,
    errorMessage: r.error_message,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
    sentAt: r.sent_at
      ? r.sent_at instanceof Date
        ? r.sent_at.toISOString()
        : new Date(r.sent_at).toISOString()
      : null,
  }));
}
