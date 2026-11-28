import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  exportJWK,
  generateKeyPair,
  importJWK,
  SignJWT,
  type JWK,
  type KeyLike,
} from "jose";
import { AurafactClient } from "../src/api/aurafact-client.js";
import { buildDeps, createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { mockRouteFetch, setupTestKeys, signToken, type TestKeys } from "./helpers.js";
import { parseSsePayloads, startJwksServer, type HttpHarness } from "./http-helpers.js";

/**
 * e2e (Story 972): flujo completo `initialize → tools/list → tools/call`
 * contra la app Express real, con JWKS **local** (servidor efímero) en lugar
 * del JWKS de producción y el REST de Aurafact mockeado. Sin servicios reales.
 */

let keys: TestKeys;
let jwksServer: HttpHarness;
let fetchMock: ReturnType<typeof mockRouteFetch>;

const INIT_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "vitest-e2e", version: "0.0.0" },
  },
};

beforeAll(async () => {
  keys = await setupTestKeys("https://auth.test", ["https://mcp.test", "https://auth.test"]);
  jwksServer = await startJwksServer({ keys: [keys.publicJwk] });
  fetchMock = mockRouteFetch({
    "/v1/me": {
      body: { status: "success", data: { razonSocial: "MI COMERCIO S.A.", ambiente: "produccion" } },
    },
    "/v1/establishments": { body: { status: "success", data: [] } },
  });
});

afterAll(async () => {
  await jwksServer.close();
});

function buildTestApp(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const cfg = {
    ...loadConfig({}),
    nodeEnv: "test",
    apiBaseUrl: "http://api.test",
    jwksUrl: `${jwksServer.baseUrl}/.well-known/jwks.json`,
    resourceUrl: "https://mcp.test",
    issuer: keys.issuer,
    audiences: keys.audiences,
    ...overrides,
  };
  // buildDeps crea el JWKS remoto contra `cfg.jwksUrl` → JWKS local del test
  const deps = buildDeps({ cfg, client: new AurafactClient(cfg.apiBaseUrl, fetchMock) });
  return createApp(deps);
}

const SSE_ACCEPT = "application/json, text/event-stream";

describe("e2e MCP con JWKS local (Story 972)", () => {
  it("initialize → tools/list → tools/call con JWT válido y REST mockeado", async () => {
    const app = buildTestApp();
    const agent = request(app);
    const token = await signToken(keys, { scopes: "profile:read" });

    // 1. initialize (sin Mcp-Session-Id)
    const initRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .send(INIT_BODY);
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers["mcp-session-id"];
    expect(typeof sessionId).toBe("string");
    const initPayload = parseSsePayloads(initRes.text).at(-1) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initPayload.result.serverInfo.name).toBe("aurafact-mcp");
    expect(initPayload.result.protocolVersion).toBe("2025-06-18");

    // 2. tools/list con Mcp-Session-Id
    const listRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listRes.status).toBe(200);
    const listPayload = parseSsePayloads(listRes.text).at(-1) as { result: { tools: Array<{ name: string }> } };
    const names = listPayload.result.tools.map((t) => t.name);
    expect(names.length).toBe(19);
    expect(names).toContain("perfil_emisor");
    expect(names).toContain("crear_factura");
    expect(names).not.toContain("crear_nota_credito");
    expect(names).not.toContain("crear_retencion");
    expect(names).toContain("emitir_borrador");
    expect(names).toContain("editar_borrador");
    expect(names).toContain("eliminar_borrador");

    // 3. tools/call perfil_emisor (propaga el JWT al REST mockeado)
    const callRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "perfil_emisor", arguments: {} } });
    expect(callRes.status).toBe(200);
    const callPayload = parseSsePayloads(callRes.text).at(-1) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    expect(callPayload.result.isError).toBeUndefined();
    const perfil = JSON.parse(callPayload.result.content[0]!.text) as {
      perfil: { razonSocial: string };
    };
    expect(perfil.perfil.razonSocial).toBe("MI COMERCIO S.A.");

    // el REST mockeado recibió el JWT del usuario (sin key de servicio)
    const meCall = fetchMock.calls.find((c) => c.url.pathname === "/v1/me");
    expect(meCall).toBeDefined();
    expect(new Headers(meCall!.init.headers).get("authorization")).toBe(`Bearer ${token}`);
  });

  it("sin token → 401 con WWW-Authenticate y resource_metadata", async () => {
    const res = await request(buildTestApp())
      .post("/mcp")
      .set("Accept", SSE_ACCEPT)
      .send(INIT_BODY);
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("resource_metadata=");
    expect(res.body.error).toBe("unauthorized");
  });

  it("token con kid desconocido (no está en el JWKS local) → 401 invalid_token", async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const privJwk = (await exportJWK(privateKey)) as JWK;
    privJwk.kid = "kid-desconocido";
    privJwk.alg = "RS256";
    const key = (await importJWK({ ...privJwk, alg: "RS256" }, "RS256")) as KeyLike;
    const badToken = await new SignJWT({ scope: "profile:read", emisor_id: "E-1" })
      .setProtectedHeader({ alg: "RS256", kid: "kid-desconocido" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .setIssuer(keys.issuer)
      .setAudience(keys.audiences[0]!)
      .setSubject("user-bad")
      .sign(key);

    const res = await request(buildTestApp())
      .post("/mcp")
      .set("Authorization", `Bearer ${badToken}`)
      .set("Accept", SSE_ACCEPT)
      .send(INIT_BODY);
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
    expect(res.body.error).toBe("invalid_token");
  });

  it("mensaje sin Mcp-Session-Id y sin initialize → 400", async () => {
    const token = await signToken(keys, { sub: "user-noinit", scopes: "profile:read" });
    const res = await request(buildTestApp())
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(-32001);
  });

  it("Mcp-Session-Id desconocido → 404", async () => {
    const token = await signToken(keys, { sub: "user-404", scopes: "profile:read" });
    const res = await request(buildTestApp())
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", "sesion-inexistente")
      .send({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe(-32001);
  });

  it("DELETE /mcp cierra la sesión; el id deja de ser válido", async () => {
    const app = buildTestApp();
    const agent = request(app);
    const token = await signToken(keys, { sub: "user-delete", scopes: "profile:read" });

    const initRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .send(INIT_BODY);
    const sessionId = initRes.headers["mcp-session-id"] as string;

    const delRes = await agent.delete("/mcp").set("Authorization", `Bearer ${token}`).set("Mcp-Session-Id", sessionId);
    expect(delRes.status).toBe(200);

    const reuseRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 7, method: "tools/list" });
    expect(reuseRes.status).toBe(404);
  });

  it("/readyz verifica el JWKS local (200 ready) y /healthz responde", async () => {
    const agent = request(buildTestApp());
    const ready = await agent.get("/readyz");
    expect(ready.status).toBe(200);
    expect(ready.body.ready).toBe(true);

    const health = await agent.get("/healthz");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");
  });

  it("payload mayor al límite (256 KB) → 413 con error MCP", async () => {
    const res = await request(buildTestApp())
      .post("/mcp")
      .set("Accept", SSE_ACCEPT)
      .send({
        jsonrpc: "2.0",
        id: 9,
        method: "initialize",
        params: { padding: "x".repeat(300 * 1024) },
      });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe(-32600);
  });

  it("rate limit por sesión: superado requestsPerMinute → 429 (-32002)", async () => {
    const app = buildTestApp({ requestsPerMinute: 2 });
    const agent = request(app);
    const token = await signToken(keys, { sub: "user-rate", scopes: "profile:read" });

    const initRes = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .send(INIT_BODY);
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers["mcp-session-id"] as string;

    const ok = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 10, method: "tools/list" });
    expect(ok.status).toBe(200);

    const ok2 = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 11, method: "tools/list" });
    expect(ok2.status).toBe(200);

    // límite por sesión (2/min): 3er request de la ventana → 429
    const blocked = await agent
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", SSE_ACCEPT)
      .set("Mcp-Session-Id", sessionId)
      .send({ jsonrpc: "2.0", id: 12, method: "tools/list" });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe(-32002);
    expect(blocked.body.error.data.code).toBe("RATE_LIMITED");
  });
});
