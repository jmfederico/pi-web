/** Tracks idle time for a concrete runtime, independently of any action taken on it. */
export class SessionIdleTracker<T extends object> {
  private readonly idle = new WeakMap<T, { readonly since: number }>();

  constructor(private readonly now: () => number) {}

  observe(runtime: T, isIdle: boolean): { readonly since: number } | undefined {
    if (!isIdle) {
      this.idle.delete(runtime);
      return undefined;
    }
    const current = this.idle.get(runtime);
    if (current !== undefined) return current;
    const period = { since: this.now() };
    this.idle.set(runtime, period);
    return period;
  }
}
