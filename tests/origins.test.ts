import { describe, expect, it } from "vitest";
import { isOriginAllowed } from "../src/chat/origins.js";

const ALLOWED = [
  "https://app-camin-rehearsal.vercel.app",
  "http://localhost:*",
  "http://127.0.0.1:*",
];

describe("isOriginAllowed", () => {
  it("allows exact production origin and localhost/127.0.0.1 with any port", () => {
    expect(isOriginAllowed("https://app-camin-rehearsal.vercel.app", ALLOWED)).toBe(true);
    expect(isOriginAllowed("https://APP-CAMIN-REHEARSAL.vercel.app", ALLOWED)).toBe(true);
    expect(isOriginAllowed("http://localhost:3000", ALLOWED)).toBe(true);
    expect(isOriginAllowed("http://localhost:8080", ALLOWED)).toBe(true);
    expect(isOriginAllowed("http://localhost", ALLOWED)).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1:5173", ALLOWED)).toBe(true);
  });

  it("rejects empty, null, malformed, or unlisted origins including suffix/protocol spoofing", () => {
    expect(isOriginAllowed(undefined, ALLOWED)).toBe(false);
    expect(isOriginAllowed("", ALLOWED)).toBe(false);
    expect(isOriginAllowed("null", ALLOWED)).toBe(false);
    expect(isOriginAllowed("not-a-url", ALLOWED)).toBe(false);
    expect(isOriginAllowed("http://app-camin-rehearsal.vercel.app", ALLOWED)).toBe(false);
    expect(isOriginAllowed("https://app-camin-rehearsal.vercel.app.evil.com", ALLOWED)).toBe(false);
    expect(isOriginAllowed("https://evil.example.com", ALLOWED)).toBe(false);
    expect(isOriginAllowed("https://localhost:3000", ALLOWED)).toBe(false);
  });
});
