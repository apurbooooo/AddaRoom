import { IRoomStore, MemoryRoomStore } from "./room-store";
import { PostgresRoomStore } from "./postgres-store";
import { withDatabaseDeadline } from "./postgres-options";

// Global singleton pattern to survive Next.js fast-refresh during dev
declare global {
  // eslint-disable-next-line no-var
  var __adda_room_store: IRoomStore | undefined;
}

function initRoomStore(): IRoomStore {
  const dbUrl = process.env.DATABASE_URL;

  if (dbUrl && dbUrl.startsWith("postgres")) {
    return new PostgresRoomStore(dbUrl);
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL must point to PostgreSQL in production; in-memory storage is development/test only");
  }
  return new MemoryRoomStore();
}

function getRoomStore(): IRoomStore {
  if (globalThis.__adda_room_store) return globalThis.__adda_room_store;
  const store = initRoomStore();
  // Reuse the connection pool/store in all server runtimes, including Next.js
  // production workers. Module-level construction stays lazy for build-time imports.
  globalThis.__adda_room_store = store;
  return store;
}

// Every async Postgres operation is deadline-bounded; on timeout the
// store/pool is recycled so a wedged max:1 connection cannot poison this
// instance for later requests (2026-12-27 stall: 300s platform timeouts).
export const roomStore: IRoomStore = new Proxy({} as IRoomStore, {
  get(_target, property) {
    const store = getRoomStore();
    const value = Reflect.get(store, property, store) as unknown;
    if (typeof value !== "function") return value;
    const method = value.bind(store) as (...args: unknown[]) => unknown;
    if (!(store instanceof PostgresRoomStore)) return method;
    return (...args: unknown[]) =>
      withDatabaseDeadline(
        async () => method(...args),
        undefined,
        () => {
          if (globalThis.__adda_room_store === store) {
            globalThis.__adda_room_store = undefined;
          }
          store.dispose();
        },
      );
  },
});

export * from "./room-store";

