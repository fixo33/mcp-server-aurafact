import { z } from "zod";
import type { ToolDef } from "./types.js";
import { READ_ONLY_ANNOTATIONS } from "./types.js";

/** `consultar_ruc` — scope `sri:lookup` (POST /v1/sri/lookup). */
export const consultarRuc: ToolDef = {
  name: "consultar_ruc",
  title: "Consultar contribuyente SRI / Query an Ecuador SRI taxpayer",
  description:
    "Consulta el registro público de contribuyentes del SRI de Ecuador por RUC o cédula ecuatoriana. Estos identificadores fiscales se usan exclusivamente para validar razón social, estado y régimen tributario; no son SSN ni licencias. Nunca infieras un RUC: usa esta tool para validar datos fiscales. " +
    "Queries Ecuador's public SRI taxpayer registry using an Ecuadorian RUC or national ID only to validate tax identity and status; never invent an identifier.",
  inputSchema: {
    identificacion: z.string().min(10).max(13).describe("Identificador fiscal ecuatoriano: RUC (13 dígitos) o cédula nacional (10 dígitos), usado para la consulta al registro público del SRI."),
    tipo: z.enum(["ruc", "cedula"]).optional().describe("Tipo de identificador ecuatoriano, si se conoce; por defecto se deduce de la longitud."),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  requiredScopes: ["sri:lookup"],
  async handler(args, ctx, client) {
    const body = args as { identificacion: string; tipo?: "ruc" | "cedula" };
    const res = await client.sriLookup(ctx.token, body as Record<string, unknown>);
    return {
      summary: "Consulta SRI realizada.",
      data: { contribuyente: res.data ?? {}, pagination: res.pagination },
    };
  },
};

export default consultarRuc;
