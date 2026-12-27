import type { Connectivity, Unsubscribe } from '@miyako/four-d';

/** Connectivity that the application or a test switches by hand. */
export class ManualConnectivity implements Connectivity {
  private readonly listeners = new Set<(online: boolean) => void>();
  constructor(private value = true) {}
  async online(): Promise<boolean> { return this.value; }
  onChange(listener: (online: boolean) => void): Unsubscribe { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  set(online: boolean): void {
    if (online === this.value) return;
    this.value = online;
    for (const listener of [...this.listeners]) listener(online);
  }
}

/** `navigator.onLine` for browsers and PWAs. It only knows about the network, not about the server. */
export function browserConnectivity(): Connectivity {
  return {
    online: async () => navigator.onLine,
    onChange(listener) {
      const on = () => { listener(true); };
      const off = () => { listener(false); };
      window.addEventListener('online', on);
      window.addEventListener('offline', off);
      return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
    },
  };
}
