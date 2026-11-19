import { describe, expect, it } from "vitest";
import { AurafactClient } from "../src/api/aurafact-client.js";
import { callTool } from "../src/tools/index.js";
import type { AuthContext } from "../src/auth/context.js";
import { mockRouteFetch } from "./helpers.js";

/**
 * Story 973 — `X-Idempotency-Key`: el cliente MCP ya lo envía como cabecera
 * (el backend lo habilita coordinated; story 962). Tests contra REST mockeado.
 */
const ctx: AuthContext = {
  userId: "user-1",
  emisorId: "EMISOR-1",
  scopes: ["invoices:write", "proformas:write"],
  requestId: "req-test",
  token: "test-token",
  sessionId: undefined,
};

const BASE = "http://api.test";

function headerOf(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe("X-Idempotency-Key contra REST mockeado (Story 973)", () => {
  it("crear_factura con idempotencyKey envía la cabecera en POST /v1/invoices", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/invoices": {
        status: 201,
        body: { status: "success", data: { claveAcceso: "CLAVE-1", estado: "en_procesamiento" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool(
      "crear_factura",
      {
        cliente: { tipoIdentificacion: "04", razonSocial: "CLIENTE S.A." },
        items: [{ descripcion: "Soporte técnico", cantidad: "1", precioUnitario: "10.00", iva: "15" }],
        idempotencyKey: "key-factura-123",
      },
      ctx,
      client,
    );
    expect(res.isError).toBeFalsy();

    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/invoices");
    expect(post).toBeDefined();
    expect(headerOf(post!.init, "x-idempotency-key")).toBe("key-factura-123");
  });

  it("crear_factura sin idempotencyKey no envía la cabecera", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/invoices": {
        status: 201,
        body: { status: "success", data: { claveAcceso: "CLAVE-2", estado: "en_procesamiento" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    await callTool(
      "crear_factura",
      {
        cliente: { tipoIdentificacion: "04", razonSocial: "CLIENTE S.A." },
        items: [{ descripcion: "Soporte técnico", cantidad: "1", precioUnitario: "10.00" }],
      },
      ctx,
      client,
    );

    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/invoices");
    expect(post).toBeDefined();
    expect(headerOf(post!.init, "x-idempotency-key")).toBeNull();
  });

  it("convertir_proforma con idempotencyKey envía la cabecera al convertir", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/proformas/P-1": { body: { status: "success", data: { id: "P-1", estado: "abierta" } } },
      "/v1/proformas/P-1/convert-to-invoice": {
        body: { status: "success", data: { facturaId: "F-1" } },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool(
      "convertir_proforma",
      { proformaId: "P-1", idempotencyKey: "key-conv-456" },
      ctx,
      client,
    );
    expect(res.isError).toBeFalsy();

    const post = fetchMock.calls.find((c) => c.url.pathname === "/v1/proformas/P-1/convert-to-invoice");
    expect(post).toBeDefined();
    expect(headerOf(post!.init, "x-idempotency-key")).toBe("key-conv-456");
  });
});
