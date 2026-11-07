/** Verifica que el JWKS del Authorization Server es accesible (readiness). */
export async function fetchJwksOk(jwksUrl, timeoutMs = 5000) {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch(jwksUrl, {
            signal: controller.signal,
            headers: { Accept: "application/json" },
        });
        clearTimeout(timer);
        if (!res.ok)
            return false;
        const body = (await res.json());
        return Array.isArray(body.keys) && body.keys.length > 0;
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=health.js.map