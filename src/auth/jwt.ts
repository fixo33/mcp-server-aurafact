import {
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
} from "jose";
import { logger } from "../observability/logger.js";

/** Conjunto de claves: remoto (producción) o local (tests). */
export type Jwks = ReturnType<typeof createRemoteJWKSet> | ReturnType<typeof createLocalJWKSet>;

/**
 * TTL del caché JWKS: refetch proactivo cada 10 min (rotaciones de clave del AS).
 * El backend Aurafact genera su clave RSA por proceso (el `kid` cambia en cada
 * restart); el TTL cubre rotaciones programadas y el refetch on-miss cubre restarts.
 */
export const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

/** Crea el JWKS remoto con caché (TTL de 10 min por rotación; cooldown de fetch 30 s). */
export function createJwks(url: string): Jwks {
  return createRemoteJWKSet(new URL(url), {
    cooldownDuration: 30_000,
    cacheMaxAge: JWKS_CACHE_TTL_MS,
  });
}

export interface JwtClaims {
  sub: string;
  emisorId: string | undefined;
  scopes: string[];
  iss: string;
  aud: string | string[];
  raw: Record<string, unknown>;
}

/** Causa normalizada del rechazo (distinguible en logs con LOG_LEVEL=debug). */
export type TokenRejectCause =
  | "kid-not-in-jwks"
  | "signature"
  | "exp"
  | "nbf"
  | "iss"
  | "aud"
  | "jwks-fetch"
  | "malformed"
  | "other";

export class InvalidTokenError extends Error {
  readonly causeCode: TokenRejectCause;
  readonly kid: string | undefined;

  constructor(detail: string, causeCode: TokenRejectCause = "other", kid?: string) {
    super(`invalid_token: ${detail}`);
    this.name = "InvalidTokenError";
    this.causeCode = causeCode;
    this.kid = kid;
  }
}

/** Clasifica el error de verificación en una causa estable para logs/métricas. */
export function classifyVerifyError(err: unknown): TokenRejectCause {
  if (!(err instanceof Error)) return "other";
  const msg = err.message;
  if (err.name === "JWKSNoMatchingKey" || msg.includes("no applicable key found")) {
    return "kid-not-in-jwks";
  }
  if (err.name === "JWTExpired" || msg.includes('"exp"')) return "exp";
  if (msg.includes('"nbf"')) return "nbf";
  if (msg.includes('"iss"')) return "iss";
  if (msg.includes('"aud"')) return "aud";
  if (err.name === "JWSSignatureVerificationFailed" || msg.includes("signature verification failed")) {
    return "signature";
  }
  if (err.name === "JWKSTimeout" || msg.includes("JSON Web Key Set")) return "jwks-fetch";
  if (err.name === "JWTInvalid" || err.name === "JWSInvalid") return "malformed";
  return "other";
}

export type ScopeClaim = string | string[] | undefined;

export function parseScopes(claim: ScopeClaim): string[] {
  if (Array.isArray(claim)) return claim.map(String);
  if (typeof claim === "string") {
    return claim.split(/\s+/).filter(Boolean);
  }
  return [];
}

export interface VerifyOptions {
  jwks: Jwks;
  issuer: string;
  audiences: string[];
}

/**
 * Verifica un JWT (RS256 contra JWKS): firma, iss, aud, exp, nbf.
 * Extrae sub, emisor_id y scope.
 *
 * Refetch de JWKS (story-972): si el `kid` del token no existe en el JWKS
 * cacheado (p. ej. el backend reinició y regeneró su clave RSA), refetch
 * inmediato y reintento único de la verificación. jose solo reintenta tras el
 * cooldown (30 s), lo que dejaba 401 persistentes justo después de un restart.
 */
export async function verifyAccessToken(
  token: string,
  opts: VerifyOptions,
): Promise<JwtClaims> {
  let payload: Record<string, unknown>;
  try {
    payload = await verifyWithJwks(token, opts);
  } catch (err) {
    if (isJwksNoMatchingKey(err) && hasReload(opts.jwks)) {
      logger.debug(
        { kind: "jwks-refetch", kid: headerKid(token) },
        "kid del token no está en el JWKS cacheado: refetch y reintento",
      );
      try {
        await opts.jwks.reload();
        payload = await verifyWithJwks(token, opts);
      } catch (retryErr) {
        throw toInvalidTokenError(retryErr, token);
      }
    } else {
      throw toInvalidTokenError(err, token);
    }
  }

  const sub = payload.sub;
  if (typeof sub !== "string" || sub.length === 0) {
    throw new InvalidTokenError("el token no incluye sub", "malformed");
  }

  const emisorRaw = payload["emisor_id"] ?? payload["emisorId"];
  const emisorId = typeof emisorRaw === "string" ? emisorRaw : undefined;

  const scopes = parseScopes((payload["scope"] ?? payload["scopes"]) as ScopeClaim);

  return {
    sub,
    emisorId,
    scopes,
    iss: String(payload.iss ?? opts.issuer),
    aud: (payload.aud ?? opts.audiences) as string | string[],
    raw: payload,
  };
}

/** Divide una lista de scopes (claim) y comprueba si cubre los requeridos. */
export function hasScopes(
  granted: string[],
  required: string[],
): { ok: boolean; missing: string[] } {
  const grantedSet = new Set(granted);
  const missing = required.filter((r) => !grantedSet.has(r));
  return { ok: missing.length === 0, missing };
}

async function verifyWithJwks(
  token: string,
  opts: VerifyOptions,
): Promise<Record<string, unknown>> {
  const result = await jwtVerify(token, opts.jwks, {
    issuer: opts.issuer,
    audience: opts.audiences,
    clockTolerance: 5,
  });
  return result.payload as Record<string, unknown>;
}

function isJwksNoMatchingKey(err: unknown): boolean {
  return err instanceof Error && err.name === "JWKSNoMatchingKey";
}

/** jose expone `.reload` solo en el JWKS remoto (createRemoteJWKSet). */
function hasReload(jwks: Jwks): jwks is Jwks & { reload: () => Promise<void> } {
  return typeof (jwks as { reload?: unknown }).reload === "function";
}

function headerKid(token: string): string | undefined {
  try {
    const kid = decodeProtectedHeader(token).kid;
    return typeof kid === "string" ? kid : undefined;
  } catch {
    return undefined;
  }
}

function toInvalidTokenError(err: unknown, token: string): InvalidTokenError {
  const cause = classifyVerifyError(err);
  const kid = headerKid(token);
  logger.debug(
    {
      kind: "token-rejected",
      cause,
      kid,
      detail: err instanceof Error ? err.message : String(err),
    },
    "token rechazado en la verificación",
  );
  if (err instanceof InvalidTokenError) return err;
  return new InvalidTokenError(
    err instanceof Error ? err.message : "verification failed",
    cause,
    kid,
  );
}
