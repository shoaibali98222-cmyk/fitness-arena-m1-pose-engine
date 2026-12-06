/**
 * Reference-counted, shared acquisition of ONE resource (camera stream, pose model).
 *
 * Overlapping acquires share ONE underlying request, so React StrictMode's development
 * mount -> unmount -> mount cycle cannot start a second getUserMedia while the first is still pending.
 * The resource is released only when no lease is still held. A stale owner releasing its lease
 * therefore cannot stop a resource that a newer owner still holds.
 *
 * Pure: no React, no DOM. The camera and model are supplied as functions, so tests use fakes.
 */
export interface Lease<T> {
  readonly value: T;
  /** Idempotent: releasing the same lease twice counts once. */
  release(): void;
}

export interface SharedResource<T> {
  acquire(): Promise<Lease<T>>;
  /** Live leases plus acquires still waiting. */
  readonly holders: number;
  /** How many underlying requests were actually made. */
  readonly requests: number;
}

export function createSharedResource<T>(request: () => Promise<T>, dispose: (value: T) => void): SharedResource<T> {
  let holders = 0;
  let requests = 0;
  let held: { value: T } | null = null;
  let inflight: Promise<T> | null = null;

  const safeDispose = (value: T) => {
    try {
      dispose(value);
    } catch {
      // Disposal is best-effort: a resource that is already closed must not break cleanup.
    }
  };

  const dropHeld = () => {
    if (!held) return;
    const { value } = held;
    held = null;
    safeDispose(value);
  };

  const obtain = (): Promise<T> => {
    if (held) return Promise.resolve(held.value);
    if (!inflight) {
      requests++;
      // Wrapping in a Promise turns a synchronous throw from `request` into a rejection.
      inflight = new Promise<T>((resolve) => resolve(request())).then(
        (value) => {
          inflight = null;
          if (holders === 0) {
            // Every holder left while the request was pending: nobody can use it, so release it now.
            safeDispose(value);
          } else {
            held = { value };
          }
          return value;
        },
        (err: unknown) => {
          inflight = null;
          throw err;
        },
      );
    }
    return inflight;
  };

  return {
    acquire(): Promise<Lease<T>> {
      holders++;
      return obtain().then(
        (value) => {
          let done = false;
          const lease: Lease<T> = {
            value,
            release() {
              if (done) return;
              done = true;
              holders--;
              if (holders === 0) dropHeld();
            },
          };
          return lease;
        },
        (err: unknown) => {
          // A failed acquire holds nothing, so it must not keep the resource alive.
          holders--;
          throw err;
        },
      );
    },
    get holders() {
      return holders;
    },
    get requests() {
      return requests;
    },
  };
}
