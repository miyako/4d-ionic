import {
  assertInInjectionContext, computed, DestroyRef, inject, InjectionToken, makeEnvironmentProviders, Pipe, signal,
  type EnvironmentProviders, type PipeTransform, type Signal,
} from '@angular/core';
import { Router, type CanActivateFn, type ResolveFn, type UrlTree } from '@angular/router';
import {
  createFourD, FourDClient, normalizeDate, type ClientState, type Entity, type EntitySelection, type FourDConfig, type QueryOptions,
} from '@miyako/four-d';

export const FOUR_D = new InjectionToken<FourDClient>('FOUR_D');

/** Registers a client. Pass a configuration, an existing client, or a factory with access to `inject()`. */
export function provideFourD(source: FourDConfig | FourDClient | (() => FourDClient)): EnvironmentProviders {
  return makeEnvironmentProviders([{
    provide: FOUR_D,
    useFactory: () => (typeof source === 'function' ? source() : source instanceof FourDClient ? source : createFourD(source)),
  }]);
}

export function injectFourD(): FourDClient { return inject(FOUR_D); }

/** Client state as a signal. Call it in an injection context. */
export function fourDState(client: FourDClient = injectFourD()): Signal<ClientState> {
  assertInInjectionContext(fourDState);
  const state = signal(client.state);
  inject(DestroyRef).onDestroy(client.on('state', (e) => { state.set(e.state); }));
  return state.asReadonly();
}

export interface GuardOptions {
  /** Route for users who are not logged in. */
  login: string;
  /** Route for entering a verification code. Default: `login`. */
  verify?: string;
  /** Route after a refused login. Default: `login`. */
  denied?: string;
  /** Let the route open without the server when local data exists. Default false. */
  offline?: boolean;
}

/** Decides from the client state only; it never sends a request itself unless the client is not connected. */
export function fourDGuard(options: GuardOptions): CanActivateFn {
  return async (_route, target): Promise<boolean | UrlTree> => {
    const client = inject(FOUR_D);
    const router = inject(Router);
    if (client.state.status === 'unconfigured') { try { await client.connect(); } catch { /* the state tells what to do */ } }
    const to = (path: string) => router.createUrlTree([path], { queryParams: { returnUrl: target.url } });
    switch (client.state.status) {
      case 'ready': case 'syncing': return true;
      case 'offlineReady': return options.offline === true || to(options.login);
      case 'pendingVerify': return to(options.verify ?? options.login);
      case 'denied': return to(options.denied ?? options.login);
      default: return to(options.login);
    }
  };
}

/** Loads the entity named by a route parameter. */
export function entityResolver<T = Record<string, unknown>>(dataClass: string, parameter = 'id', attributes?: (keyof T & string)[]): ResolveFn<Entity<T>> {
  return (route) => {
    const key = route.paramMap.get(parameter);
    if (key === null) throw new Error(`The route has no parameter "${parameter}"`);
    return inject(FOUR_D).dataclass<T>(dataClass).get(key, attributes);
  };
}

export interface QuerySignal<R> { data: Signal<R | undefined>; error: Signal<unknown>; loading: Signal<boolean>; refresh(): Promise<void> }

/** Runs a request now and on `refresh()`; cancels it when the injection context is destroyed. */
export function loadSignal<R>(load: (signal: AbortSignal) => Promise<R>): QuerySignal<R> {
  assertInInjectionContext(loadSignal);
  const state = signal<{ data?: R; error?: unknown; loading: boolean }>({ loading: true });
  let controller: AbortController | undefined;
  const refresh = async (): Promise<void> => {
    controller?.abort();
    const current = (controller = new AbortController());
    state.update((s) => ({ ...s, loading: true }));
    try {
      const data = await load(current.signal);
      if (!current.signal.aborted) state.set({ data, loading: false });
    } catch (error) {
      if (!current.signal.aborted) state.update((s) => ({ data: s.data, error, loading: false }));
    }
  };
  inject(DestroyRef).onDestroy(() => controller?.abort());
  void refresh();
  return { data: computed(() => state().data), error: computed(() => state().error), loading: computed(() => state().loading), refresh };
}

export function injectQuery<T = Record<string, unknown>>(dataClass: string, options: QueryOptions = {}): QuerySignal<EntitySelection<T>> {
  const client = injectFourD();
  return loadSignal((abort) => client.dataclass<T>(dataClass).query(options).fetch({ signal: abort }));
}

/** Local data source, e.g. `offline.dataclass('Employees')` from four-d-offline. */
export interface LiveSource<Q, R> { query(query?: Q): Promise<R>; watch(listener: () => void): () => void }

export function injectLiveQuery<Q, R>(source: LiveSource<Q, R>, query?: Q): QuerySignal<R> {
  const result = loadSignal(() => source.query(query));
  inject(DestroyRef).onDestroy(source.watch(() => { void result.refresh(); }));
  return result;
}

/** 4D date (`YYYY-MM-DD` or the wire forms) in the user's locale. The day never shifts with the time zone. */
@Pipe({ name: 'fourDDate' })
export class FourDDatePipe implements PipeTransform {
  transform(value: unknown, locale?: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
    const iso = normalizeDate(value);
    return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso)
      ? new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`)) : '';
  }
}

/** 4D time (milliseconds) as `HH:MM` or `HH:MM:SS`. */
@Pipe({ name: 'fourDTime' })
export class FourDTimePipe implements PipeTransform {
  transform(value: number | null | undefined, seconds = false): string {
    if (value === null || value === undefined) return '';
    const total = Math.floor(Math.abs(value) / 1000);
    const parts = [Math.floor(total / 3600), Math.floor(total / 60) % 60, ...(seconds ? [total % 60] : [])];
    return (value < 0 ? '-' : '') + parts.map((n) => String(n).padStart(2, '0')).join(':');
  }
}
