import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const validProdEnv = {
  NODE_ENV: "production",
  PORT: "8080",
  DATABASE_URL: "postgresql://postgres:pass@localhost:5432/p48",
  SESSION_SECRET: "a-very-long-production-secret-at-least-32-chars",
};

describe("loadConfig", () => {
  it("throws ConfigError in production when SESSION_SECRET is missing or whitespace", () => {
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: undefined })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: "   " })).toThrow(ConfigError);
  });

  it("throws ConfigError in production when SESSION_SECRET is shorter than 32 chars", () => {
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: "too-short" })).toThrow(ConfigError);
  });

  it("throws ConfigError in non-production when SESSION_SECRET is missing (no hardcoded fallback)", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://postgres:pass@localhost:5432/p48",
      })
    ).toThrow(ConfigError);
  });

  it("throws ConfigError when DATABASE_URL is missing", () => {
    expect(() => loadConfig({ ...validProdEnv, DATABASE_URL: "" })).toThrow(ConfigError);
  });

  it("throws ConfigError when PORT is invalid", () => {
    expect(() => loadConfig({ ...validProdEnv, PORT: "abc" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validProdEnv, PORT: "0" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validProdEnv, PORT: "70000" })).toThrow(ConfigError);
  });

  it("defaults port to 3000 and binds to 0.0.0.0", () => {
    const cfg = loadConfig({
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://postgres:pass@localhost:5432/p48",
      SESSION_SECRET: "dev-secret-value",
    });
    expect(cfg.port).toBe(3000);
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.isProduction).toBe(false);
  });

  it("parses custom port and production flag", () => {
    const cfg = loadConfig(validProdEnv);
    expect(cfg.port).toBe(8080);
    expect(cfg.isProduction).toBe(true);
    expect(cfg.loginRateLimitMax).toBe(10);
    expect(cfg.workerIntervalMs).toBe(60000);
  });
});
