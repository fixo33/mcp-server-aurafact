import { z } from "zod";
import type { ToolDef, ToolResult } from "./types.js";
import { BusinessError, WRITE_ANNOTATIONS } from "./types.js";

/** `crear_proforma` / `convertir_proforma` — scopes `proformas:write` (+ `invoices:write`). */

export const crearProforma: ToolDef = {
  name: "crear_proforma",
  title: "Crear proforma / Create a quotation",
  description:
    "Crea una proforma (cotización) con validez configurable. No emite documentos tributarios. " +
    "Creates a quotation (no tax document).",
  inputSchema: {
    cliente: z.object({
      identificacion: z.string().optional(),
      tipoIdentificacion: z.string().length(2).optional(),
      razonSocial: z.string().optional(),
      direccion: z.string().optional(),
      email: z.string().email().optional(),
      telefono: z.string().optional(),
    }),
    items: z
      .array(
        z.object({
          codigo: z.string().optional(),
          descripcion: z.string().optional(),
          cantidad: z.string().regex(/^\d+(\.\d{1,6})?$/),
          precioUnitario: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
          descuento: z.string().regex(/^\d+(\.\d{1,6})?$/).optional().default("0.00"),
        }),
      )
      .min(1)
      .max(50),
    validezDias: z.number().int().min(1).max(90).optional().describe("Días de validez de la proforma."),
  },
  annotations: WRITE_ANNOTATIONS,
  requiredScopes: ["proformas:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      cliente: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
      validezDias?: number;
    };
    const res = await client.createProforma(ctx.token, {
      cliente: body.cliente,
      items: body.items,
      ...(body.validezDias ? { validezDias: body.validezDias } : {}),
    });
    return {
      summary: "Proforma creada.",
      data: { proforma: res.data ?? {} },
    };
  },
};

export const convertirProforma: ToolDef = {
  name: "convertir_proforma",
  title: "Convertir proforma a factura / Convert a quotation to an invoice",
  description:
    "Convierte una proforma en factura electrónica. Requiere scopes `proformas:write` e `invoices:write`. Es idempotente en reintentos con el mismo request. " +
    "Converts a quotation into an invoice.",
  inputSchema: {
    proformaId: z.string().describe("Id de la proforma a convertir."),
    idempotencyKey: z.string().optional(),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["proformas:write", "invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as { proformaId: string; idempotencyKey?: string };
    const proforma = await client.getProforma(ctx.token, body.proformaId).catch(() => undefined);
    if (proforma === undefined) {
      throw new BusinessError(
        "proforma_no_existe",
        `La proforma ${body.proformaId} no existe.`,
        "Lista las proformas recientes o verifica el id.",
        { proformaId: body.proformaId },
      );
    }
    const res = await client.convertProforma(ctx.token, body.proformaId, body.idempotencyKey);
    return {
      summary: "Proforma convertida a factura.",
      data: { conversion: res.data ?? {} },
    };
  },
};
