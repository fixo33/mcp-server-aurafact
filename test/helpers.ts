import {
  generateKeyPair,
  exportJWK,
  importJWK,
  SignJWT,
  createLocalJWKSet,
  type JWK,
  type KeyLike,
} from "jose";
import type { Jwks } from "../src/auth/jwt.js";

export interface TestKeys {
  jwks: Jwks;
  /** JWK pública (con kid/alg) para servir en un JWKS local (tests e2e). */
  publicJwk: JWK;
  privateJwk: JWK;
  kid: string;
  issuer: string;
  audiences: string[];
}

export async function setupTestKeys(
  issuer = "https://auth.test",
  audiences = ["https://mcp.test", issuer],
): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const pub = (await exportJWK(publicKey)) as JWK;
  const priv = (await exportJWK(privateKey)) as JWK;
  const kid = "test-key-1";
  pub.kid = kid;
  pub.alg = "RS256";
  priv.kid = kid;
  priv.alg = "RS256";
  return {
    jwks: createLocalJWKSet({ keys: [pub] }),
    publicJwk: pub,
    privateJwk: priv,
    kid,
    issuer,
    audiences,
  };
}

export interface TokenOptions {
  sub?: string;
  emisorId?: string;
  scopes?: string | string[];
  audience?: string | string[];
  issuer?: string;
  expiresIn?: string;
  notBefore?: string;
  kid?: string;
  additional?: Record<string, unknown>;
}

/** Firma un access token RS256 con los claims del conector de Aurafact. */
export async function signToken(keys: TestKeys, opts: TokenOptions = {}): Promise<string> {
  const audience = opts.audience ?? keys.audiences[0]!;
  const builder = new SignJWT({
    emisor_id: opts.emisorId ?? "EMISOR-1",
    scope:
      typeof opts.scopes === "string"
        ? opts.scopes
        : (opts.scopes ?? ["profile:read"]).join(" "),
    ...opts.additional,
  })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? keys.kid })
    .setIssuedAt()
    .setIssuer(opts.issuer ?? keys.issuer)
    .setAudience(audience as never)
    .setSubject(opts.sub ?? "user-1");
  if (opts.expiresIn) builder.setExpirationTime(opts.expiresIn);
  if (opts.notBefore) builder.setNotBefore(opts.notBefore);
  const privateKey = (await importJWK({ ...keys.privateJwk, alg: "RS256" }, "RS256")) as KeyLike;
  return builder.sign(privateKey);
}

/** Fetch mock para el REST de Aurafact: rutas JSON simples. */
export function mockApiFetch(handler: (url: URL, init: RequestInit) => unknown): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    let data: unknown;
    try {
      data = handler(url, init);
    } catch (err) {
      return new Response(JSON.stringify({ code: "MOCK_ERROR", message: String(err) }), {
        status: 500,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify(data), { status: 200, headers: JSON_HEADERS });
  }) as unknown as typeof fetch;
}

interface RouteSpec {
  status?: number;
  body?: unknown;
}

/** Fetch mock con tabla de rutas (estado definible; default 200). */
export function mockRouteFetch(
  routes: Record<string, RouteSpec>,
  onCall?: (url: URL, init: RequestInit) => void,
): typeof fetch & { calls: Array<{ method: string; url: URL; init: RequestInit }> } {
  const calls: Array<{ method: string; url: URL; init: RequestInit }> = [];
  fn.calls = calls;
  return fn;

  function fn(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input));
    const method = String((input as Request).method ?? init.method ?? "GET");
    calls.push({ method, url, init });
    onCall?.(url, init);
    const route = routes[url.pathname] ?? routes[`ANY ${method}`];
    if (!route) {
      return Promise.resolve(
        new Response(JSON.stringify({ code: "NOT_MOCKED", message: url.pathname }), {
          status: 404,
          headers: JSON_HEADERS,
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: JSON_HEADERS,
      }),
    );
  }
}

export const JSON_HEADERS = { "Content-Type": "application/json" } as const;