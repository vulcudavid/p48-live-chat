import type { FastifyReply } from "fastify";

function parseOrigin(raw: string): { protocol: string; hostname: string; port: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      return null;
    }
    return {
      protocol: url.protocol.toLowerCase(),
      hostname: url.hostname.toLowerCase(),
      port: url.port,
    };
  } catch {
    return null;
  }
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[]
): boolean {
  if (!origin) {
    return false;
  }
  const trimmed = origin.trim();
  if (!trimmed || trimmed === "null") {
    return false;
  }

  const parsed = parseOrigin(trimmed);
  if (!parsed) {
    return false;
  }

  for (const patternRaw of allowedOrigins) {
    const pattern = patternRaw.trim();
    if (!pattern) {
      continue;
    }

    if (pattern.endsWith(":*")) {
      const basePattern = pattern.slice(0, -2);
      const parsedBase = parseOrigin(basePattern);
      if (
        parsedBase &&
        parsed.protocol === parsedBase.protocol &&
        parsed.hostname === parsedBase.hostname
      ) {
        return true;
      }
      continue;
    }

    const parsedAllowed = parseOrigin(pattern);
    if (
      parsedAllowed &&
      parsed.protocol === parsedAllowed.protocol &&
      parsed.hostname === parsedAllowed.hostname &&
      parsed.port === parsedAllowed.port
    ) {
      return true;
    }
  }

  return false;
}

export function applyWidgetCorsHeaders(reply: FastifyReply, origin: string): void {
  reply.header("Access-Control-Allow-Origin", origin);
  reply.header("Vary", "Origin");
  reply.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  reply.header("Access-Control-Allow-Headers", "Content-Type, X-Workspace-Key, X-Visitor-Token");
}
