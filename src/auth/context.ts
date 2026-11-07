export class MissingContextError extends Error {
    constructor() {
        super("Contexto de autenticación no disponible");
        this.name = "MissingContextError";
    }
}
//# sourceMappingURL=context.js.map