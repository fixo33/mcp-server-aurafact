export const VERSION = "0.1.1";

export interface AppConfig {
  port: number;
  nodeEnv: string;
  apiBaseUrl: string;
  jwksUrl: string;
  resourceUrl: string;
  issuer: string;
  audiences: string[];
  logLevel: string;
  sentryDsn: string | undefined;
  // Límites
  maxPayloadBytes: number;
  toolTimeoutMs: number;
  responseMaxBytes: number;
  sessionTtlMs: number;
  maxSessionsPerUser: number;
  requestsPerMinute: number;
  writeRequestsPerMinute: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const audiences = (env.MCP_AUDIENCES ??
    "https://mcp.aurafact.com,https://api.aurafact.com")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    port: Number(env.PORT ?? 8080),
    nodeEnv: env.NODE_ENV ?? "development",
    apiBaseUrl: env.AURAFACT_API_URL ?? "https://api.aurafact.com",
    jwksUrl: env.JWKS_URL ?? "https://api.aurafact.com/.well-known/jwks.json",
    resourceUrl: env.MCP_RESOURCE_URL ?? "https://mcp.aurafact.com",
    issuer: env.MCP_ISSUER ?? "https://api.aurafact.com",
    audiences: audiences.length > 0 ? audiences : ["https://api.aurafact.com"],
    logLevel: env.LOG_LEVEL ?? "info",
    sentryDsn: env.SENTRY_DSN || undefined,
    maxPayloadBytes: 256 * 1024,
    toolTimeoutMs: 25_000,
    responseMaxBytes: 8 * 1024,
    sessionTtlMs: 30 * 60 * 1000,
    maxSessionsPerUser: 5,
    requestsPerMinute: 120,
    writeRequestsPerMinute: 20,
  };
}

/** Scopes soportados por el resource server (deben coincidir con los del AS). */
export const SCOPES_SUPPORTED = [
  "profile:read",
  "invoices:read",
  "invoices:write",
  "invoices:cancel",
  "clients:read",
  "clients:write",
  "products:read",
  "products:write",
  "proformas:read",
  "proformas:write",
  "recurring:read",
  "recurring:write",
  "webhooks:manage",
  "sri:lookup",
  "stats:read",
] as const;
