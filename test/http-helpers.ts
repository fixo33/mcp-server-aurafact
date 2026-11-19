import { createServer, type Server } from "node:http";

/** Servidor HTTP efímero (127.0.0.1, puerto aleatorio) para tests. */
export interface HttpHarness {
  baseUrl: string;
  close(): Promise<void>;
}

/** Sirve un documento JWKS estático en cualquier ruta (tests e2e con JWKS local). */
export async function startJwksServer(jwks: unknown): Promise<HttpHarness> {
  return startServer(
    createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(jwks));
    }),
  );
}

function startServer(server: Server): Promise<HttpHarness> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

/**
 * Extrae los payloads `data:` de una respuesta SSE del transporte Streamable
 * HTTP (o un único cuerpo JSON cuando el server responde con error plano).
 */
export function parseSsePayloads(text: string): unknown[] {
  const dataLines = text.split(/\r?\n/).filter((line) => line.startsWith("data:"));
  if (dataLines.length > 0) {
    return dataLines.map((line) => JSON.parse(line.slice(5).trim()));
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return [JSON.parse(trimmed)];
  return [];
}
