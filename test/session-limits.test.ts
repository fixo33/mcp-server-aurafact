import { describe, expect, it, vi } from "vitest";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SessionStore, type SessionEntry } from "../src/server.js";

/**
 * Límites de sesión (Story 972): TTL de sesión inactiva (30 min) y
 * máx. 5 sesiones concurrentes por usuario, con sweep al registrar.
 */
describe("SessionStore (límites de sesión, Story 972)", () => {
  function fakeEntry(sessionId: string, userId: string): SessionEntry {
    return {
      transport: { sessionId, close: vi.fn(async () => {}) } as unknown as StreamableHTTPServerTransport,
      server: {} as unknown as McpServer,
      userId,
      lastSeen: Date.now(),
    };
  }

  it("registra sesiones con el id del transport y cuenta por usuario", () => {
    const store = new SessionStore(30 * 60 * 1000, 5);
    const id1 = store.set(fakeEntry("s1", "u1"));
    store.set(fakeEntry("s2", "u1"));
    store.set(fakeEntry("s3", "u2"));

    expect(id1).toBe("s1");
    expect(store.countForUser("u1")).toBe(2);
    expect(store.countForUser("u2")).toBe(1);
    expect(store.size).toBe(3);
  });

  it("rechaza la sesión que excede el máximo por usuario (error MCP -32002)", () => {
    const store = new SessionStore(30 * 60 * 1000, 2);
    store.set(fakeEntry("s1", "u1"));
    store.set(fakeEntry("s2", "u1"));

    expect(() => store.set(fakeEntry("s3", "u1"))).toThrow(McpError);
    try {
      store.set(fakeEntry("s3", "u1"));
    } catch (err) {
      expect((err as McpError).code).toBe(-32002);
      expect((err as McpError).message).toContain("sesiones");
    }
    expect(store.size).toBe(2);
    expect(store.countForUser("u2")).toBe(0);
  });

  it("usuarios distintos no comparten el límite", () => {
    const store = new SessionStore(30 * 60 * 1000, 1);
    store.set(fakeEntry("s1", "u1"));
    expect(() => store.set(fakeEntry("s2", "u2"))).not.toThrow();
  });

  it("isExpired respeta el TTL y touch reinicia el reloj", () => {
    const store = new SessionStore(50, 5);
    store.set(fakeEntry("s1", "u1"));
    expect(store.isExpired("s1")).toBe(false);

    store.get("s1")!.lastSeen = Date.now() - 100;
    expect(store.isExpired("s1")).toBe(true);

    store.touch("s1");
    expect(store.isExpired("s1")).toBe(false);
  });

  it("sweep elimina sesiones vencidas y cierra sus transports", () => {
    const store = new SessionStore(50, 5);
    const entry = fakeEntry("s1", "u1");
    store.set(entry);

    store.get("s1")!.lastSeen = Date.now() - 100;
    store.sweep();

    expect(store.get("s1")).toBeUndefined();
    expect(store.size).toBe(0);
    expect((entry.transport as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
  });

  it("sweep conserva las sesiones activas", () => {
    const store = new SessionStore(30 * 60 * 1000, 5);
    const entry = fakeEntry("s1", "u1");
    store.set(entry);
    store.sweep();

    expect(store.get("s1")).toBeDefined();
    expect((entry.transport as unknown as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
  });
});
