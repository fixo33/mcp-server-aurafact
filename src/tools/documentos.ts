import { z } from "zod";
import type { ToolDef, ToolResult } from "./types.js";
import { BusinessError, MAX_ITEMS, READ_ONLY_ANNOTATIONS } from "./types.js";

/**
 * `consultar_documento` / `listar_recientes` / `listar_recibidos` /
 * `descargar_ride` — scope `invoices:read`.
 */

export const consultarDocumento: ToolDef = {
  name: "consultar_documento",
  title: "Consultar documento / Query a document",
  description:
    "Devuelve el estado de un comprobante emitido (factura/nota): estado SRI (autorizado, rechazado, en procesamiento), totales, mensajes del SRI y claves de acceso. " +
    "Query an issued voucher's SRI status, totals and messages.",
  inputSchema: {
    id: z.string().optional().describe("Id del documento en el backend."),
    claveAcceso: z.string().optional().describe("Clave de acceso SRI (49 dígitos), alternativa al id."),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["invoices:read"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const query = args as { id?: string; claveAcceso?: string };
    if (!query.id && !query.claveAcceso) {
      throw new BusinessError(
        "parametro_requerido",
        "Se requiere `id` o `claveAcceso`.",
        "Obtén el id con listar_recientes o la clave de acceso del comprobante.",
      );
    }
    const res = await client.getDocument(ctx.token, String(query.id ?? query.claveAcceso));
    return {
      summary: "Documento consultado.",
      data: { documento: res.data ?? {} },
    };
  },
};

export const listarRecientes: ToolDef = {
  name: "listar_recientes",
  title: "Listar comprobantes recientes / List recent documents",
  description:
    "Lista los documentos emitidos con filtros por fecha, tipo y estado (incluye borradores/pendientes, Story 975). Resultado paginado y recortado a 10 ítems por página. " +
    "Lists issued documents with pagination.",
  inputSchema: {
    desde: z.string().optional().describe("Fecha desde (YYYY-MM-DD)."),
    hasta: z.string().optional().describe("Fecha hasta (YYYY-MM-DD)."),
    tipo: z.string().optional().describe("tipoDocumento SRI: 01 factura, 04 nota de crédito, 07 retención."),
    estado: z
      .enum(["pendiente", "borrador", "en_procesamiento", "autorizado", "no_autorizado", "anulado", "error"])
      .optional()
      .describe(
        "`pendiente`/`borrador` = borradores guardados sin emitir (Story 975); `en_procesamiento` en tránsito al SRI; `autorizado`, `error` (rechazado), `anulado`.",
      ),
    identificacion: z.string().optional().describe("Identificación del cliente."),
    limite: z.number().int().min(1).max(MAX_ITEMS).optional().default(MAX_ITEMS),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["invoices:read"],
  async handler(args, ctx, client) {
    const query = args as {
      desde?: string;
      hasta?: string;
      tipo?: string;
      estado?: string;
      identificacion?: string;
      limite?: number;
    };
    const res = await client.listDocuments(ctx.token, {
      fechaDesde: query.desde,
      fechaHasta: query.hasta,
      estado: query.estado,
      identificacion: query.identificacion,
      page: 1,
      limit: query.limite ?? MAX_ITEMS,
    });
    const items = Array.isArray(res.data) ? res.data : [];
    return {
      summary: `${items.length} documento(s) listado(s).`,
      data: { items, pagination: res.pagination },
    };
  },
};

export const listarRecibidos: ToolDef = {
  name: "listar_recibidos",
  title: "Listar comprobantes recibidos / List received documents",
  description:
    "Lista los comprobantes recibidos de proveedores (importación con api-admin) con filtros por fecha y proveedor. " +
    "Lists received documents from suppliers.",
  inputSchema: {
    desde: z.string().optional().describe("Fecha desde (YYYY-MM-DD)."),
    hasta: z.string().optional().describe("Fecha hasta (YYYY-MM-DD)."),
    proveedor: z.string().optional().describe("Identificación del proveedor."),
    tipo: z.string().optional().describe("Tipo de comprobante."),
    limite: z.number().int().min(1).max(MAX_ITEMS).optional().default(MAX_ITEMS),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["invoices:read"],
  async handler(args, ctx, client) {
    const query = args as {
      desde?: string;
      hasta?: string;
      proveedor?: string;
      tipo?: string;
      limite?: number;
    };
    const res = await client.listDocuments(ctx.token, {
      fechaDesde: query.desde,
      fechaHasta: query.hasta,
      identificacion: query.proveedor,
      page: 1,
      limit: query.limite ?? MAX_ITEMS,
    });
    const items = Array.isArray(res.data) ? res.data : [];
    return {
      summary: `${items.length} recibido(s) listado(s).`,
      data: { items, pagination: res.pagination, nota: "recibidos importados vía api-admin" },
    };
  },
};

export const descargarRide: ToolDef = {
  name: "descargar_ride",
  title: "Descargar RIDE / Download the RIDE PDF",
  description:
    "Descarga el PDF autorizado (RIDE) de un comprobante. Devuelve el PDF en base64 o los metadatos si excede el límite del modelo. " +
    "Downloads the authorized RIDE PDF as base64.",
  inputSchema: {
    id: z.string().describe("Id del documento."),
    formato: z.string().optional().describe("Tamaño de página: `a4`, `letter` (por defecto `a4`)."),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["invoices:read"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const query = args as { id: string; formato?: string };
    const ride = await client.downloadRide(ctx.token, query.id, query.formato ?? "a4");
    if (ride.bytes > RIDE_MAX_BYTES) {
      throw new BusinessError(
        "ride_demasiado_grande",
        `El PDF (${ride.bytes} bytes) excede el límite de ${RIDE_MAX_BYTES} bytes para el contexto del modelo.`,
        "Descárgalo desde el frontend de Aurafact o pide su reenvío por email.",
        { bytes: ride.bytes, id: query.id },
      );
    }
    return {
      summary: `RIDE descargado (${ride.bytes} bytes).`,
      data: { id: query.id, formato: query.formato ?? "a4", base64: ride.base64 },
    };
  },
};

/** Límite conservador para no romper el contexto del modelo (Story 973: riesgo base64 gigante). */
const RIDE_MAX_BYTES = 96 * 1024;
