import type { Unsubscribe } from '../ports';

/** Small typed event hub, so the core needs no reactive library. */
export class Emitter<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<(payload: never) => void>>();

  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): Unsubscribe {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set);
    set.add(listener as (payload: never) => void);
    return () => { set.delete(listener as (payload: never) => void); };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      // A faulty listener must not break protocol handling or the other listeners.
      try { (listener as (p: Events[K]) => void)(payload); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }

  clear(): void { this.listeners.clear(); }
}
