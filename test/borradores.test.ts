import { describe, expect, it } from "vitest";
import { AurafactClient } from "../src/api/aurafact-client.js";
import { callTool } from "../src/tools/index.js";
import type { AuthContext } from "../src/auth/context.js";
import { mockRouteFetch } from "./helpers.js";

/**
 * Story 975 — borradores MCP: `crear_factura` con `guardarBorrador=true`
 * (envía `emitir:false`, NO encola), tool `emitir_borrador`
 * (POST /v1/documents/{id}/retry con X-Idempotency-Key) y estados
 * borrador/pendiente en `listar_recientes`. Tests contra REST mockeado.
 */
const ctx: AuthContext = {
  userId: "user-1",
  emisorId: "EMISOR-1",
  scopes: ["invoices:read", "invoices:write"],
  requestId: "req-test",
  token: "test-token",
  sessionId: undefined,
};

const BASE = "http://api.test";

function headerOf(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe("crear_factura guardarBorrador (Story 975)", () => {
  it("guardarBorrador=true envía emitir:false en POST /v1/invoices y aclara borrador en el summary", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/invoices": {
        status: 201,
        body: { status: "success", data: { id: "D-1", estado: "pendiente" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool(
      "crear_factura",
      {
        cliente: { tipoIdentificacion: "04", razonSocial: "CLIENTE S.A." },
        items: [{ descripcion: "Soporte técnico", cantidad: "1", precioUnitario: "10.00", iva: "15" }],
        guardarBorrador: true,
      },
      ctx,
      client,
    );

    expect(res.isError).toBeFalsy();
    expect(res.summary).toContain("borrador");
    expect(res.summary).toContain("emitir_borrador");
    expect(res.summary).not.toContain("Factura emitida");

    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/invoices");
    expect(post).toBeDefined();
    const body = JSON.parse(String(post!.init.body)) as { emitir?: boolean };
    expect(body.emitir).toBe(false);
  });

  it("sin guardarBorrador (default false) NO envía emitir:false", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/invoices": {
        status: 201,
        body: { status: "success", data: { claveAcceso: "CL-2", estado: "en_procesamiento" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool(
      "crear_factura",
      {
        cliente: { tipoIdentificacion: "04", razonSocial: "CLIENTE S.A." },
        items: [{ descripcion: "Soporte técnico", cantidad: "1", precioUnitario: "10.00", iva: "15" }],
      },
      ctx,
      client,
    );

    expect(res.isError).toBeFalsy();
    expect(res.summary).toContain("Factura emitida");
    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/invoices");
    expect(post).toBeDefined();
    const body = JSON.parse(String(post!.init.body)) as { emitir?: boolean };
    expect(body.emitir).toBeUndefined();
  });
});

describe("emitir_borrador (Story 975)", () => {
  it("llama POST /v1/documents/{id}/retry con X-Idempotency-Key", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/documents/D-1/retry": {
        status: 200,
        body: { status: "success", data: { id: "D-1", estado: "en_procesamiento" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool("emitir_borrador", { id: "D-1", idempotencyKey: "key-emit-1" }, ctx, client);

    expect(res.isError).toBeFalsy();
    expect(res.summary).toContain("Borrador encolado");
    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/documents/D-1/retry");
    expect(post).toBeDefined();
    expect(post!.method).toBe("POST");
    expect(headerOf(post!.init, "x-idempotency-key")).toBe("key-emit-1");
  });

  it("sin idempotencyKey no envía la cabecera", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/documents/D-2/retry": {
        status: 200,
        body: { status: "success", data: { id: "D-2", estado: "en_procesamiento" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    await callTool("emitir_borrador", { id: "D-2" }, ctx, client);

    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/documents/D-2/retry");
    expect(post).toBeDefined();
    expect(headerOf(post!.init, "x-idempotency-key")).toBeNull();
  });
});

describe("listar_recientes estados borrador (Story 975)", () => {
  it("acepta estado 'borrador' y lo propaga como filtro al REST", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/documents": {
        body: {
          status: "success",
          data: [{ id: "D-1", estado: "pendiente", tipoDocumento: "01", granTotal: "10.00" }],
        },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool("listar_recientes", { estado: "borrador" }, ctx, client);

    expect(res.isError).toBeFalsy();
    const get = fetchMock.calls.find((c) => c.url.pathname === "/v1/documents");
    expect(get).toBeDefined();
    expect(get!.url.searchParams.get("estado")).toBe("borrador");
    const items = (res as { data: { items: unknown[] } }).data.items;
    expect(items.length).toBe(1);
  });

  it("acepta estado 'pendiente'", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/documents": { body: { status: "success", data: [] } },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool("listar_recientes", { estado: "pendiente" }, ctx, client);

    expect(res.isError).toBeFalsy();
    const get = fetchMock.calls.find((c) => c.url.pathname === "/v1/documents");
    expect(get!.url.searchParams.get("estado")).toBe("pendiente");
  });
});
