import { describe, expect, it } from "vitest";
import { setupTestKeys, signToken } from "./helpers.js";
import { hasScopes, InvalidTokenError, parseScopes, verifyAccessToken } from "../src/auth/jwt.js";

describe("verifyAccessToken (jose + JWKS local)", () => {
  it("verifica un JWT válido y extrae sub/emisor_id/scopes", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { scopes: ["profile:read", "invoices:read"] });
    const claims = await verifyAccessToken(token, {
      jwks: keys.jwks,
      issuer: keys.issuer,
      audiences: keys.audiences,
    });
    expect(claims.sub).toBe("user-1");
    expect(claims.emisorId).toBe("EMISOR-1");
    expect(claims.scopes).toEqual(["profile:read", "invoices:read"]);
  });

  it("rechaza issuer/audience distintos", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { issuer: "https://otro.as", audience: "https://otro.re" });
    await expect(
      verifyAccessToken(token, { jwks: keys.jwks, issuer: keys.issuer, audiences: keys.audiences }),
    ).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rechaza tokens vencidos", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { expiresIn: "-10m" });
    await expect(
      verifyAccessToken(token, { jwks: keys.jwks, issuer: keys.issuer, audiences: keys.audiences }),
    ).rejects.toBeInstanceOf(InvalidTokenError);
  });
});

describe("scopes", () => {
  it("parsea claim de scope separado por espacios", () => {
    expect(parseScopes("invoices:read invoices:write")).toEqual(["invoices:read", "invoices:write"]);
    expect(parseScopes(["a", "b"])).toEqual(["a", "b"]);
    expect(parseScopes(undefined)).toEqual([]);
  });

  it("hasScopes detecta los faltantes", () => {
    expect(hasScopes(["profile:read"], ["profile:read"])).toEqual({ ok: true, missing: [] });
    expect(hasScopes(["profile:read"], ["profile:read", "invoices:write"])).toEqual({
      ok: false,
      missing: ["invoices:write"],
    });
  });
});
