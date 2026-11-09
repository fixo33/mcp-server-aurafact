import { describe, expect, it } from "vitest";
import { RATE_LIMIT_ERROR, RateLimiter } from "../src/middleware/rate-limit.js";

describe("RateLimiter", () => {
  it("permite bajo el límite y lo bloquea a partir de él", () => {
    const limiter = new RateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < 120; i += 1) {
      expect(limiter.hit("req:s1", 120, now + i).allowed).toBe(true);
    }
    expect(limiter.hit("req:s1", 120, now + 120).allowed).toBe(false);
    expect(limiter.hit("req:s1", 120, now + 121).allowed).toBe(false);
  });

  it("reinicia la ventana en el nuevo intervalo de 60 s", () => {
    const limiter = new RateLimiter();
    const base = 1_000_000 - (1_000_000 % 60_000);
    for (let i = 0; i < 120; i += 1) limiter.hit("write:s1", 120, base + i);
    expect(limiter.hit("write:s1", 120, base).allowed).toBe(false);
    expect(limiter.hit("write:s1", 120, base + 60_000).allowed).toBe(true);
  });

  it("claves distintas llevan ventanas independientes", () => {
    const limiter = new RateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < 120; i += 1) limiter.hit("req:a", 120, now);
    expect(limiter.hit("req:a", 120, now).allowed).toBe(false);
    expect(limiter.hit("req:b", 120, now).allowed).toBe(true);
  });

  it("RATE_LIMIT_ERROR tiene code + remediation", () => {
    expect(RATE_LIMIT_ERROR.code).toBe("RATE_LIMITED");
    expect(RATE_LIMIT_ERROR.remediation.length).toBeGreaterThan(10);
  });
});
