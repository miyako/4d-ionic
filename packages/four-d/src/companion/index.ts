import type { FourDClient } from '../client';
import { FourDProtocolError } from '../errors';
import { isObject } from '../protocol';

export interface CompanionInfo { version: number; epoch: string; cursor: number; config?: Record<string, unknown> }
export interface CompanionChange { dataClass: string; key: string; operation: 'create' | 'update' | 'delete'; stamp: number }
export interface CompanionChanges {
  version: number;
  epoch: string;
  cursor: number;
  changes: CompanionChange[];
  hasMore: boolean;
  /** The cursor is too old or belongs to another data file: load everything again. */
  reset: boolean;
  /** Requested classes that the change log tracks for this user. */
  covered: string[];
}
export interface CompanionStatus { success: boolean; statusText: string }
export interface ActionOutcome extends CompanionStatus { result?: unknown; replayed: boolean }
export interface DeviceRegistration { deviceId: string; pushToken: string; platform: string; appId?: string }

export const COMPANION_VERSION = 1;

/** Typed access to the optional 4D companion (docs/protocol/companion-contract.md). */
export class CompanionClient {
  constructor(private readonly client: FourDClient, private readonly singleton = 'MobileCompanion') {}

  /** True when the server exposes the companion. Uses the cached catalog. */
  async isAvailable(): Promise<boolean> { return (await this.client.catalog()).singletons.has(this.singleton); }

  async info(): Promise<CompanionInfo> { return this.checked(await this.call('info')) as unknown as CompanionInfo; }

  /** Pass null to obtain a baseline cursor before a snapshot. */
  async changes(since: number | null, options: { limit?: number; epoch?: string; dataClasses?: string[] } = {}): Promise<CompanionChanges> {
    return this.checked(await this.call('changes', [since, options])) as unknown as CompanionChanges;
  }
  registerDevice(device: DeviceRegistration): Promise<CompanionStatus> { return this.call('registerDevice', [device]); }
  unregisterDevice(deviceId: string): Promise<CompanionStatus> { return this.call('unregisterDevice', [deviceId]); }
  actions(): Promise<Record<string, unknown>[]> { return this.call('actions'); }

  /** Idempotent: repeating an `actionId` returns the recorded outcome instead of running it again. */
  runAction(actionId: string, name: string, params: Record<string, unknown> = {}): Promise<ActionOutcome> {
    return this.call('runAction', [actionId, name, params]);
  }

  private call<R>(fn: string, args: unknown[] = []): Promise<R> { return this.client.singleton(this.singleton).call<R>(fn, args); }

  private checked(answer: unknown): Record<string, unknown> {
    if (!isObject(answer) || typeof answer['version'] !== 'number') throw new FourDProtocolError('Unexpected companion response', { response: answer });
    if (answer['version'] !== COMPANION_VERSION) {
      throw new FourDProtocolError(`Unsupported companion version ${answer['version']}`, { reason: 'companionVersion' });
    }
    return answer;
  }
}
