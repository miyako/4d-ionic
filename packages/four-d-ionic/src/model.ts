/** Smallest observable value that every framework can bind to. */
export abstract class Model<S extends object> {
  private listeners = new Set<() => void>();
  protected constructor(private current: S) {}

  get state(): Readonly<S> { return this.current; }
  /** For `useSyncExternalStore`, a Vue `shallowRef` or an Angular signal. */
  readonly getSnapshot = (): Readonly<S> => this.current;
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  protected update(patch: Partial<S>): void {
    this.current = { ...this.current, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
  dispose(): void { this.listeners.clear(); }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
