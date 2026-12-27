import { inject, onScopeDispose, shallowReadonly, shallowRef, toValue, watch, type App, type InjectionKey, type MaybeRefOrGetter, type Ref, type ShallowRef } from 'vue';
import type { ClientState, DataClass, Entity, EntitySelection, FourDClient, QueryOptions } from '@miyako/four-d';

export const FOUR_D: InjectionKey<FourDClient> = Symbol('four-d');

/** `app.use(createFourDPlugin(client))`. The caller creates and disposes the client. */
export function createFourDPlugin(client: FourDClient): { install(app: App): void } {
  return { install(app) { app.provide(FOUR_D, client); } };
}

export function useFourD(): FourDClient {
  const client = inject(FOUR_D, undefined);
  if (!client) throw new Error('useFourD needs createFourDPlugin(client)');
  return client;
}

export function useFourDState(client: FourDClient = useFourD()): Readonly<Ref<ClientState>> {
  const state = shallowRef<ClientState>(client.state);
  onScopeDispose(client.on('state', (e) => { state.value = e.state; }));
  return shallowReadonly(state);
}

export function useDataClass<T = Record<string, unknown>>(name: string): DataClass<T> { return useFourD().dataclass<T>(name); }

export interface AsyncResult<R> { data: ShallowRef<R | undefined>; error: ShallowRef<unknown>; loading: ShallowRef<boolean>; refresh: () => void }

/** Runs `load` whenever its reactive `source` changes; cancels it when the scope ends. */
export function useAsync<S, R>(source: () => S, load: (value: S, signal: AbortSignal) => Promise<R>, enabled: (value: S) => boolean = () => true): AsyncResult<R> {
  const data = shallowRef<R>();
  const error = shallowRef<unknown>();
  const loading = shallowRef(false);
  let controller: AbortController | undefined;
  const run = (value: S): void => {
    controller?.abort();
    if (!enabled(value)) { data.value = undefined; loading.value = false; return; }
    const current = (controller = new AbortController());
    loading.value = true;
    load(value, current.signal).then(
      (result) => { if (!current.signal.aborted) { data.value = result; error.value = undefined; loading.value = false; } },
      (reason: unknown) => { if (!current.signal.aborted) { error.value = reason; loading.value = false; } },
    );
  };
  watch(source, run, { immediate: true, deep: true });
  onScopeDispose(() => controller?.abort());
  return { data, error, loading, refresh: () => { run(source()); } };
}

export function useQuery<T = Record<string, unknown>>(dataClass: string, options: MaybeRefOrGetter<QueryOptions> = {}): AsyncResult<EntitySelection<T>> {
  const client = useFourD();
  return useAsync(() => toValue(options), (value, signal) => client.dataclass<T>(dataClass).query(value).fetch({ signal }));
}

export function useEntity<T = Record<string, unknown>>(dataClass: string, key: MaybeRefOrGetter<string | number | undefined>, attributes?: (keyof T & string)[]): AsyncResult<Entity<T>> {
  const client = useFourD();
  return useAsync(() => toValue(key), (value, signal) => client.dataclass<T>(dataClass).get(value!, attributes, { signal }), (value) => value !== undefined);
}

/** Local data source, e.g. `offline.dataclass('Employees')` from four-d-offline. */
export interface LiveSource<Q, R> { query(query?: Q): Promise<R>; watch(listener: () => void): () => void }

export function useLiveQuery<Q, R>(source: LiveSource<Q, R>, query?: MaybeRefOrGetter<Q | undefined>): AsyncResult<R> {
  const result = useAsync(() => toValue(query), (value) => source.query(value));
  onScopeDispose(source.watch(() => { result.refresh(); }));
  return result;
}
