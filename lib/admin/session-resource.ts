/** One complete result per signed-in session. Never cache partial pages or errors. */
export class SessionResource<T> {
  private session?: object;
  private pending?: Promise<T>;
  private updated = 0;
  private value?: T;

  private readonly freshMs: number;
  private readonly retainMs: number;

  constructor(freshMs: number, retainMs = 120_000) {
    this.freshMs = freshMs;
    this.retainMs = retainMs;
  }

  clear() {
    this.session = undefined;
    this.pending = undefined;
    this.value = undefined;
    this.updated = 0;
  }

  peek(session: object | null, maxAge = this.retainMs) {
    return session && session === this.session && Date.now() - this.updated < maxAge ? this.value : undefined;
  }

  read(session: object | null, fetcher: () => Promise<T>, force = false): Promise<T> {
    if (!session) return fetcher();
    if (session !== this.session || force) this.clear();
    this.session = session;
    if (this.pending) return this.pending;
    const cached = this.peek(session, this.freshMs);
    if (cached !== undefined) return Promise.resolve(cached);
    const task = fetcher().then(value => {
      if (this.pending === task) {
        this.value = value;
        this.updated = Date.now();
      }
      return value;
    }).finally(() => { if (this.pending === task) this.pending = undefined; });
    this.pending = task;
    return task;
  }
}
