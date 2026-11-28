import { z } from "zod";
import type { ToolDef, ToolResult } from "./types.js";
import { BusinessError, MAX_ITEMS, READ_ONLY_ANNOTATIONS, WRITE_ANNOTATIONS } from "./types.js";

/** `buscar_cliente` / `crear_cliente` — scopes `clients:read` / `clients:write`. */

export const buscarCliente: ToolDef = {
  name: "buscar_cliente",
  title: "Buscar cliente / Search a client",
  description:
    "Busca clientes del emisor por razón social o por RUC/cédula ecuatoriana exactos. " +
    "RUC y cédula son identificadores tributarios ecuatorianos; la identificación es opcional y solo se usa para localizar al cliente en el catálogo fiscal. " +
    "Devuelve los matches con su puntaje y campo encontrado. " +
    "Searches the issuer's clients by business name or Ecuadorian tax ID (RUC/cédula). The ID is optional and used only to locate a fiscal customer.",
  inputSchema: {
    texto: z.string().optional().describe("Texto libre de búsqueda (razón social)."),
    identificacion: z.string().optional().describe("Identificador tributario ecuatoriano opcional: RUC (13 dígitos) o cédula (10 dígitos); no es un SSN ni una licencia."),
    limite: z.number().int().min(1).max(MAX_ITEMS).optional().default(MAX_ITEMS),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["clients:read"],
  async handler(args, ctx, client) {
    const query = args as { texto?: string; identificacion?: string; limite?: number };
    const res = await client.listClients(ctx.token, {
      search: query.texto,
      identificacion: query.identificacion,
      page: 1,
      limit: query.limite ?? MAX_ITEMS,
    });
    const data = res.data ?? [];
    const items = Array.isArray(data) ? data : [data];
    if (items.length === 0) {
      throw new BusinessError(
        "cliente_no_encontrado",
        "No hay clientes que coincidan con la búsqueda.",
        "Usa crear_cliente para darlo de alta, o busca por identificación exacta.",
      );
    }
    return {
      summary: `${items.length} cliente(s) encontrado(s).`,
      data: { items, pagination: res.pagination },
    };
  },
};

export const crearCliente: ToolDef = {
  name: "crear_cliente",
  title: "Crear cliente / Create a client",
  description:
    "Crea un cliente en el catálogo fiscal del emisor. La identificación se usa para comprobantes del SRI: RUC o cédula ecuatorianos, o el identificador admitido por el tipo de documento fiscal elegido (por ejemplo, pasaporte para tipo 06). No infiere datos: usa consultar_ruc si falta información y solicita solo los datos necesarios para facturar. " +
    "Creates a fiscal customer for Ecuador SRI invoices. The identifier is used only for the SRI document type selected (for example, Ecuadorian RUC/cédula or passport where accepted), not for general identity verification. Never invent fiscal data.",
  inputSchema: {
    tipoIdentificacion: z.string().length(2).describe("Tipo de identificación tributaria ecuatoriana: 04 RUC, 05 cédula, 06 pasaporte, 07 consumidor final, 08 exterior."),
    identificacion: z.string().describe("Identificación fiscal requerida por el tipo de comprobante SRI elegido: RUC (13 dígitos), cédula ecuatoriana (10 dígitos) u otro tipo admitido."),
    razonSocial: z.string().min(1),
    direccion: z.string().optional(),
    email: z.string().email().optional(),
    telefono: z.string().optional(),
  },
  annotations: WRITE_ANNOTATIONS,
  requiredScopes: ["clients:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      tipoIdentificacion: string;
      identificacion: string;
      razonSocial: string;
      direccion?: string;
      email?: string;
      telefono?: string;
    };
    const res = await client.createClient(ctx.token, body as Record<string, unknown>);
    return {
      summary: `Cliente ${body.identificacion} creado.`,
      data: { cliente: res.data ?? {} },
    };
  },
};

export default { buscarCliente, crearCliente } as const;
