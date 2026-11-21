import type { AuthContext } from "../auth/context.js";
import type { AurafactClient } from "../api/aurafact-client.js";
import { BusinessError, type ToolDef, type ToolResult } from "./types.js";

// re-exports que consume server.ts (ToolDef, BusinessError)
export { BusinessError, type ToolDef, type ToolResult } from "./types.js";
import { perfilEmisor } from "./perfil.js";import { buscarCliente, crearCliente } from "./clientes.js";
import { buscarProducto, crearProducto } from "./productos.js";
import { consultarRuc } from "./sri.js";
import { consultarDocumento, descargarRide, listarRecibidos, listarRecientes } from "./documentos.js";
import { resumenFacturacion } from "./estadisticas.js";
import { crearFactura, crearNotaCredito, crearRetencion, editarBorrador, emitirBorrador, eliminarBorrador } from "./emision.js";
import { anularFactura } from "./anulacion.js";
import { convertirProforma, crearProforma } from "./proformas.js";
import { crearRecurrente } from "./recurrentes.js";

/** Códigos MCP del manejador de errores (Story 972 §4). */
export const SCOPES_ERROR_CODE = -32003;
export const SCOPES_ERROR = "SCOPE_INSUFICIENTE" as const;

/** Registro de tools (21 — Story 973 / 975 / 976); orden del catálogo. */
export const ALL_TOOLS: ToolDef[] = [
  perfilEmisor,
  buscarCliente,
  crearCliente,
  buscarProducto,
  crearProducto,
  consultarRuc,
  consultarDocumento,
  listarRecientes,
  listarRecibidos,
  descargarRide,
  resumenFacturacion,
  crearFactura,
  crearNotaCredito,
  crearRetencion,
  editarBorrador,
  emitirBorrador,
  eliminarBorrador,
  crearProforma,
  convertirProforma,
  crearRecurrente,
  anularFactura,
];

/** Tools que consumen el límite de escrituras (20/min por sesión). */
export const WRITE_TOOLS = new Set([
  "crear_cliente",
  "crear_producto",
  "crear_factura",
  "crear_nota_credito",
  "crear_retencion",
  "editar_borrador",
  "emitir_borrador",
  "eliminar_borrador",
  "crear_proforma",
  "convertir_proforma",
  "crear_recurrente",
  "anular_factura",
]);

/** Error de scopes insuficientes (mensaje ES/EN). */
export class ScopeError extends Error {
  readonly requiredScopes: string[];
  readonly missing: string[];
  readonly tool: string;

  constructor(requiredScopes: string[], missing: string[], tool: string) {
    super(
      `El token no incluye los scopes requeridos por la tool '${tool}': requiere ${requiredScopes.join(", ")}; falta ${missing.join(", ")}.`,
    );
    this.name = "ScopeError";
    this.requiredScopes = requiredScopes;
    this.missing = missing;
    this.tool = tool;
  }
}

// índice por name para callTool (O(1))
const byName = new Map<string, ToolDef>();
for (const tool of ALL_TOOLS) {
  byName.set(tool.name, tool);
}/**
 * Ejecuta una tool del registro alto nivel (sin control de scopes: eso vive
 * en `runTool` de server.ts). Devuelve `{ summary, data }`.
 */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  ctx: AuthContext,
  client: AurafactClient,
): Promise<ToolResult> {
  const tool = byName.get(name);
  if (!tool) {
    throw new BusinessError(
      "tool_no_encontrada",
      `La tool ''${name}'' no está registrada en este servidor MCP.`,
      "Revisa el nombre con tools/list.",
      { name },
    );
  }
  return tool.handler(args, ctx, client);
}
