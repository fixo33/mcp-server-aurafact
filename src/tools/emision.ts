import { z } from "zod";
import type { AurafactClient } from "../api/aurafact-client.js";
import type { ToolDef, ToolResult } from "./types.js";
import { BusinessError, CODIGO_TARIFA_A_IVA, IVA_A_CODIGO_TARIFA, WRITE_ANNOTATIONS } from "./types.js";

/**
 * `crear_factura` / `crear_nota_credito` / `crear_retencion` — scope
 * `invoices:write`. Pipeline de Story 973:
 *  1. resuelve cliente (`identificacion` → GET /v1/clients/{id})
 *  2. resuelve ítems por `codigo` del catálogo (precio + codigoTarifa)
 *  3. resuelve el IVA del ítem (Story 977): explícito > catálogo
 *     (`ivaLegible` del producto) > default "15"; mapea el token legible →
 *     `codigoTarifa` del SRI (7 casos)
 *  4. POST /v1/invoices con `X-Idempotency-Key`
 * Story 975: `guardarBorrador` envía `emitir:false` (guarda sin enviar al SRI);
 *  `emitir_borrador` encola el borrador guardado vía `POST /v1/documents/{id}/retry`.
 */

const ItemSchema = z.object({
  codigo: z.string().optional().describe("Código en el catálogo (preferido)."),
  descripcion: z.string().optional(),
  cantidad: z.string().regex(/^\d+(\.\d{1,6})?$/).describe("Cantidad decimal, p. ej. `3.50`."),
  precioUnitario: z.string().regex(/^\d+(\.\d{1,6})?$/).optional().describe("Requerido si no se envía `codigo`."),
  descuento: z.string().regex(/^\d+(\.\d{1,6})?$/).optional().default("0.00"),
  // Story 977: sin default aquí — si el ítem omite `iva` se usa el IVA legible
  // del catálogo (producto resuelto por `codigo`) y, si no hay, "15".
  // Ver prioridad documentada en resolveItem.
  iva: z.enum(["0", "5", "12", "14", "15", "exento", "no_objeto"]).optional(),
});
type ItemArgs = z.infer<typeof ItemSchema>;

const FormaPagoSchema = z.object({
  codigo: z.enum(["01", "16", "17", "18", "19", "20", "21"]).optional().default("20"),
  plazo: z.number().int().min(0).optional().default(0),
  unidadTiempo: z.enum(["dias", "meses"]).optional().default("dias"),
});
type FormaPagoArgs = z.infer<typeof FormaPagoSchema>;

function numero(valor: string): number {
  return Number.parseFloat(valor || "0");
}

/** Esquema del cliente (compartido por crear_factura y editar_borrador, Story 976). */
const ClienteSchema = z
  .object({
    identificacion: z.string().optional().describe("RUC (13) o cédula (10) si ya existe en el catálogo."),
    tipoIdentificacion: z.string().length(2).optional(),
    razonSocial: z.string().optional(),
    direccion: z.string().optional(),
    email: z.string().email().optional(),
    telefono: z.string().optional(),
  })
  .describe("Usa `identificacion` si ya existe; si no, envía los datos completos.");
type ClienteArgs = z.infer<typeof ClienteSchema>;

export const crearFactura: ToolDef = {
  name: "crear_factura",
  title: "Emitir factura electrónica / Issue an electronic invoice",
  description:
    "Emite una factura electrónica (SRI Ecuador). La emisión es asíncrona: devuelve `claveAcceso` y `estado`; usa consultar_documento para verificar la autorización. Resuelve cliente por `identificacion` e ítems por `codigo` de catálogo (no infieras precios). Con `guardarBorrador: true` NO se envía al SRI: guarda un borrador (estado pendiente) que se emite luego con emitir_borrador. Confirma con el usuario si el monto supera su umbral habitual. " +
    "Issues an Ecuador SRI invoice; async emission with idempotencyKey support. guardarBorrador=true saves as draft without SRI submission.",
  inputSchema: {
    cliente: ClienteSchema,
    items: z.array(ItemSchema).min(1).max(50),
    formaPago: FormaPagoSchema.optional(),
    email: z.string().optional().describe("Si se envía, el RIDE se manda a este correo tras autorizar."),
    guardarBorrador: z
      .boolean()
      .optional()
      .default(false)
      .describe("true = guarda como borrador (pendiente, NO se envía al SRI); emítelo luego con `emitir_borrador`. Default false = emite directo."),
    idempotencyKey: z.string().optional().describe("Evita duplicados en reintentos (cache 24 h)."),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      cliente: ClienteArgs;
      items: ItemArgs[];
      formaPago?: FormaPagoArgs;
      email?: string;
      guardarBorrador?: boolean;
      idempotencyKey?: string;
    };

    const cliente = body.cliente.identificacion
      ? await resolveCliente(ctx.token, body.cliente.identificacion, client)
      : { tipoIdentificacion: body.cliente.tipoIdentificacion, identificacion: body.cliente.identificacion, razonSocial: body.cliente.razonSocial, direccion: body.cliente.direccion, email: body.cliente.email, telefono: body.cliente.telefono };

    const items = await Promise.all(body.items.map((item) => resolveItem(ctx.token, item, client)));
    const total = items.reduce((sum, item) => sum + numero(item.cantidad) * numero(item.precioUnitario), 0);
    const formasPago = body.formaPago
      ? [
          {
            codigo: body.formaPago.codigo,
            total: total.toFixed(2),
            plazo: body.formaPago.plazo,
            unidadTiempo: body.formaPago.unidadTiempo,
          },
        ]
      : undefined;

    const res = await client.emitInvoice(
      ctx.token,
      {
        tipoDocumento: "01",
        cliente,
        items,
        ...(formasPago ? { formasPago } : {}),
        ...(body.email ? { email: body.email } : {}),
        // Story 975: guardarBorrador → emitir:false (el backend guarda el
        // borrador sin encolar al SRI). Sin el flag no se envía el campo.
        ...(body.guardarBorrador ? { emitir: false } : {}),
      },
      body.idempotencyKey,
    );
    return {
      summary: body.guardarBorrador
        ? "Factura guardada como borrador (pendiente; NO enviada al SRI). Revisa su contenido y emítela con emitir_borrador cuando el usuario lo confirme."
        : "Factura emitida (asíncrona); usa consultar_documento para verificar la autorización.",
      data: { emision: res.data ?? {} },
    };
  },
};

export const crearNotaCredito: ToolDef = {
  name: "crear_nota_credito",
  title: "Emitir nota de crédito / Issue a credit note",
  description:
    "Emite una nota de crédito asociada a un comprobante autorizado. Nota: el backend aún solo soporta tipoDocumento 01 (factura); el soporte 04/05 es pendiente. " +
    "Issues a credit note; backend support for doc types 04/05 is pending.",
  inputSchema: {
    documentoReferencia: z.string().describe("Id o clave de acceso del comprobante de referencia."),
    motivo: z.string().min(5).max(300).describe("Motivo de la nota (mínimo 5 caracteres)."),
    items: z.array(ItemSchema).min(1).max(50),
    idempotencyKey: z.string().optional(),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as { documentoReferencia: string; motivo: string; items: ItemArgs[]; idempotencyKey?: string };
    const items = await Promise.all(body.items.map((item) => resolveItem(ctx.token, item, client)));
    const res = await client.emitInvoice(
      ctx.token,
      {
        tipoDocumento: "04",
        documentoReferencia: body.documentoReferencia,
        motivo: body.motivo,
        items,
      },
      body.idempotencyKey,
    );
    return {
      summary: "Nota de crédito enviada (emisión 04/05 pendiente en el backend; documenta el resultado).",
      data: { emision: res.data ?? {} },
    };
  },
};

export const crearRetencion: ToolDef = {
  name: "crear_retencion",
  title: "Emitir retención / Issue a withholding voucher",
  description:
    "Emite un comprobante de retención (tipo 07) asociado a un documento recibido. Soporte backend pendiente. " +
    "Issues a withholding voucher (backend support pending).",
  inputSchema: {
    documentoReferencia: z.string().describe("Id del documento de referencia."),
    retenciones: z
      .array(
        z.object({
          codigo: z.string().describe("Código de retención SRI."),
          porcentaje: z.string().regex(/^\d+(\.\d{1,6})?$/),
          baseImponible: z.string().regex(/^\d+(\.\d{1,6})?$/),
        }),
      )
      .min(1),
    idempotencyKey: z.string().optional(),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      documentoReferencia: string;
      retenciones: Array<{ codigo: string; porcentaje: string; baseImponible: string }>;
      idempotencyKey?: string;
    };
    const res = await client.emitInvoice(
      ctx.token,
      {
        tipoDocumento: "07",
        documentoReferencia: body.documentoReferencia,
        retenciones: body.retenciones,
      },
      body.idempotencyKey,
    );
    return {
      summary: "Retención enviada (soporte 07 pendiente en el backend).",
      data: { emision: res.data ?? {} },
    };
  },
};

// ── Pipeline (Story 973: "resuelve dependencias") ───────────────────────────

async function resolveCliente(
  token: string,
  identificacion: string,
  client: AurafactClient,
): Promise<Record<string, unknown>> {
  try {
    const res = await client.getClient(token, identificacion);
    return res.data ?? { identificacion };
  } catch {
    throw new BusinessError(
      "cliente_no_existe",
      `El cliente ${identificacion} no existe en el catálogo.`,
      "Búscalo con buscar_cliente o créalo con crear_cliente antes de emitir.",
      { identificacion },
    );
  }
}

async function resolveItem(
  token: string,
  item: ItemArgs,
  client: AurafactClient,
): Promise<{ cantidad: string; precioUnitario: string; [key: string]: unknown }> {
  let codigoPrincipal = item.codigo ?? "";
  let descripcion = item.descripcion ?? "";
  let precioUnitario = item.precioUnitario ?? "";
  let catalogo: Record<string, unknown> | null = null;

  if (item.codigo) {
    try {
      const res = await client.getProduct(token, item.codigo);
      catalogo = res.data ?? {};
      descripcion = String(catalogo["descripcion"] ?? descripcion);
      precioUnitario = String(catalogo["precio"] ?? precioUnitario);
      codigoPrincipal = item.codigo;
    } catch (err) {
      if (err instanceof BusinessError) throw err;
      throw new BusinessError(
        "producto_no_existe",
        `El producto ${item.codigo} no está en el catálogo.`,
        "Búscalo con buscar_producto o créalo con crear_producto.",
        { codigo: item.codigo },
      );
    }
  }

  if (!descripcion || !precioUnitario) {
    throw new BusinessError(
      "item_incompleto",
      "Cada ítem requiere `codigo` (en catálogo) o `descripcion` + `precioUnitario`.",
      "Envía el código del producto, o descripción y precio explícitos.",
      { item },
    );
  }

  // Story 977 — prioridad del IVA del ítem:
  //   1. `iva` explícito del item (decisión del LLM)
  //   2. `iva` legible del catálogo: `ivaLegible` del producto resuelto por
  //      `codigo`, o derivado de su `codigoTarifa` si el backend no lo trae
  //   3. default "15" (tarifa general vigente)
  // El schema NO aplica default a `iva`: omitirlo ≠ enviarlo explícito.
  let iva = item.iva as string | undefined;
  if (!iva && catalogo) {
    const delCatalogo = catalogo["ivaLegible"] ?? CODIGO_TARIFA_A_IVA[String(catalogo["codigoTarifa"] ?? "")];
    if (typeof delCatalogo === "string" && delCatalogo in IVA_A_CODIGO_TARIFA) {
      iva = delCatalogo;
    }
  }
  const efectivo = iva ?? "15";
  const codigoTarifa = IVA_A_CODIGO_TARIFA[efectivo as keyof typeof IVA_A_CODIGO_TARIFA];
  if (!codigoTarifa) {
    throw new BusinessError(
      "iva_invalido",
      `El porcentaje de IVA '${efectivo}' no es válido.`,
      "Usa uno de: 0, 5, 12, 14, 15, exento, no_objeto.",
      { iva: efectivo },
    );
  }

  return {
    codigoPrincipal,
    descripcion,
    cantidad: item.cantidad,
    precioUnitario,
    descuento: item.descuento ?? "0.00",
    codigoImpuesto: "2",
    codigoTarifa,
  };
}

// ── Story 976: editar y eliminar borradores ─────────────────────────────────

export const editarBorrador: ToolDef = {
  name: "editar_borrador",
  title: "Editar un borrador guardado / Edit a saved draft",
  description:
    "Edita un borrador existente (estado pendiente, NO emitido): reemplaza su contenido y recalcula totales. El borrador se reconstruye COMPLETO: envía cliente + items con el mismo shape de crear_factura (envía el contenido íntegro, no un delta). Solo sirve para borradores: un documento ya emitido o en el SRI devuelve 409 invalid_state. NO emite nada: tras editar, emite con emitir_borrador cuando el usuario lo confirme. " +
    "Edits a saved draft (pendiente, not issued) with the same payload shape as crear_factura; does not issue it — use emitir_borrador afterwards.",
  inputSchema: {
    id: z
      .string()
      .describe("Id del borrador (lo devuelve crear_factura con guardarBorrador, o lo encuentras con listar_recientes estado='borrador')."),
    cliente: ClienteSchema.optional().describe("Datos del cliente (mismo shape de crear_factura)."),
    items: z.array(ItemSchema).optional().describe("Ítems del borrador (mismo shape de crear_factura)."),
    formaPago: FormaPagoSchema.optional(),
    email: z.string().optional().describe("Si se envía, el RIDE se manda a este correo al autorizar la emisión."),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as {
      id: string;
      cliente?: ClienteArgs;
      items?: ItemArgs[];
      formaPago?: FormaPagoArgs;
      email?: string;
    };
    if (!body.cliente || !body.items || body.items.length === 0) {
      throw new BusinessError(
        "borrador_incompleto",
        "Para editar el borrador envía su contenido completo: `cliente` + `items` (mismo shape que crear_factura).",
        "Consulta el borrador con consultar_documento, arma el payload íntegro y reenvía la edición.",
        { id: body.id },
      );
    }

    const cliente = body.cliente.identificacion
      ? await resolveCliente(ctx.token, body.cliente.identificacion, client)
      : { tipoIdentificacion: body.cliente.tipoIdentificacion, identificacion: body.cliente.identificacion, razonSocial: body.cliente.razonSocial, direccion: body.cliente.direccion, email: body.cliente.email, telefono: body.cliente.telefono };
    const items = await Promise.all(body.items.map((item) => resolveItem(ctx.token, item, client)));
    const total = items.reduce((sum, item) => sum + numero(item.cantidad) * numero(item.precioUnitario), 0);
    const formasPago = body.formaPago
      ? [
          {
            codigo: body.formaPago.codigo,
            total: total.toFixed(2),
            plazo: body.formaPago.plazo,
            unidadTiempo: body.formaPago.unidadTiempo,
          },
        ]
      : undefined;

    const res = await client.updateDocument(ctx.token, body.id, {
      tipoDocumento: "01",
      cliente,
      items,
      ...(formasPago ? { formasPago } : {}),
      ...(body.email ? { email: body.email } : {}),
    });
    return {
      summary:
        "Borrador actualizado (pendiente; NO enviado al SRI). Emítelo con emitir_borrador cuando el usuario lo confirme.",
      data: { borrador: res.data ?? {} },
    };
  },
};

export const eliminarBorrador: ToolDef = {
  name: "eliminar_borrador",
  title: "Eliminar un borrador / Delete a draft",
  description:
    "Elimina un borrador (estado pendiente, NO emitido). Es un borrado lógico: el borrador deja de existir para el usuario y no puede recuperarse desde el asistente. Solo sirve para borradores: un documento ya emitido o en el SRI devuelve 409 invalid_state. Confirma SIEMPRE con el usuario antes de ejecutar. " +
    "Soft-deletes a pending draft (not issued); confirm with the user first.",
  inputSchema: {
    id: z
      .string()
      .describe("Id del borrador (lo devuelve crear_factura con guardarBorrador, o lo encuentras con listar_recientes estado='borrador')."),
  },
  annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as { id: string };
    const res = await client.deleteDocument(ctx.token, body.id);
    return {
      summary: "Borrador eliminado (borrado lógico); ya no aparecerá en listar_recientes.",
      data: { borrador: res.data ?? {} },
    };
  },
};

// ── Story 975: emitir un borrador guardado ──────────────────────────────────

export const emitirBorrador: ToolDef = {
  name: "emitir_borrador",
  title: "Emitir un borrador guardado / Issue a saved draft",
  description:
    "Encola hacia el SRI un comprobante guardado como borrador (estado pendiente): crea con crear_factura y guardarBorrador=true, o fue guardado desde la web. El borrador ya debe existir; esta tool NO lo edita. La emisión es real y fiscal (se envía al SRI): confirma SIEMPRE con el usuario antes de ejecutar. Devuelve estado en_procesamiento; verifica con consultar_documento. " +
    "Queues a saved draft (pendiente) for SRI processing; the draft must already exist; confirm with the user first.",
  inputSchema: {
    id: z
      .string()
      .describe("Id del borrador (lo devuelve crear_factura con guardarBorrador, o lo encuentras con listar_recientes estado='borrador')."),
    idempotencyKey: z.string().optional().describe("Evita re-encolar dos veces en reintentos (cache 24 h)."),
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true },
  requiredScopes: ["invoices:write"],
  async handler(args, ctx, client): Promise<ToolResult> {
    const body = args as { id: string; idempotencyKey?: string };
    const res = await client.retryDocument(ctx.token, body.id, body.idempotencyKey);
    return {
      summary: "Borrador encolado hacia el SRI (asíncrono); usa consultar_documento para verificar la autorización.",
      data: { emision: res.data ?? {} },
    };
  },
};
