import { z } from "zod";
import type { AurafactClient } from "../api/aurafact-client.js";
import type { ToolDef, ToolResult } from "./types.js";
import { BusinessError, CODIGO_TARIFA_A_IVA, IVA_A_CODIGO_TARIFA, WRITE_ANNOTATIONS } from "./types.js";

/**
 * `crear_factura` — scope `invoices:write`. Pipeline de Story 973:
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
    identificacion: z.string().optional().describe("Identificador fiscal ecuatoriano: RUC (13 dígitos) o cédula nacional (10 dígitos), si el cliente ya existe en el catálogo."),
    tipoIdentificacion: z.string().length(2).optional(),
    razonSocial: z.string().optional(),
    direccion: z.string().optional(),
    email: z.string().email().optional(),
    telefono: z.string().optional(),
  })
  .describe("Datos fiscales mínimos del cliente para el comprobante SRI. Usa el RUC/cédula ecuatorianos para localizar clientes existentes; para un cliente nuevo, incluye la identificación que corresponda al tipo de documento SRI (por ejemplo, pasaporte cuando aplique). No solicites identificadores para otros fines.");
type ClienteArgs = z.infer<typeof ClienteSchema>;

export const crearFactura: ToolDef = {
  name: "crear_factura",
  title: "Emitir factura electrónica / Issue an electronic invoice",
  description:
    "Emite una factura electrónica ante el SRI de Ecuador. La identificación del cliente, si se requiere, es la identificación fiscal que corresponda al tipo de documento SRI (por ejemplo, RUC o cédula ecuatorianos); se usa solo para la factura y no para verificar identidad fuera de ese fin. La emisión es asíncrona: devuelve `claveAcceso` y `estado`; usa consultar_documento para verificar la autorización. Resuelve cliente por datos fiscales e ítems por `codigo` de catálogo; no infieras identificadores ni precios. Con `guardarBorrador: true` NO se envía al SRI: guarda un borrador que se emite luego con emitir_borrador. Confirma la emisión con el usuario antes de enviarla. " +
    "Issues an Ecuador SRI invoice. Customer identifiers are collected only as required for the selected SRI document type and used for that invoice. Never invent fiscal data; confirm before submission. guardarBorrador=true saves without sending to the SRI.",
  inputSchema: {
    cliente: ClienteSchema,
    items: z.array(ItemSchema).min(1).max(50),
    formaPago: FormaPagoSchema.optional(),
    email: z.string().optional().describe("Si se envía, el RIDE se manda a este correo tras autorizar."),
    guardarBorrador: z
      .boolean()
      .optional()
      .default(false)
      .describe("true = guarda como borrador (pendiente, NO se envía al SRI); emítelo luego con `emitir_borrador`. Default false = emite directo; pide confirmación explícita antes de ejecutar."),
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
    "Reemplaza el contenido COMPLETO de un borrador pendiente (NO emitido) y recalcula totales; no es una edición incremental y puede sobrescribir datos anteriores. Pide confirmación explícita al usuario antes de ejecutar. Usa identificadores solo como datos fiscales del cliente requeridos por el tipo de comprobante SRI. Un documento emitido no se puede editar. Esta acción no emite el borrador; después, usa emitir_borrador solo con confirmación expresa. " +
    "Replaces all content in a pending, unissued draft and may overwrite prior data. Obtain explicit confirmation before calling. Customer identifiers are Ecuadorian tax IDs for SRI invoices, not SSNs or driver's licenses. This tool does not issue the draft.",
  inputSchema: {
    id: z
      .string()
      .describe("Id del borrador (lo devuelve crear_factura con guardarBorrador, o lo encuentras con listar_recientes estado='borrador')."),
    cliente: ClienteSchema.optional().describe("Datos del cliente (mismo shape de crear_factura)."),
    items: z.array(ItemSchema).optional().describe("Ítems del borrador (mismo shape de crear_factura)."),
    formaPago: FormaPagoSchema.optional(),
    email: z.string().optional().describe("Si se envía, el RIDE se manda a este correo al autorizar la emisión."),
  },
  annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, idempotentHint: true },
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
