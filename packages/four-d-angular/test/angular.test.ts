// @vitest-environment happy-dom
import '@angular/compiler';
import { Component, inject, provideZonelessChangeDetection } from '@angular/core';
import { getTestBed, TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideRouter, Router } from '@angular/router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as ng from '../src/index';
import { liveSource, loggedIn, wait } from '../../../tests/support/wrappers';

describe('Angular', () => {
  beforeAll(() => { getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting()); });
  afterEach(() => { TestBed.resetTestingModule(); });
  const configure = (client: any) => TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), provideRouter([]), ng.provideFourD(client)] });

  it('exposes queries, live data and state as signals', async () => {
    const { client } = await loggedIn();
    const live = liveSource();
    configure(client);
    const View = Component({ selector: 'x-view', template: '' })(class { state = ng.fourDState(); page = ng.injectQuery<any>('Employees', { top: 2 }); live = ng.injectLiveQuery(live); });
    const fixture = TestBed.createComponent(View as any);
    const view = fixture.componentInstance as any;
    await wait();
    expect([view.state().status, view.page.data().length, view.live.data()]).toEqual(['ready', 2, 1]);
    live.change(); await wait();
    expect(view.live.data()).toBe(2);
    await client.auth.logout();
    expect(view.state().status).toBe('guest');
    fixture.destroy();
    expect(live.listeners.size).toBe(0);
  });
  it('guards routes by state', async () => {
    const { client } = await loggedIn();
    configure(client);
    const run = () => TestBed.runInInjectionContext(() => ng.fourDGuard({ login: '/login' })({} as never, { url: '/secret' } as never)) as Promise<any>;
    expect(await run()).toBe(true);
    await client.auth.logout();
    expect(TestBed.runInInjectionContext(() => inject(Router)).serializeUrl(await run())).toBe('/login?returnUrl=%2Fsecret');
  });
  it('formats dates and times', () => {
    expect(new ng.FourDDatePipe().transform('2026-02-03', 'en-US')).toBe('Feb 3, 2026');
    expect(new ng.FourDDatePipe().transform(null)).toBe('');
    expect(new ng.FourDTimePipe().transform(3_661_000, true)).toBe('01:01:01');
  });
});
