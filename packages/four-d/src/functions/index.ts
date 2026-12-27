import type { ClientCore } from '../client/core';
import { Entity } from '../entity';
import { EntitySelection } from '../selection';
import { EntitySet } from '../entity-set';
import { isEntity, isObject, isSelection } from '../protocol';
import { serializeParams, type QueryValue } from '../uri';

/** Encodes one function argument; entities and entity sets become 4D references. */
export function encodeArgument(value: unknown): unknown {
  if (value instanceof Entity) {
    return { __DATACLASS: value.dataClass, __ENTITY: true, ...(value.key === undefined ? {} : { __KEY: value.key }), ...value.dirtyPayload() };
  }
  if (value instanceof EntitySet) return { __DATASET: value.id, __ENTITIES: true };
  if (value instanceof EntitySelection) {
    throw new TypeError('A fetched selection cannot be passed to a function; use toEntitySet() and pass the set');
  }
  return value;
}

/** Turns entity and selection envelopes into wrappers and unwraps `{result}`. */
export async function decodeResult(core: ClientCore, body: unknown): Promise<unknown> {
  if (isObject(body) && 'result' in body) {
    const { result } = body;
    return isSelection(result) || (isEntity(result) && result.__DATACLASS) ? decodeResult(core, result) : result;
  }
  if (isSelection(body)) {
    const name = body.__DATACLASS;
    if (name) return new EntitySelection(core, name, body, await core.hydrationInfo(name), 'rest');
  }
  if (isEntity(body) && body.__DATACLASS) return Entity.fromServer(core, body.__DATACLASS, body, await core.hydrationInfo(body.__DATACLASS));
  return body;
}

/** Sends positional arguments as the JSON array 4D expects and decodes the answer. */
export async function callFunction<R>(core: ClientCore, url: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
  const encoded = args.map(encodeArgument);
  if (options.get) return (await decodeResult(core, await core.rest.json(url, { signal: options.signal }))) as R;
  return (await decodeResult(core, await core.rest.json(url, { method: 'POST', body: encoded, signal: options.signal, timeoutMs: options.timeoutMs }))) as R;
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Use HTTP GET; only for functions declared `onHTTPGet`. Arguments then travel in the URL. */
  get?: boolean;
}

/** Client side of a shared or session singleton. */
export class Singleton<T = unknown> {
  declare readonly __type?: T;
  constructor(private readonly core: ClientCore, readonly name: string) {}

  call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    return callFunction<R>(this.core, this.core.rest.uri.singleton(this.name, functionName, getParams(args, options)), args, options);
  }
}

/** `$params` for GET calls; empty for POST. */
export const getParams = (args: readonly unknown[], options: CallOptions): Record<string, QueryValue> =>
  options.get && args.length ? { $params: serializeParams(args.map(encodeArgument)) } : {};
