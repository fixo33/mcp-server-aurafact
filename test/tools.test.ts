import { describe, expect, it } from "vitest";
import { ALL_TOOLS, callTool, WRITE_TOOLS } from "../src/tools/index.js";
import { AurafactClient } from "../src/api/aurafact-client.js";
import type { AuthContext } from "../src/auth/context.js";
import { mockRouteFetch } from "./helpers.js";

const ctx: AuthContext = {
  userId: "user-1",
  emisorId: "EMISOR-1",
  scopes: ["profile:read", "clients:read", "products:read", "invoices:read"],
  requestId: "req-test",
  token: "test-token",
  sessionId: undefined,
};

const BASE = "http://api.test";

describe("registro de tools (Story 973)", () => {
  it("registra las 21 tools con nombre único y scopes requeridos (Story 976: +editar_borrador, +eliminar_borrador)", () => {
    expect(ALL_TOOLS.length).toBe(21);
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(ALL_TOOLS.length);
    for (const tool of ALL_TOOLS) {
      expect(tool.requiredScopes.length).toBeGreaterThan(0);
      expect(tool.description).toBeTruthy();
    }
  });

  it("las tools de escritura están marcadas en WRITE_TOOLS", () => {
    expect(WRITE_TOOLS.has("crear_factura")).toBe(true);
    expect(WRITE_TOOLS.has("anular_factura")).toBe(true);
    expect(WRITE_TOOLS.has("crear_proforma")).toBe(true);
    expect(WRITE_TOOLS.has("emitir_borrador")).toBe(true);
    expect(WRITE_TOOLS.has("editar_borrador")).toBe(true);
    expect(WRITE_TOOLS.has("eliminar_borrador")).toBe(true);
    expect(WRITE_TOOLS.has("perfil_emisor")).toBe(false);
    expect(WRITE_TOOLS.has("consultar_ruc")).toBe(false);
  });
});

describe("callTool con REST mockeado", () => {
  it("perfil_emisor consume GET /v1/me", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/me": { body: { status: "success", data: { razonSocial: "MI COMERCIO S.A.", ambiente: "produccion" } } },
      "/v1/establishments": { body: { status: "success", data: [] } },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool("perfil_emisor", {}, ctx, client);
    expect(res.summary).toContain("Perfil del emisor");
    const perfil = (res as { data: { perfil: Record<string, unknown> } }).data.perfil;
    expect(perfil["razonSocial"]).toBe("MI COMERCIO S.A.");
  });

  it("resuelve ítems: iva=>'exento' → codigoTarifa 7 y precio del catálogo", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/clients/1792645831001": {
        body: { status: "success", data: { tipoIdentificacion: "04", identificacion: "1792645831001", razonSocial: "TECNOLOGIAS AVANZADAS COCORP S.A." } },
      },
      "/v1/products/PROD-1": {
        status: 200,
        body: { status: "success", data: { descripcion: "Licencia", precio: "50.00" } },
      },
      "/v1/invoices": { status: 201, body: { status: "success", data: { claveAcceso: "CL", estado: "en_procesamiento" } } },
    });
    const client = new AurafactClient(BASE, fetchMock);
    const emitCtx: AuthContext = { ...ctx, scopes: ["invoices:write"] };

    const res = await callTool(
      "crear_factura",
      {
        cliente: { identificacion: "1792645831001" },
        items: [{ codigo: "PROD-1", cantidad: "2", iva: "exento" }],
      },
      emitCtx,
      client,
    );
    expect(res.summary).toContain("Factura emitida");

    const invoices = fetchMock.calls.filter((c) => c.url.pathname === "/v1/invoices");
    expect(invoices.length).toBe(1);
    const body = JSON.parse(String(invoices[0]!.init.body)) as { items: Array<{ codigoTarifa?: string }> };
    expect(body.items[0]!.codigoTarifa).toBe("7");
  });
});
