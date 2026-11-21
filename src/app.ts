import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { VERSION, loadConfig, type AppConfig } from "./config.js";
import { protectedResourceMetadata, wwwAuthenticate, authorizationServerMetadata } from "./auth/metadata.js";
import { createJwks, verifyAccessToken, InvalidTokenError, type Jwks } from "./auth/jwt.js";
import type { AuthContext } from "./auth/context.js";
import { AurafactClient } from "./api/aurafact-client.js";
import { RateLimiter } from "./middleware/rate-limit.js";
import {
  SessionStore,
  createSessionTransport,
  connectSession,
  readSessionId,
} from "./server.js";
import { logger, metrics } from "./observability/logger.js";
import { fetchJwksOk } from "./health.js";

export interface AppDeps {
  cfg: AppConfig;
  jwks: Jwks;
  client: AurafactClient;
}

export function buildDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  const cfg = overrides.cfg ?? loadConfig();
  const fetchImpl = (overrides as { fetchImpl?: typeof fetch }).fetchImpl ?? fetch;
  return {
    cfg,
    jwks: overrides.jwks ?? createJwks(cfg.jwksUrl),
    client: overrides.client ?? new AurafactClient(cfg.apiBaseUrl, fetchImpl),
  };
}

function sendMcpError(
  res: Response,
  status: number,
  code: number,
  message: string,
  data?: unknown,
): void {
  res.status(status).json({
    jsonrpc: "2.0",
    id: null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

/**
 * Factory de la app HTTP:
 * - POST/GET/DELETE /mcp (Streamable HTTP)
 * - GET /.well-known/oauth-protected-resource (RFC 9728)
 * - GET /healthz · /readyz · /metrics
 */
export function createApp(deps: AppDeps = buildDeps()): Express {
  const { cfg, jwks, client } = deps;
  const app = express();
  const als = new AsyncLocalStorage<AuthContext>();
  const sessions = new SessionStore(cfg.sessionTtlMs, cfg.maxSessionsPerUser);
  const rateLimiter = new RateLimiter();

  const getContext = (): AuthContext | undefined => als.getStore();

  app.disable("x-powered-by");

  // parseo JSON con límite de payload (256 KB); errores → MCP error
  app.post("/mcp", (req, res, next) => {
    if (req.headers["content-type"]?.includes("application/json")) {
      express.json({ limit: cfg.maxPayloadBytes })(req, res, (err) => {
        if (err) {
          sendMcpError(res, 413, -32600, "Payload demasiado grande (máx. 256 KB).");
          return;
        }
        next();
      });
    } else {
      next();
    }
  });

  // ── Autenticación Bearer JWT ────────────────────────────────────────────
  const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const requestId = randomUUID();
    res.setHeader("X-Request-Id", requestId);
    const header = req.headers["authorization"];

    if (typeof header !== "string" || !/^Bearer\s+/i.test(header)) {
      metrics.incrementAuthFailure();
      logger.warn({ requestId, kind: "missing-token" }, "401 sin token");
      res
        .status(401)
        .set("WWW-Authenticate", wwwAuthenticate(cfg))
        .json({ error: "unauthorized", message: "Se requiere un token Bearer." });
      return;
    }

    const token = header.replace(/^Bearer\s+/i, "").trim();
    verifyAccessToken(token, { jwks, issuer: cfg.issuer, audiences: cfg.audiences })
      .then((claims) => {
        const ctx: AuthContext = {
          userId: claims.sub,
          emisorId: claims.emisorId,
          scopes: claims.scopes,
          requestId,
          token,
          sessionId: readSessionId(req.headers),
        };
        als.run(ctx, () => next());
      })
      .catch((err) => {
        metrics.incrementAuthFailure();
        const detail = err instanceof InvalidTokenError ? err.message : "token verification failed";
        const cause = err instanceof InvalidTokenError ? err.causeCode : "other";
        const kid = err instanceof InvalidTokenError ? err.kid : undefined;
        logger.warn({ requestId, kind: "invalid-token", cause, kid, detail }, "401 token inválido");
        res
          .status(401)
          .set("WWW-Authenticate", wwwAuthenticate(cfg, "invalid_token"))
          .json({ error: "invalid_token", message: detail });
      });
  };

  const toMcpErrorPayload = (err: unknown): { status: number; code: number; message: string; data?: unknown } => {
    if (err instanceof McpError) {
      const status = err.code === -32002 ? 429 : 400;
      return { status, code: err.code, message: err.message, data: err.data };
    }
    return { status: 500, code: -32603, message: "Error interno del servidor MCP." };
  };

  const handleMcpPost = async (req: Request, res: Response): Promise<void> => {
    const ctx = getContext();
    if (!ctx) {
      sendMcpError(res, 500, -32603, "Contexto de autenticación ausente.");
      return;
    }

    const body = req.body as
      | { jsonrpc?: string; method?: string; params?: { name?: string } }
      | undefined;

    // límite global de requests por sesión (fallback por usuario)
    const reqKey = `req:${ctx.sessionId ?? ctx.userId}`;
    const rl = rateLimiter.hit(reqKey, cfg.requestsPerMinute);
    if (!rl.allowed) {
      metrics.incrementToolCall(body?.params?.name ?? "unknown", "rate_limited");
      sendMcpError(res, 429, -32002, "Límite de solicitudes alcanzado (120/min).", {
        code: "RATE_LIMITED",
        remediation: "Reduzca la frecuencia y reintente en unos segundos.",
        resetAtMs: rl.resetAtMs,
      });
      return;
    }

    const sessionId = ctx.sessionId;

    // Sesión existente → reutilizar transport
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (!session || sessions.isExpired(sessionId)) {
        sessions.remove(sessionId);
        sendMcpError(res, 404, -32001, "Sesión MCP no encontrada o expirada.");
        return;
      }
      sessions.touch(sessionId);
      await session.transport.handleRequest(req, res, body);
      return;
    }

    // Nueva sesión: solo se permite "initialize"
    if (body?.method !== "initialize") {
      sendMcpError(
        res,
        400,
        -32001,
        "Primero invoca initialize; este servidor requiere Mcp-Session-Id para mensajes posteriores.",
      );
      return;
    }

    try {
      const transport = createSessionTransport();
      const server = await connectSession(transport, { cfg, client, getContext, rateLimiter });
      transport.onclose = () => {
        if (transport.sessionId) sessions.remove(transport.sessionId);
      };
      await transport.handleRequest(req, res, body);
      if (transport.sessionId) {
        sessions.set({
          transport,
          server,
          userId: ctx.userId,
          lastSeen: Date.now(),
        });
        logger.info(
          { requestId: ctx.requestId, session: transport.sessionId, userId: ctx.userId },
          "sesión MCP creada",
        );
      }
    } catch (err) {
      const { status, code, message, data } = toMcpErrorPayload(err);
      logger.warn({ requestId: ctx.requestId, err: String(err) }, "fallo creando sesión MCP");
      sendMcpError(res, status, code, message, data);
    }
  };

  app.post("/mcp", requireAuth, (req, res, next) => {
    handleMcpPost(req, res).catch(next);
  });

  app.get("/mcp", requireAuth, (req, res, next) => {
    (async () => {
      const sessionId = readSessionId(req.headers);
      if (!sessionId) {
        sendMcpError(res, 400, -32001, "GET /mcp requiere Mcp-Session-Id.");
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) {
        sendMcpError(res, 404, -32001, "Sesión MCP no encontrada.");
        return;
      }
      sessions.touch(sessionId);
      res.setHeader("X-Accel-Buffering", "no"); // SSE a través de proxys
      await session.transport.handleRequest(req, res);
    })().catch(next);
  });

  app.delete("/mcp", requireAuth, (req, res, next) => {
    (async () => {
      const sessionId = readSessionId(req.headers);
      if (!sessionId) {
        sendMcpError(res, 400, -32001, "DELETE /mcp requiere Mcp-Session-Id.");
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) {
        sessions.remove(sessionId);
        res.status(404).json({ status: "no_session" });
        return;
      }
      await session.transport.handleRequest(req, res);
    })().catch(next);
  });

  // cabecera de versión de protocolo MCP (informativa; el SDK valida el resto)
  app.use("/mcp", (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("MCP-Protocol-Version", "2025-06-18");
    next();
  });

  // ── Metadata RFC 9728 (sin auth) ────────────────────────────────────────
  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json(protectedResourceMetadata(cfg));
  });

  // ── Metadata del Authorization Server (spec de Aurafact, RFC 8414) ──────
  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json(authorizationServerMetadata(cfg));
  });

  // ── Health / readiness / metrics ────────────────────────────────────────
  app.get("/healthz", (_req, res) => {
    res.json({
      status: "ok",
      version: VERSION,
      uptime: Math.round(process.uptime()),
      authServer: "ok",
      sessions: sessions.size,
    });
  });

  app.get("/readyz", async (_req, res) => {
    const ok = await fetchJwksOk(cfg.jwksUrl);
    res.status(ok ? 200 : 503).json({ ready: ok, jwks: ok ? "ok" : "unreachable" });
  });

  app.get("/metrics", (_req, res) => {
    res.type("text/plain; version=0.0.4").send(metrics.toPrometheus());
  });

  // errores inesperados → JSON (nunca HTML)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    void next;
    logger.error({ err: String(err) }, "error no controlado");
    if (!res.headersSent) {
      sendMcpError(res, 500, -32603, "Error interno del servidor.");
    } else {
      res.end();
    }
  });

  return app;
}