import { z } from "zod";
import type { ToolDef, ToolResult } from "./types.js";
import {
  BusinessError,
  CODIGO_TARIFA_A_IVA,
  IVA_A_CODIGO_TARIFA,
  MAX_ITEMS,
  PORCENTAJE_IVA,
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  type IvaLegible,
} from "./types.js";

/** `buscar_producto` / `crear_producto` — scopes `products:read` / `products:write`. */

/**
 * Story 977: normaliza el IVA del producto para que el agente no confunda
 * el código SRI con el porcentaje. Prioridad: `ivaLegible` del backend →
 * derivado de `codigoTarifa` (backend antiguo) → sin cambio (IVA no reconocido).
 * `codigoTarifa` se conserva intacto (compatibilidad).
 */
function normalizarIvaProducto(item: Record<string, unknown>): Record<string, unknown> {
  const delCatalogo = CODIGO_TARIFA_A_IVA[String(item["codigoTarifa"] ?? "")];
  const ivaLegible = (item["ivaLegible"] ?? delCatalogo) as IvaLegible | undefined;
  const porcentaje = ivaLegible && ivaLegible in PORCENTAJE_IVA ? PORCENTAJE_IVA[ivaLegible] : null;
  return { ...item, iva: ivaLegible ?? item["iva"], porcentaje };
}

export const buscarProducto: ToolDef = {
  name: "buscar_producto",
  title: "Buscar producto / Search a product",
  description:
    "Busca productos del catálogo por texto o código exacto. El resultado incluye `iva` legible (0, 5, 12, 14, 15, exento, no_objeto) y `porcentaje`; usa `iva` al crear documentos. `codigoTarifa` es el código interno del SRI y NO es el porcentaje. " +
    "Search products by text or exact code; results include readable `iva` and `porcentaje` — use `iva` when creating documents; `codigoTarifa` is the internal SRI tariff code (NOT the percentage).",
  inputSchema: {
    texto: z.string().optional().describe("Texto libre de búsqueda (descripción)."),
    codigo: z.string().optional().describe("Código exacto del producto."),
    limite: z.number().int().min(1).max(MAX_ITEMS).optional().default(MAX_ITEMS),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["products:read"],
  async handler(args, ctx, client) {
    const query = args as { texto?: string; codigo?: string; limite?: number };
    const res = await client.listProducts(ctx.token, {
      search: query.texto,
      codigo: query.codigo,
      page: 1,
      limit: query.limite ?? MAX_ITEMS,
    });
    const data = res.data ?? [];
    const items = (Array.isArray(data) ? data : [data]).map(normalizarIvaProducto);
    if (items.length === 0) {
      throw new BusinessError(
        "producto_no_encontrado",
        "No hay productos que coincidan con la búsqueda.",
        "Usa crear_producto para agregarlo al catálogo.",
      );
    }
    return {
      summary: `${items.length} producto(s) encontrado(s).`,
      data: { items, pagination: res.pagination },
    };
  },
};

export const crearProducto: ToolDef = {
  name: "crear_producto",
  title: "Crear producto / Create a product",
  description:
    "Crea un producto o servicio en el catálogo del emisor. El IVA se expresa legible (0, 5, 12, 14, 15, exento, no_objeto) y el backend lo traduce a codigoTarifa del SRI. " +
    "Creates a catalog product; IVA is given as a readable percentage.",
  inputSchema: {
    codigo: z.string().min(1).describe("Código único del producto."),
    descripcion: z.string().min(1),
    precio: z.string().regex(/^\d+(\.\d{1,6})?$/).describe("Precio unitario, p. ej. `45.50`."),
    tipoProducto: z.string().min(1).describe("Producto o servicio según catálogo del backend."),
    iva: z.enum(["0", "5", "12", "14", "15", "exento", "no_objeto"]).optional().default("15"),
  },
  annotations: WRITE_ANNOTATIONS,
  requiredScopes: ["products:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      codigo: string;
      descripcion: string;
      precio: string;
      tipoProducto: string;
      iva?: "0" | "5" | "12" | "14" | "15" | "exento" | "no_objeto";
    };
    // Story 977: el backend publicapi espera `iva` legible (PublicProductoRequest);
    // envía el token tal cual y el backend lo canoniza (toCodigoTarifa → toIva).
    const iva = body.iva ?? "15";
    if (!(iva in IVA_A_CODIGO_TARIFA)) {
      throw new BusinessError(
        "iva_invalido",
        `El porcentaje de IVA '${iva}' no es válido.`,
        "Usa uno de: 0, 5, 12, 14, 15, exento, no_objeto.",
        { iva },
      );
    }
    const res = await client.createProduct(ctx.token, {
      codigo: body.codigo,
      descripcion: body.descripcion,
      precio: body.precio,
      tipoProducto: body.tipoProducto,
      iva,
    });
    return {
      summary: `Producto ${body.codigo} creado.`,
      data: { producto: res.data ?? {} },
    };
  },
};

export default { buscarProducto, crearProducto } as const;
