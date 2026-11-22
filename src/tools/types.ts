import type { ZodRawShape } from "zod";
import type { AuthContext } from "../auth/context.js";
import type { AurafactClient } from "../api/aurafact-client.js";

/**
 * Definiciones comunes del registro de tools (Story 972 §4 / Story 973).
 * El `inputSchema` es un ZodRawShape: el SDK MCP lo convierte a JSON Schema.
 */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** Contexto de ejecución de la tool (el AuthContext del request). */
export type ToolContext = AuthContext;

/** Resultado normalizado de una tool: resumen + datos estructurados (≤ 8 KB). */
export interface ToolResult {
  summary: string;
  data: Record<string, unknown>;
}

export type ToolDef = {
  name: string;
  title: string;
  /** Descripción bilingüe orientada a la decisión del LLM. */
  description: string;
  inputSchema: ZodRawShape;
  annotations: ToolAnnotations;
  requiredScopes: string[];
  handler(args: Record<string, unknown>, ctx: ToolContext, client: AurafactClient): Promise<ToolResult>;
};

/**
 * Error de negocio de una tool: `code` + `codeName` + `message` + `remediation`
 * (p. ej. `cliente_no_existe`, `producto_no_existe`, `not_authorizable`).
 */
export class BusinessError extends Error {
  readonly code: number;
  readonly codeName: string;
  readonly remediation: string;
  readonly data: Record<string, unknown> | undefined;

  constructor(codeName: string, message: string, remediation: string, data?: Record<string, unknown>) {
    super(message);
    this.name = "BusinessError";
    this.code = -32000;
    this.codeName = codeName;
    this.remediation = remediation;
    this.data = data;
  }

  toPayload(): {
    code: number;
    codeName: string;
    message: string;
    remediation: string;
    data?: Record<string, unknown>;
  } {
    return {
      code: this.code,
      codeName: this.codeName,
      message: this.message,
      remediation: this.remediation,
      ...(this.data !== undefined ? { data: this.data } : {}),
    };
  }
}

// ── Constantes compartidas ──────────────────────────────────────────────────

/** Máximo de ítems por página que una tool devuelve (respuesta ≤ 8 KB). */
export const MAX_ITEMS = 10;

/** Porcentaje de IVA legible → `codigoTarifa` del SRI (Story 973: 7 casos).
 *  Story 977: vocabulario canonico compartido — el token `IvaLegible` es el
 *  mismo que el backend expone en `ivaLegible` del catálogo de productos. */
export type IvaLegible = "0" | "5" | "12" | "14" | "15" | "exento" | "no_objeto";

export const IVA_A_CODIGO_TARIFA: Record<IvaLegible, string> = {
  "0": "0",
  "5": "8",
  "12": "2",
  "14": "3",
  "15": "4",
  exento: "7",
  no_objeto: "6",
};

/** Mapa inverso, derivado del anterior (una sola fuente de verdad, Story 977):
 *  codigoTarifa SRI → token legible. NO agregar entradas sueltas aquí. */
export const CODIGO_TARIFA_A_IVA: Record<string, IvaLegible> = Object.fromEntries(
  Object.entries(IVA_A_CODIGO_TARIFA).map(([iva, codigo]) => [codigo, iva as IvaLegible]),
);

/** Porcentaje numérico por token legible; exento/no_objeto no aplican tarifa (0)
 *  y la distinción vive en el token (Story 977). */
export const PORCENTAJE_IVA: Record<IvaLegible, number> = {
  "0": 0,
  "5": 5,
  "12": 12,
  "14": 14,
  "15": 15,
  exento: 0,
  no_objeto: 0,
};

/** Annotations estándar para tools de lectura. */
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Annotations estándar para tools de escritura (no destructivas). */
export const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/** Annotations para `anular_factura` (destructiva, Story 973). */
export const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};
