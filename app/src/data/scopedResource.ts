/**
 * One piece of asynchronously loaded data that belongs to exactly ONE scope (for example "u:<user id>").
 *
 *  - Reading with a different scope than the loaded one returns "loading", never the other scope's data. Combined
 *    with useSyncExternalStore this means the render in which the account changes already shows nothing of the old one.
 *  - Starting a load for a new scope drops the old data at once and invalidates every request still in flight, so a
 *    slow response for account A that arrives after B signed in is ignored.
 *  - clear() (sign-out) drops the data and invalidates everything in flight.
 * Framework-free, so the ordering rules are unit-tested in Node.
 */
export type ResourceState<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

const LOADING: ResourceState<never> = { status: "loading" };

export class ScopedResource<T> {
  private scope: string | null = null;
  private state: ResourceState<T> = LOADING;
  private token = 0;
  private readonly listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  /** What a reader for `scope` may see. A different scope always reads as loading. */
  read(scope: string | null): ResourceState<T> {
    return scope !== null && scope === this.scope ? this.state : LOADING;
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  /**
   * Loads data for `scope`. The same scope keeps its current data while it reloads (`quiet`) or shows loading
   * (a deliberate retry). A different scope always starts from loading.
   */
  load(scope: string, fetcher: () => Promise<T>, opts: { quiet?: boolean } = {}): Promise<void> {
    const mine = ++this.token;
    if (this.scope !== scope) {
      this.scope = scope;
      this.state = LOADING;
      this.emit();
    } else if (!opts.quiet && this.state.status !== "loading") {
      this.state = LOADING;
      this.emit();
    }
    return fetcher().then(
      (data) => { if (mine === this.token) { this.state = { status: "ready", data }; this.emit(); } },
      (err: unknown) => {
        if (mine !== this.token) return;
        this.state = { status: "error", message: err instanceof Error ? err.message : "Could not load your data." };
        this.emit();
      },
    );
  }

  /** Ignore everything still in flight (the owner of the data left the screen). Keeps the loaded data. */
  cancel(): void {
    this.token++;
  }

  /** Sign-out or account change with nothing to load: forget everything. */
  clear(): void {
    this.token++;
    if (this.scope !== null || this.state.status !== "loading") {
      this.scope = null;
      this.state = LOADING;
      this.emit();
    }
  }
}
