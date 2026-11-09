/** Ámbito de autenticación por request (AsyncLocalStorage en app.ts). */
export interface AuthContext {
  userId: string;
  emisorId: string | undefined;
  scopes: string[];
  requestId: string;
  /** JWT del usuario; se propaga al REST (no hay key de servicio). */
  token: string;
  sessionId: string | undefined;
}

export class MissingContextError extends Error {
  constructor() {
    super("Contexto de autenticación no disponible");
    this.name = "MissingContextError";
  }
}
