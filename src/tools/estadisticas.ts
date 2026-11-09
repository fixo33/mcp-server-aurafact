import { z } from "zod";
import type { ToolDef } from "./types.js";
import { READ_ONLY_ANNOTATIONS } from "./types.js";

/** `resumen_facturacion` — scope `stats:read` (GET /v1/statistics/summary). */
export const resumenFacturacion: ToolDef = {
  name: "resumen_facturacion",
  title: "Resumen de facturación / Invoicing summary",
  description:
    "Devuelve totales de facturación (hoy / semana / mes por tipo de documento) con filtros de rango. " +
    "Returns invoicing totals for a date range.",
  inputSchema: {
    desde: z.string().optional().describe("Fecha desde (YYYY-MM-DD)."),
    hasta: z.string().optional().describe("Fecha hasta (YYYY-MM-DD)."),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["stats:read"],
  async handler(args, ctx, client) {
    const query = args as { desde?: string; hasta?: string };
    const res = await client.statisticsSummary(ctx.token, { desde: query.desde, hasta: query.hasta });
    return {
      summary: "Resumen de facturación.",
      data: { resumen: res.data ?? {}, pagination: res.pagination },
    };
  },
};

export default resumenFacturacion;
