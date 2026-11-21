/**
 * Cliente fetch tipado hacia la API pública de Aurafact (`api-client-invoice`,
 * rutas `/v1`). Es un wrapper delgado: cero lógica de negocio en Node.
 *
 * Convenciones (Story 972/973):
 * - Propaga el **mismo JWT del usuario** (no hay key de servicio).
 * - Timeout de 25 s por llamada; reintentos solo en GET (1 reintento).
 * - Errores del REST → `AurafactApiError` con `code`, `message` y `remediation`.
 * - El envelope REST es `{ status, data, pagination }` (`PublicApiResponse`).
 */

export type FetchImpl = typeof fetch;

export interface ApiEnvelope<T> {
  status: string;
  data: T;
  pagination?: PublicPagination;
}

/** Paginación estándar del REST público (`PublicPagination` del backend). */
export interface PublicPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/** Payload de error normalizado (coincide con el manejador de app/server). */
export interface ApiErrorPayload {
  code: string;
  message: string;
  remediation?: string;
  status?: number;
}

/** Error del REST de Aurafact. `apiError` lo consume `server.ts`. */
export class AurafactApiError extends Error {
  readonly apiError: ApiErrorPayload;

  constructor(payload: ApiErrorPayload) {
    super(payload.message);
    this.name = "AurafactApiError";
    this.apiError = payload;
  }
}

/** Timeout y reenvío: 25 s (Story 972: "Timeout 25 s; reintentos solo en GET"). */
const REQUEST_TIMEOUT_MS = 25_000;
const GET_RETRIES = 1;

/** Catálogo de remediation por estado HTTP del REST. */
const REMEDIATIONS: Record<number, string> = {
  400: "Revisa los parámetros enviados a la API.",
  401: "El token venció o no es válido; vuelve a autorizar (OAuth).",
  403: "El token no tiene el scope necesario para esta operación.",
  404: "Recurso no encontrado; verifica el identificador o usa la tool de búsqueda.",
  409: "Conflicto con el estado actual del documento.",
  422: "Datos de entrada inválidos; corrige y reintenta.",
  429: "Límite alcanzado en el backend; reintenta en unos segundos.",
  503: "Servicio no disponible temporalmente.",
};

export function emptyPagination(): PublicPagination {
  return { page: 1, limit: 0, total: 0, totalPages: 0 };
}

export class AurafactClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: FetchImpl = fetch,
  ) {}

  private url(path: string, params?: Record<string, string | number | undefined>): URL {
    const url = new URL(path, this.baseUrl);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  /**
   * Llamada GET con reintentos; POST/DELETE sin reintentos (idempotencia con
   * `X-Idempotency-Key` cuando aplica).
   */
  private async request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    token: string,
    options: {
      params?: Record<string, string | number | undefined>;
      body?: unknown;
      idempotencyKey?: string;
    } = {},
  ): Promise<ApiEnvelope<T>> {
    const attempts = method === "GET" ? GET_RETRIES + 1 : 1;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const headers: Record<string, string> = {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        };
        if (options.body !== undefined) headers["Content-Type"] = "application/json";
        if (options.idempotencyKey) headers["X-Idempotency-Key"] = options.idempotencyKey;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let res: Response;
        try {
          res = await this.fetchImpl(this.url(path, options.params), {
            method,
            headers,
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }

        // reintentos solo en GET (Story 972): reintentar si aún quedan intentos
        if (!res.ok && method === "GET" && attempt < attempts - 1) {
          continue;
        }

        const payload = (await res.json().catch(() => ({}))) as {
          status?: string;
          data?: T;
          pagination?: PublicPagination;
          message?: string;
          code?: string;
        };

        if (!res.ok) {
          throw new AurafactApiError({
            code: payload.code ?? `HTTP_${res.status}`,
            message: payload.message ?? `El REST de Aurafact respondió ${res.status} en ${path}`,
            remediation: REMEDIATIONS[res.status] ?? "Revisa los parámetros o reintenta más tarde.",
            status: res.status,
          });
        }

        if (payload.status && payload.status !== "success") {
          throw new AurafactApiError({
            code: payload.status.toUpperCase(),
            message: payload.message ?? "El REST de Aurafact respondió con error.",
            status: res.status,
          });
        }

        return {
          status: payload.status ?? "success",
          data: payload.data as T,
          pagination: payload.pagination,
        };
      } catch (err) {
        // los errores del REST no se reintentan
        if (err instanceof AurafactApiError) throw err;
        if (attempt === attempts - 1) {
          throw new AurafactApiError({
            code: "UPSTREAM_UNAVAILABLE",
            message: `No se pudo conectar con el REST de Aurafact (${path}).`,
            remediation: "Verifica que `api-client-invoice` esté corriendo y que AURAFACT_API_URL apunte a él.",
            status: 502,
          });
        }
      }
    }

    throw new AurafactApiError({
      code: "UPSTREAM_UNAVAILABLE",
      message: `No se pudo completar la llamada al REST de Aurafact (${path}).`,
      remediation: "Verifica que `api-client-invoice` esté corriendo y que AURAFACT_API_URL apunte a él.",
      status: 502,
    });
  }

  /** Descarga binaria (RIDE PDF). Devuelve base64 con límite defensivo. */
  private async requestBinary(
    path: string,
    token: string,
    format: string,
  ): Promise<{ base64: string; bytes: number }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path, formatoParams(format)), {
        method: "GET",
        headers: { Accept: "application/pdf", Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let message = `El REST de Aurafact respondió ${res.status} en ${path}`;
      try {
        const body = (await res.json()) as {"message"?: string};
        if (body && typeof body.message === "string") message = body.message;
      } catch {
        // sin cuerpo JSON: se usa el mensaje HTTP
      }
      throw new AurafactApiError({
        code: `HTTP_${res.status}`,
        message,
        remediation: REMEDIATIONS[res.status] ?? "Reintenta más tarde.",
        status: res.status,
      });
    }
    const bytes = res.body ? await res.arrayBuffer() : new ArrayBuffer(0);
    return { base64: Buffer.from(bytes).toString("base64"), bytes: bytes.byteLength };
  }

  // ── Perfil (profile:read) ────────────────────────────────────────────────
  /** GET /v1/me */
  me(token: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", "/v1/me", token);
  }
  establishments(token: string): Promise<ApiEnvelope<Record<string, unknown> | Record<string, unknown>[]>> {
    return this.request("GET", "/v1/establishments", token);
  }
  pointsOfEmission(
    token: string,
    establecimientoId?: string,
  ): Promise<ApiEnvelope<Record<string, unknown> | Record<string, unknown>[]>> {
    return this.request("GET", "/v1/points-of-emission", token, {
      params: { establecimientoId },
    });
  }

  // ── Clientes (clients:read/write) ───────────────────────────────────────
  listClients(
    token: string,
    q: { search?: string; identificacion?: string; page?: number; limit?: number } = {},
  ): Promise<ApiEnvelope<Record<string, unknown>[]>> {
    return this.request("GET", "/v1/clients", token, { params: q as Record<string, string | number | undefined> });
  }
  getClient(token: string, identificacion: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", `/v1/clients/${encodeURIComponent(identificacion)}`, token);
  }
  createClient(token: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/clients", token, { body });
  }

  // ── Productos (products:read/write) ────────────────────────────────────
  listProducts(
    token: string,
    q: { search?: string; codigo?: string; page?: number; limit?: number } = {},
  ): Promise<ApiEnvelope<Record<string, unknown>[]>> {
    return this.request("GET", "/v1/products", token, { params: q as Record<string, string | number | undefined> });
  }
  getProduct(token: string, codigo: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", `/v1/products/${encodeURIComponent(codigo)}`, token);
  }
  createProduct(token: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/products", token, { body });
  }

  // ── SRI (sri:lookup) ──────────────────────────────────────────────────
  sriLookup(token: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/sri/lookup", token, { body });
  }

  // ── Documentos (invoices:read) ────────────────────────────────────────
  listDocuments(
    token: string,
    q: {
      estado?: string;
      identificacion?: string;
      fechaDesde?: string;
      fechaHasta?: string;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<ApiEnvelope<Record<string, unknown>[]>> {
    return this.request("GET", "/v1/documents", token, { params: q as Record<string, string | number | undefined> });
  }
  getDocument(token: string, id: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", `/v1/documents/${encodeURIComponent(id)}`, token);
  }
  downloadRide(token: string, id: string, format: string): Promise<{ base64: string; bytes: number }> {
    return this.requestBinary(`/v1/documents/${encodeURIComponent(id)}/ride`, token, format);
  }
  cancelDocument(token: string, id: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", `/v1/documents/${encodeURIComponent(id)}/cancel`, token, { body });
  }

  // ── Emisión (invoices:write) ──────────────────────────────────────────
  emitInvoice(
    token: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/invoices", token, { body, idempotencyKey });
  }

  /**
   * `POST /v1/documents/{id}/retry` — Story 975: emite un borrador guardado
   * (pendiente) o reintenta un documento en error / en procesamiento.
   */
  retryDocument(
    token: string,
    id: string,
    idempotencyKey?: string,
  ): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", `/v1/documents/${encodeURIComponent(id)}/retry`, token, {
      body: {},
      idempotencyKey,
    });
  }

  /**
   * `PUT /v1/documents/{id}/update` — Story 976: edita un borrador (pendiente,
   * no emitido). El payload es el mismo DTO de emisión (cliente + items); el
   * backend reconstruye y recalcula el documento completo.
   */
  updateDocument(
    token: string,
    id: string,
    body: Record<string, unknown>,
  ): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("PUT", `/v1/documents/${encodeURIComponent(id)}/update`, token, { body });
  }

  /**
   * `DELETE /v1/documents/{id}` — Story 976: elimina un borrador (soft-delete;
   * solo pendiente, no emitido).
   */
  deleteDocument(token: string, id: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("DELETE", `/v1/documents/${encodeURIComponent(id)}`, token, { body: {} });
  }

  // ── Proformas (proformas:read/write [+ invoices:write al convertir]) ──
  listProformas(
    token: string,
    q: { estado?: string; desde?: string; hasta?: string; page?: number; limit?: number } = {},
  ): Promise<ApiEnvelope<Record<string, unknown>[]>> {
    return this.request("GET", "/v1/proformas", token, { params: q as Record<string, string | number | undefined> });
  }
  getProforma(token: string, id: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", `/v1/proformas/${encodeURIComponent(id)}`, token);
  }
  createProforma(token: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/proformas", token, { body });
  }
  /**
   * `X-Idempotency-Key` via cabecera (coordinado con story 962/973: el backend
   * la lee con `@RequestHeader`); el cuerpo se envía vacío.
   */
  convertProforma(token: string, id: string, idempotencyKey?: string): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", `/v1/proformas/${encodeURIComponent(id)}/convert-to-invoice`, token, {
      body: {},
      idempotencyKey,
    });
  }

  // ── Recurrentes (recurring:write) ─────────────────────────────────────
  createRecurring(token: string, body: Record<string, unknown>): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("POST", "/v1/recurring-invoices", token, { body });
  }

  // ── Estadísticas (stats:read) ─────────────────────────────────────────
  statisticsSummary(
    token: string,
    q: { desde?: string; hasta?: string } = {},
  ): Promise<ApiEnvelope<Record<string, unknown>>> {
    return this.request("GET", "/v1/statistics/summary", token, {
      params: q as Record<string, string | number | undefined>,
    });
  }
}

function formatoParams(format: string): Record<string, string | undefined> {
  if (format && format !== "a4") return { formato: format };
  return {};
}
