# mcp-server-aurafact

Servidor **MCP (Model Context Protocol)** remoto de [Aurafact](https://aurafact.com): permite usar la facturación electrónica de Ecuador directamente desde ChatGPT, Claude, Cursor, VS Code y cualquier cliente compatible con MCP.

El servidor es un **wrapper delgado** de la API pública de Aurafact (`api-client-invoice`): no contiene lógica de negocio, solo expone *tools*, *resources* y *prompts* con autenticación **OAuth 2.1** y scopes.

> Estado: 🚧 **En desarrollo** — repositorio inicializado, implementación según [Story 972](../core-docs/docs/stories/story-972-mcp-server-core.md).

---

## ¿Cómo funciona?

```
ChatGPT / Claude / Cursor / VS Code
              │
              │  MCP (Streamable HTTP) + Bearer JWT
              ▼
      mcp-server-aurafact            Aurafact Authorization Server
      (este repo)  ──── JWKS ────▶  api.aurafact.com/.well-known/jwks.json
              │
              │  REST + mismo JWT del usuario
              ▼
      api-client-invoice (/api/v1)
```

- Transporte **Streamable HTTP** (`POST /mcp` JSON-RPC + `GET /mcp` SSE).
- El **JWT del usuario** se propaga al REST (no hay cuenta de servicio), preservando scopes y auditoría.
- Sin token → `401` con `WWW-Authenticate`, lo que dispara el flujo OAuth automático en ChatGPT y Claude.

---

## Stack

| Componente | Tecnología |
|---|---|
| Lenguaje | TypeScript · Node.js 22 LTS |
| SDK MCP | `@modelcontextprotocol/sdk` |
| HTTP | `express` |
| Validación | `zod` → JSON Schema |
| JWT | `jose` (RS256 contra JWKS) |
| Observabilidad | `pino` + Sentry |
| Deploy | Docker + reverse proxy HTTPS (`mcp.aurafact.com`) |

---

## Requisitos

- Node.js **22 LTS**
- pnpm **9+**
- (Opcional) Docker para levantar la imagen local

---

## Desarrollo

```bash
git clone git@github.com:fixo33/mcp-server-aurafact.git
cd mcp-server-aurafact
pnpm install
cp .env.example .env.local
pnpm dev
```

Servidor local en `http://localhost:8080`. `pnpm dev` carga `.env.local` automáticamente (`--env-file-if-exists`, la prioridad es: variables del shell > `.env.local` > defaults de `config.ts`).

### Scripts previstos

| Script | Descripción |
|---|---|
| `pnpm dev` | Servidor en modo watch |
| `pnpm build` | Compila TypeScript a `dist/` |
| `pnpm start` | Ejecuta el build |
| `pnpm lint` | Lint del código |
| `pnpm typecheck` | Verificación de tipos |
| `pnpm test` | Tests (unitarios + e2e) |
| `pnpm test:watch` | Tests en modo watch |

---

## Variables de entorno

| Variable | Default | Descripción |
|---|---|---|
| `PORT` | `8080` | Puerto HTTP |
| `NODE_ENV` | `development` | Entorno |
| `AURAFACT_API_URL` | `https://api.aurafact.com` | Base de la API REST que consume el MCP |
| `JWKS_URL` | `https://api.aurafact.com/.well-known/jwks.json` | JWKS del Authorization Server |
| `MCP_RESOURCE_URL` | `https://mcp.aurafact.com` | URL pública del resource server (RFC 9728) |
| `MCP_ISSUER` | `https://api.aurafact.com` | `iss` esperado en el JWT |
| `MCP_AUDIENCES` | `https://mcp.aurafact.com,https://api.aurafact.com` | `aud` aceptados (separados por coma) |
| `LOG_LEVEL` | `info` | Nivel de logs (`pino`) |
| `SENTRY_DSN` | — | DSN de Sentry (opcional) |

> El archivo `.env.example` es la referencia; nunca commitees `.env` ni `.env.local` con valores reales.

---

## Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/mcp` | Mensajes JSON-RPC (`initialize`, `tools/list`, `tools/call`, …) |
| `GET` | `/mcp` | Stream SSE para notificaciones server → client |
| `DELETE` | `/mcp` | Termina la sesión |
| `GET` | `/.well-known/oauth-protected-resource` | Metadata del resource server (RFC 9728) |
| `GET` | `/.well-known/oauth-authorization-server` | Metadata del Authorization Server (issuer configurable, endpoints derivados del issuer) |
| `GET` | `/healthz` | Liveness (`status`, `version`, `uptime`, `authServer`) |
| `GET` | `/readyz` | Readiness (verifica acceso al JWKS) |

Cabeceras relevantes: `MCP-Protocol-Version`, `Mcp-Session-Id`, `Accept: application/json, text/event-stream`.

---

## Autenticación

1. El cliente envía `Authorization: Bearer <JWT>`.
2. Se verifica la firma **RS256** con `jose` contra el JWKS (cache por `kid`, TTL 1 h).
3. Se validan `iss`, `aud`, `exp` y `nbf`.
4. Se extraen `sub` (userId), `emisor_id` y `scope`, guardados en el contexto de la request (`AsyncLocalStorage`).
5. `requiredScopes` de cada tool se evalúa **antes** de ejecutar; si falta → error MCP `-32003` con `data.requiredScopes`.

Flujo OAuth 2.1 (PKCE S256 obligatorio): `register → authorize → consent → token → llamada autenticada`.

---

## Tools v1 (21 - Story 973 / 975 / 976)

| Tool | Tipo | Scopes requeridos |
|---|---|---|
| `perfil_emisor` | read | `profile:read` |
| `buscar_cliente` | read | `clients:read` |
| `crear_cliente` | write | `clients:write` |
| `buscar_producto` | read | `products:read` |
| `crear_producto` | write | `products:write` |
| `consultar_ruc` | read | `sri:lookup` |
| `consultar_documento` | read | `invoices:read` |
| `listar_recientes` | read | `invoices:read` |
| `listar_recibidos` | read | `invoices:read` |
| `descargar_ride` | read | `invoices:read` (URL firmada 5 min) |
| `resumen_facturacion` | read | `stats:read` |
| `crear_factura` | write | `invoices:write` · resuelve cliente + catálogo · `idempotencyKey` - `guardarBorrador` (Story 975) |
| `crear_nota_credito` | write | `invoices:write` · idempotente por documento+motivo |
| `crear_retencion` | write | `invoices:write` |
| `emitir_borrador` | write | `invoices:write` - encola un borrador guardado (pendiente) con `X-Idempotency-Key` (Story 975) |
| `editar_borrador` | write | `invoices:write` - edita un borrador (pendiente, NO emitido); payload completo como `crear_factura`, recalcula totales (Story 976) |
| `eliminar_borrador` | write · destructive | `invoices:write` - soft-delete de un borrador pendiente (Story 976) · confirmar con el usuario |
| `crear_proforma` | write | `proformas:write` |
| `convertir_proforma` | write | `proformas:write` + `invoices:write` |
| `crear_recurrente` | write | `recurring:write` |
| `anular_factura` | write · destructive | `invoices:cancel` · exige estado AUTORIZADO + motivo |

Cada tool declara `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), descripción bilingüe (ES/EN), `inputSchema` con zod y errores estructurados (`code` + `codeName` + `message` + `remediation`): `cliente_no_existe`, `producto_no_existe`, `not_authorizable`, entre otros. El IVA se expresa legible (`0`, `5`, `12`, `14`, `15`, `exento`, `no_objeto`) y se traduce internamente a `codigoTarifa` del SRI. La emisión acepta `idempotencyKey` (cache 24 h en server + header `X-Idempotency-Key` al REST) para que los reintentos no dupliquen.

### Resources y prompts

| Tipo | Nombre | Contenido |
|---|---|---|
| Resource | `aura://profile` | Perfil del emisor |
| Resource | `aura://catalogs/sri` | Parámetros SRI vigentes (IVA, formas de pago, sustentos) |
| Resource | `aura://limits` | Límites y cuota del token |
| Prompt | `facturar_venta` | Guía para construir una factura paso a paso |
| Prompt | `anular_con_motivo` | Guía de anulación responsable |
| Prompt | `explicar_comprobante` | Explica un comprobante al cliente final |

---

## Estructura del repositorio

```
mcp-server-aurafact/
├── package.json
├── tsconfig.json
├── Dockerfile
├── .env.example
├── src/
│   ├── index.ts                 # bootstrap HTTP
│   ├── server.ts                # McpServer + transport
│   ├── auth/
│   │   ├── jwt.ts               # verificación JWKS (jose)
│   │   ├── context.ts           # AsyncLocalStorage (userId, emisorId, scopes)
│   │   └── metadata.ts          # RFC 9728
│   ├── tools/
│   │   ├── index.ts             # registry
│   │   ├── perfil.ts
│   │   ├── clientes.ts
│   │   ├── productos.ts
│   │   ├── documentos.ts
│   │   ├── proformas.ts
│   │   ├── recurrentes.ts
│   │   └── sri.ts
│   ├── api/aurafact-client.ts   # fetch tipado al REST
│   ├── resources/index.ts
│   ├── prompts/index.ts
│   ├── middleware/rate-limit.ts
│   └── observability/logger.ts
└── test/
    ├── auth.test.ts
    ├── tools.test.ts
    └── e2e.test.ts
```

---

## Límites

| Límite | Valor |
|---|---|
| Requests por sesión | 120/min |
| Tools de escritura por sesión | 20/min |
| Payload máximo | 256 KB |
| Sesiones concurrentes por usuario | 5 |
| TTL de sesión inactiva | 30 min |
| Timeout de tool | 25 s (reintentos solo en `GET`) |

---

## Docker

```bash
docker build -t mcp-server-aurafact .
docker run --env-file .env -p 8080:8080 mcp-server-aurafact
```

En producción se despliega detrás de un reverse proxy HTTPS en `mcp.aurafact.com` (configurar `X-Accel-Buffering: no` y timeouts largos para SSE).

---

## Referencias

- [Epic: API Pública v2 + Conectores IA (MCP / OAuth 2.1)](../core-docs/docs/epics/epic-api-publica-mcp.md)
- [Story 972 — MCP Server core](../core-docs/docs/stories/story-972-mcp-server-core.md)
- [Story 973 — MCP Tools v1](../core-docs/docs/stories/story-973-mcp-tools-v1.md)
- [Story 970 — OAuth 2.1 Authorization Server](../core-docs/docs/stories/story-970-oauth21-authorization-server.md)
- [MCP — Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP — Authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [RFC 9728 — OAuth 2.0 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728)

---

## Licencia

Software propietario de Aurafact. Todos los derechos reservados.
