import { FourDCancelledError } from '../errors';

export interface SyncProgress { phase: 'push' | 'pull'; dataClass?: string; done: number; total?: number }

export type ClientState =
  | { status: 'unconfigured' }
  | { status: 'probing' }
  | { status: 'guest'; userInfo?: Record<string, unknown> }
  | { status: 'authenticating' }
  | { status: 'pendingVerify'; statusText?: string }
  | { status: 'ready'; userInfo?: Record<string, unknown>; privileges?: unknown }
  | { status: 'offlineReady'; userInfo?: Record<string, unknown> }
  | { status: 'syncing'; progress?: SyncProgress }
  | { status: 'expired' }
  | { status: 'denied'; statusText?: string }
  | { status: 'disposed' };

export type ClientStatus = ClientState['status'];

const NEXT: Record<ClientStatus, readonly ClientStatus[]> = {
  unconfigured: ['probing', 'authenticating', 'guest'],
  probing: ['guest', 'authenticating', 'ready', 'offlineReady', 'denied', 'unconfigured'],
  guest: ['probing', 'authenticating', 'ready', 'offlineReady', 'unconfigured', 'guest'],
  authenticating: ['ready', 'pendingVerify', 'denied', 'guest', 'expired', 'offlineReady', 'unconfigured'],
  pendingVerify: ['authenticating', 'guest', 'unconfigured'],
  ready: ['ready', 'expired', 'offlineReady', 'syncing', 'authenticating', 'probing', 'guest', 'unconfigured'],
  offlineReady: ['offlineReady', 'syncing', 'ready', 'probing', 'authenticating', 'expired', 'guest', 'unconfigured'],
  syncing: ['syncing', 'ready', 'offlineReady', 'expired', 'authenticating', 'guest', 'unconfigured'],
  expired: ['authenticating', 'offlineReady', 'probing', 'guest', 'unconfigured', 'expired'],
  denied: ['authenticating', 'probing', 'guest', 'offlineReady', 'unconfigured', 'expired'],
  disposed: [],
};

export const canTransition = (from: ClientStatus, to: ClientStatus): boolean =>
  from !== 'disposed' && (to === 'disposed' || NEXT[from].includes(to));

export class StateMachine {
  private state: ClientState = { status: 'unconfigured' };
  constructor(private readonly onChange: (state: ClientState, previous: ClientState) => void) {}

  get current(): ClientState { return this.state; }

  set(next: ClientState): void {
    const previous = this.state;
    if (previous.status === 'disposed') {
      if (next.status === 'disposed') return;
      throw new FourDCancelledError('The client is disposed', { reason: 'disposed' });
    }
    if (!canTransition(previous.status, next.status)) throw new Error(`Invalid state transition ${previous.status} -> ${next.status}`);
    this.state = next;
    this.onChange(next, previous);
  }
}
