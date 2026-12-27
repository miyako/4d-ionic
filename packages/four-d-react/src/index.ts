import {
  createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode,
} from 'react';
import type { ClientState, DataClass, Entity, EntitySelection, FourDClient, QueryOptions } from '@miyako/four-d';

const FourDContext = createContext<FourDClient | null>(null);

/** Makes one client available to its children. The caller creates and disposes the client. */
export function FourDProvider({ client, children }: { client: FourDClient; children?: ReactNode }) {
  return createElement(FourDContext.Provider, { value: client }, children);
}

export function useFourD(): FourDClient {
  const client = useContext(FourDContext);
  if (!client) throw new Error('useFourD needs a <FourDProvider>');
  return client;
}

/** Current state; re-renders on every transition. */
export function useFourDState(): ClientState {
  const client = useFourD();
  const subscribe = useCallback((notify: () => void) => client.on('state', notify), [client]);
  const read = () => client.state;
  return useSyncExternalStore(subscribe, read, read);
}

export function useDataClass<T = Record<string, unknown>>(name: string): DataClass<T> {
  const client = useFourD();
  return useMemo(() => client.dataclass<T>(name), [client, name]);
}

export interface AsyncResult<R> { data: R | undefined; error: unknown; loading: boolean; refresh: () => void }

/** Runs `load` when `key` changes, cancels it on unmount and ignores answers that arrive too late. */
export function useAsync<R>(load: (signal: AbortSignal) => Promise<R>, key: unknown, enabled = true): AsyncResult<R> {
  const [state, setState] = useState<{ data?: R; error?: unknown; loading: boolean }>({ loading: enabled });
  const [round, setRound] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  const id = JSON.stringify(key);
  useEffect(() => {
    if (!enabled) { setState({ loading: false }); return undefined; }
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    latest.current(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ data, loading: false }); },
      (error: unknown) => { if (!controller.signal.aborted) setState((s) => ({ data: s.data, error, loading: false })); },
    );
    return () => { controller.abort(); };
  }, [id, round, enabled]);
  const refresh = useCallback(() => { setRound((n) => n + 1); }, []);
  return { data: state.data, error: state.error, loading: state.loading, refresh };
}

export function useQuery<T = Record<string, unknown>>(dataClass: string, options: QueryOptions = {}, enabled = true): AsyncResult<EntitySelection<T>> {
  const client = useFourD();
  return useAsync((signal) => client.dataclass<T>(dataClass).query(options).fetch({ signal }), [client.namespace, dataClass, options], enabled);
}

export function useEntity<T = Record<string, unknown>>(dataClass: string, key: string | number | undefined, attributes?: (keyof T & string)[]): AsyncResult<Entity<T>> {
  const client = useFourD();
  return useAsync((signal) => client.dataclass<T>(dataClass).get(key!, attributes, { signal }), [client.namespace, dataClass, key, attributes], key !== undefined);
}

/** Local data source, e.g. `offline.dataclass('Employees')` from four-d-offline. */
export interface LiveSource<Q, R> { query(query?: Q): Promise<R>; watch(listener: () => void): () => void }

/** Local query that runs again whenever the local data changes. */
export function useLiveQuery<Q, R>(source: LiveSource<Q, R>, query?: Q, key: unknown = query): AsyncResult<R> {
  const result = useAsync(() => source.query(query), key);
  const { refresh } = result;
  useEffect(() => source.watch(refresh), [source, refresh]);
  return result;
}
