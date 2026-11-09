/** Verifica que el JWKS del Authorization Server es accesible (readiness). */
export async function fetchJwksOk(jwksUrl: string, timeoutMs = 5000): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(jwksUrl, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    clearTimeout(timer);
    if (!res.ok) return false;
    const body = (await res.json()) as { keys?: Array<unknown> };
    return Array.isArray(body.keys) && body.keys.length > 0;
  } catch {
    return false;
  }
}
