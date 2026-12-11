/**
 * Identifier helpers for the Standard-workout outbox. PURE apart from newSessionUuid(), which reads the browser's
 * cryptographic random source. Unlike Beta record ids, a Standard session id must be a real UUID: the database
 * column is `uuid`, and (user_id, client_session_id) is the idempotency key for retries.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

/** A random (version 4) UUID. Never falls back to a non-UUID or to Math.random: it throws instead. */
export function newSessionUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c && typeof c.randomUUID === "function") {
    try {
      const id = c.randomUUID();
      if (isUuid(id)) return id;
    } catch {
      // randomUUID needs a secure context: fall through to getRandomValues
    }
  }
  if (c && typeof c.getRandomValues === "function") {
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  throw new Error("No secure random source is available to create a workout id.");
}
