export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  secure: boolean;
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  host: "0.0.0.0";
  port: number;
  databaseUrl: string;
  sessionSecret: string;
  loginRateLimitMax: number;
  widgetRateLimitMax: number;
  workerIntervalMs: number;
  agentHeartbeatTimeoutMs: number;
  smtp: SmtpConfig | null;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? "development").trim() || "development";
  const isProduction = nodeEnv === "production";

  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) {
    throw new ConfigError("DATABASE_URL is required");
  }

  const sessionSecret = (env.SESSION_SECRET ?? "").trim();
  if (!sessionSecret) {
    throw new ConfigError("SESSION_SECRET is required and has no fallback");
  }
  if (isProduction && sessionSecret.length < 32) {
    throw new ConfigError("SESSION_SECRET must be at least 32 characters in production");
  }

  const port = parsePositiveInt(env.PORT, 3000, "PORT");
  if (port > 65535) {
    throw new ConfigError("PORT must be between 1 and 65535");
  }

  const loginRateLimitMax = parsePositiveInt(env.LOGIN_RATE_LIMIT_MAX, 10, "LOGIN_RATE_LIMIT_MAX");
  const widgetRateLimitMax = parsePositiveInt(env.WIDGET_RATE_LIMIT_MAX, 60, "WIDGET_RATE_LIMIT_MAX");
  const workerIntervalMs = parsePositiveInt(env.WORKER_INTERVAL_MS, 60000, "WORKER_INTERVAL_MS");
  const agentHeartbeatTimeoutMs = parsePositiveInt(
    env.AGENT_HEARTBEAT_TIMEOUT_MS,
    30000,
    "AGENT_HEARTBEAT_TIMEOUT_MS"
  );

  const smtpHost = (env.SMTP_HOST ?? "").trim();
  const smtp: SmtpConfig | null = smtpHost
    ? {
        host: smtpHost,
        port: parsePositiveInt(env.SMTP_PORT, 587, "SMTP_PORT"),
        user: (env.SMTP_USER ?? "").trim(),
        pass: env.SMTP_PASS ?? "",
        from: (env.SMTP_FROM ?? "support@p48.local").trim(),
        secure: (env.SMTP_SECURE ?? "").trim().toLowerCase() === "true",
      }
    : null;

  return {
    nodeEnv,
    isProduction,
    host: "0.0.0.0",
    port,
    databaseUrl,
    sessionSecret,
    loginRateLimitMax,
    widgetRateLimitMax,
    workerIntervalMs,
    agentHeartbeatTimeoutMs,
    smtp,
  };
}
