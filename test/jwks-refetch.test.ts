import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  exportJWK,
  generateKeyPair,
  importJWK,
  SignJWT,
  type JWK,
  type KeyLike,
} from "jose";
import { InvalidTokenError, verifyAccessToken, type Jwks } from "../src/auth/jwt.js";
import { setupTestKeys, signToken } from "./helpers.js";

const ISSUER = "https://auth.test";
const AUDIENCES = ["https://mcp.test", ISSUER];

interface KeyPair {
  privateJwk: JWK;
  publicJwk: JWK;
  kid: string;
}

async function makeKeyPair(kid: string): Promise<KeyPair> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const pub = (await exportJWK(publicKey)) as JWK;
  const priv = (await exportJWK(privateKey)) as JWK;
  pub.kid = kid;
  pub.alg = "RS256";
  priv.kid = kid;
  priv.alg = "RS256";
  return { privateJwk: priv, publicJwk: pub, kid };
}

/** Firma un token con el par de claves dado (claims mínimos que pide el verificador). */
async function signWith(keys: KeyPair, sub = "user-1"): Promise<string> {
  const privateKey = (await importJWK({ ...keys.privateJwk, alg: "RS256" }, "RS256")) as KeyLike;
  return new SignJWT({ emisor_id: "EMISOR-1", scope: "profile:read" })
    .setProtectedHeader({ alg: "RS256", kid: keys.kid })
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(AUDIENCES[0]!)
    .setSubject(sub)
    .setExpirationTime("10m")
    .sign(privateKey);
}

/** Servidor JWKS cuyo contenido es mutable (simula restart del backend). */
async function startJwksServer() {
  let keys: JWK[] = [];
  let fetchCount = 0;
  const server: Server = createServer((_req, res) => {
    fetchCount++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/.well-known/jwks.json`;
  return {
    url,
    set keys(value: JWK[]) {
      keys = value;
    },
    get fetchCount() {
      return fetchCount;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function verify(token: string, jwks: Jwks): Promise<{ sub: unknown }> {
  const claims = await verifyAccessToken(token, { jwks, issuer: ISSUER, audiences: AUDIENCES });
  return { sub: claims.sub };
}

describe("refetch de JWKS cuando el kid es desconocido (story-972)", () => {
  let jwksServer: Awaited<ReturnType<typeof startJwksServer>>;
  let remote: Jwks;
  let key1: KeyPair;
  let key2: KeyPair;
  let key3: KeyPair;
  let token1: string;
  let token2: string;
  let token3: string;

  beforeAll(async () => {
    [key1, key2, key3] = await Promise.all([makeKeyPair("key-1"), makeKeyPair("key-2"), makeKeyPair("key-3")]);
    token1 = await signWith(key1);
    token2 = await signWith(key2);
    token3 = await signWith(key3);
    jwksServer = await startJwksServer();
    jwksServer.keys = [key1.publicJwk];
    // Una sola instancia para todo el test: el caché se calienta con la clave
    // inicial y luego el backend "reinicia" (el JWKS servido cambia de kid).
    remote = await import("jose").then((jose) =>
      jose.createRemoteJWKSet(new URL(jwksServer.url), {
        cooldownDuration: 30_000, // sin el fix, jose no reintentaría hasta 30 s
      }),
    );
  });

  afterAll(async () => {
    await jwksServer.close();
  });

  it("verifica con la clave inicial (cache warm-up)", async () => {
    await expect(verify(token1, remote)).resolves.toMatchObject({ sub: "user-1" });
    expect(jwksServer.fetchCount).toBeGreaterThanOrEqual(1);
  });

  it("tras un 'restart' del backend (kid nuevo) refetchea al instante y verifica", async () => {
    // El JWKS servido ahora solo tiene la clave nueva; el caché sigue fresco
    // (< TTL) y el cooldown (30 s) aún no vence → sin refetch on-miss fallaría.
    jwksServer.keys = [key2.publicJwk];
    await expect(verify(token2, remote)).resolves.toMatchObject({ sub: "user-1" });
    expect(jwksServer.fetchCount).toBeGreaterThanOrEqual(2);
  });

  it("si la clave nunca aparece, falla con causa kid-not-in-jwks", async () => {
    jwksServer.keys = [key2.publicJwk];
    const err = await verify(token3, remote).catch((e) => e);
    expect(err).toBeInstanceOf(InvalidTokenError);
    expect((err as InvalidTokenError).causeCode).toBe("kid-not-in-jwks");
    expect((err as InvalidTokenError).kid).toBe("key-3");
  });
});

describe("clasificación de causas del rechazo (logs distinguibles)", () => {
  it("exp → causa 'exp'", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { expiresIn: "-10m" });
    const err = await verifyErr(keys.jwks, token);
    expect(err.causeCode).toBe("exp");
  });

  it("iss distinto → causa 'iss'", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { issuer: "https://otro.as" });
    const err = await verifyErr(keys.jwks, token);
    expect(err.causeCode).toBe("iss");
  });

  it("aud distinta → causa 'aud'", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { audience: "https://otro.re" });
    const err = await verifyErr(keys.jwks, token);
    expect(err.causeCode).toBe("aud");
  });

  it("firma corrupta con kid presente → causa 'signature'", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, {});
    const [h, p, s] = token.split(".");
    // reemplaza el último byte de la firma
    const tampered = `${h}.${p}.${s!.slice(0, -2)}${s!.slice(-2) === "AA" ? "BB" : "AA"}`;
    const err = await verifyErr(keys.jwks, tampered);
    expect(err.causeCode).toBe("signature");
  });

  it("kid desconocido sin refetch posible (JWKS local) → causa 'kid-not-in-jwks'", async () => {
    const keys = await setupTestKeys();
    const token = await signToken(keys, { kid: "otro-kid" });
    const err = await verifyErr(keys.jwks, token);
    expect(err.causeCode).toBe("kid-not-in-jwks");
    expect(err.kid).toBe("otro-kid");
  });

  async function verifyErr(jwks: Jwks, token: string): Promise<InvalidTokenError> {
    const err = await verifyAccessToken(token, { jwks, issuer: ISSUER, audiences: AUDIENCES }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(InvalidTokenError);
    return err as InvalidTokenError;
  }
});
