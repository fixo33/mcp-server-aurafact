import { describe, expect, it } from "vitest";
import { authorizationServerMetadata, protectedResourceMetadata, wwwAuthenticate } from "../src/auth/metadata.js";
import { loadConfig, SCOPES_SUPPORTED } from "../src/config.js";
import { ISSUER_LOCAL, metadataFixture } from "./fixtures/oauth-server-metadata.js";

const cfg = {
  ...loadConfig(),
  issuer: ISSUER_LOCAL,
  resourceUrl: "http://localhost:8080",
};

describe("authorizationServerMetadata (spec /.well-known/oauth-authorization-server)", () => {
  it("coincide exactamente con el spec de Aurafact", () => {
    expect(authorizationServerMetadata(cfg)).toEqual(metadataFixture(ISSUER_LOCAL));
  });

  it("deriva los endpoints del issuer base", () => {
    const meta = authorizationServerMetadata(cfg);
    expect(meta.authorization_endpoint).toBe(`${ISSUER_LOCAL}/oauth2/authorize`);
    expect(meta.token_endpoint).toBe(`${ISSUER_LOCAL}/oauth2/token`);
    expect(meta.registration_endpoint).toBe(`${ISSUER_LOCAL}/oauth2/register`);
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("usa el catálogo ApiScopes completo (signatures/ats declaradas)", () => {
    const scopes = authorizationServerMetadata(cfg).scopes_supported;
    expect(scopes).toContain("signatures:read");
    expect(scopes).toContain("ats:write");
    expect(scopes).toContain("keys:manage");
  });
});

describe("protectedResourceMetadata (RFC 9728)", () => {
  it("anuncia el resource con su metadata", () => {
    const meta = protectedResourceMetadata({
      ...cfg,
      audiences: ["https://mcp.test"],
    });
    expect(meta.resource).toBe("http://localhost:8080");
    expect(meta.authorization_servers).toEqual([ISSUER_LOCAL]);
    expect(meta.bearer_methods_supported).toEqual(["header"]);
    expect(SCOPES_SUPPORTED.length).toBeGreaterThan(10);
  });
});

describe("wwwAuthenticate", () => {
  it("401 sin token incluye resource_metadata", () => {
    const header = wwwAuthenticate(cfg);
    expect(header).toContain("resource_metadata=\"http://localhost:8080/.well-known/oauth-protected-resource\"");
  });

  it("401 con token inválido añade error=invalid_token", () => {
    const header = wwwAuthenticate(cfg, "invalid_token");
    expect(header).toContain("error=\"invalid_token\"");
  });
});
