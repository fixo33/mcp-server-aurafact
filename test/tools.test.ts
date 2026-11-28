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
  it("registra las 19 tools publicadas con nombre único y scopes requeridos", () => {
    expect(ALL_TOOLS.length).toBe(19);
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(ALL_TOOLS.length);
    expect(names).not.toContain("crear_nota_credito");
    expect(names).not.toContain("crear_retencion");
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
    expect(WRITE_TOOLS.has("crear_nota_credito")).toBe(false);
    expect(WRITE_TOOLS.has("crear_retencion")).toBe(false);
    expect(WRITE_TOOLS.has("perfil_emisor")).toBe(false);
    expect(WRITE_TOOLS.has("consultar_ruc")).toBe(false);
  });

  it("marca editar_borrador como destructiva porque reemplaza todo el contenido", () => {
    const editDraft = ALL_TOOLS.find((tool) => tool.name === "editar_borrador");
    expect(editDraft?.annotations.destructiveHint).toBe(true);
    expect(editDraft?.description).toContain("confirmación explícita");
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

  // ── Story 977: IVA sin ambigüedad para agentes ───────────────────────────

  it("buscar_producto expone `iva` legible y `porcentaje` del backend (codigoTarifa se conserva)", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/products": {
        status: 200,
        body: {
          status: "success",
          data: [
            // shape nuevo del backend publicapi (Story 977)
            { codigo: "P-15", descripcion: "Licencia", precio: "50.00", iva: "15%", codigoTarifa: "4", ivaLegible: "15", porcentaje: 15 },
            { codigo: "P-0", descripcion: "Libro", precio: "10.00", iva: "0%", codigoTarifa: "0", ivaLegible: "0", porcentaje: 0 },
            // backend antiguo: solo codigoTarifa → se deriva del mapa inverso
            { codigo: "P-5", descripcion: "Insumo", precio: "5.00", codigoTarifa: "8" },
            // IVA no reconocido: sin iva legible, se conserva el descriptivo
            { codigo: "P-X", descripcion: "Especial", precio: "1.00", iva: "IVA especial" },
          ],
        },
      },
    });
    const client = new AurafactClient(BASE, fetchMock);

    const res = await callTool("buscar_producto", { texto: "lic" }, ctx, client);
    const items = (res as { data: { items: Array<Record<string, unknown>> } }).data.items;

    expect(items[0]).toMatchObject({ codigo: "P-15", iva: "15", porcentaje: 15, codigoTarifa: "4" });
    expect(items[1]).toMatchObject({ codigo: "P-0", iva: "0", porcentaje: 0, codigoTarifa: "0" });
    expect(items[2]).toMatchObject({ codigo: "P-5", iva: "5", porcentaje: 5, codigoTarifa: "8" });
    // desconocido: sin token ni porcentaje; no se inventa
    expect(items[3]).toMatchObject({ codigo: "P-X", porcentaje: null });
    expect(items[3]!["iva"]).toBe("IVA especial");
  });

  it("crear_factura: ítem sin `iva` usa el IVA legible del catálogo (prioridad catálogo > default)", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/clients/1792645831001": {
        body: { status: "success", data: { tipoIdentificacion: "04", identificacion: "1792645831001", razonSocial: "TECNOLOGIAS AVANZADAS COCORP S.A." } },
      },
      "/v1/products/PROD-1": {
        status: 200,
        body: { status: "success", data: { descripcion: "Servicio profesional", precio: "50.00", iva: "12%", codigoTarifa: "2", ivaLegible: "12", porcentaje: 12 } },
      },
      "/v1/invoices": { status: 201, body: { status: "success", data: { claveAcceso: "CL", estado: "en_procesamiento" } } },
    });
    const client = new AurafactClient(BASE, fetchMock);
    const emitCtx: AuthContext = { ...ctx, scopes: ["invoices:write"] };

    await callTool(
      "crear_factura",
      {
        cliente: { identificacion: "1792645831001" },
        items: [{ codigo: "PROD-1", cantidad: "2" }], // sin `iva`
      },
      emitCtx,
      client,
    );

    const invoices = fetchMock.calls.filter((c) => c.url.pathname === "/v1/invoices");
    const body = JSON.parse(String(invoices[0]!.init.body)) as { items: Array<{ codigoTarifa?: string }> };
    expect(body.items[0]!.codigoTarifa).toBe("2"); // 12% del catálogo, NO el default "4"
  });

  it("crear_factura: el `iva` explícito del ítem gana al del catálogo (prioridad explícito > catálogo)", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/clients/1792645831001": {
        body: { status: "success", data: { tipoIdentificacion: "04", identificacion: "1792645831001", razonSocial: "TECNOLOGIAS AVANZADAS COCORP S.A." } },
      },
      "/v1/products/PROD-1": {
        status: 200,
        body: { status: "success", data: { descripcion: "Licencia", precio: "50.00", codigoTarifa: "4", ivaLegible: "15", porcentaje: 15 } },
      },
      "/v1/invoices": { status: 201, body: { status: "success", data: { claveAcceso: "CL", estado: "en_procesamiento" } } },
    });
    const client = new AurafactClient(BASE, fetchMock);
    const emitCtx: AuthContext = { ...ctx, scopes: ["invoices:write"] };

    await callTool(
      "crear_factura",
      {
        cliente: { identificacion: "1792645831001" },
        items: [{ codigo: "PROD-1", cantidad: "2", iva: "exento" }],
      },
      emitCtx,
      client,
    );

    const invoices = fetchMock.calls.filter((c) => c.url.pathname === "/v1/invoices");
    const body = JSON.parse(String(invoices[0]!.init.body)) as { items: Array<{ codigoTarifa?: string }> };
    expect(body.items[0]!.codigoTarifa).toBe("7"); // explícito gana al "15" del catálogo
  });

  it("crear_factura: sin `iva` del ítem ni del catálogo aplica default '15'", async () => {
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

    await callTool(
      "crear_factura",
      {
        cliente: { identificacion: "1792645831001" },
        items: [{ codigo: "PROD-1", cantidad: "2" }],
      },
      emitCtx,
      client,
    );

    const invoices = fetchMock.calls.filter((c) => c.url.pathname === "/v1/invoices");
    const body = JSON.parse(String(invoices[0]!.init.body)) as { items: Array<{ codigoTarifa?: string }> };
    expect(body.items[0]!.codigoTarifa).toBe("4"); // default 15%
  });

  it("crear_producto envía `iva` legible al backend (no codigoTarifa)", async () => {
    const fetchMock = mockRouteFetch({
      "/v1/products": { status: 201, body: { status: "success", data: { codigo: "NUEVO-1" } } },
    });
    const client = new AurafactClient(BASE, fetchMock);
    const writeCtx: AuthContext = { ...ctx, scopes: ["products:write"] };

    await callTool(
      "crear_producto",
      { codigo: "NUEVO-1", descripcion: "Servicio", precio: "10.00", tipoProducto: "SERVICIO", iva: "5" },
      writeCtx,
      client,
    );

    const calls = fetchMock.calls.filter((c) => c.url.pathname === "/v1/products" && c.method === "POST");
    expect(calls.length).toBe(1);
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body["iva"]).toBe("5");
    expect(body["codigoTarifa"]).toBeUndefined();
  });
});
