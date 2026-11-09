/**
 * Fixture de la metadata del Authorization Server capturada en
 * `/.well-known/oauth-authorization-server` (spec de Aurafact, RFC 8414).
 * Los endpoints se derivan del issuer base.
 */
export const ISSUER_LOCAL = "http://localhost:8081";

export function metadataFixture(issuer: string = ISSUER_LOCAL): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth2/authorize`,
    token_endpoint: `${issuer}/oauth2/token`,
    registration_endpoint: `${issuer}/oauth2/register`,
    revocation_endpoint: `${issuer}/oauth2/revoke`,
    userinfo_endpoint: `${issuer}/oauth2/userinfo`,
    scopes_supported: [
      "proformas:read",
      "proformas:write",
      "webhooks:manage",
      "products:read",
      "clients:write",
      "signatures:read",
      "clients:read",
      "stats:read",
      "ats:read",
      "recurring:read",
      "keys:manage",
      "ats:write",
      "signatures:write",
      "recurring:write",
      "invoices:write",
      "profile:read",
      "invoices:read",
      "sri:lookup",
      "invoices:cancel",
      "products:write",
    ],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    resource_indicators_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}
