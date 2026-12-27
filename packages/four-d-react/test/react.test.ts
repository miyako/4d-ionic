// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import * as react from '../src/index';
import { liveSource, loggedIn, wait } from '../../../tests/support/wrappers';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

describe('React', () => {
  afterEach(cleanup);
  it('loads, follows changed options, live data and state, and cleans up', async () => {
    const { client } = await loggedIn();
    const live = liveSource();
    const View = ({ top }: { top: number }) => {
      const page = react.useQuery<any>('Employees', { top });
      const one = react.useEntity<any>('Employees', 2);
      const missing = react.useEntity<any>('Employees', 99);
      const count = react.useLiveQuery(live);
      return createElement('p', null, `${react.useFourDState().status} ${page.data?.length} ${one.data?.get('lastName')} ${(missing.error as any)?.kind} ${count.data}`);
    };
    const tree = (top: number) => createElement(react.FourDProvider, { client }, createElement(View, { top }));
    const view = render(tree(1));
    await act(() => wait());
    expect(view.container.textContent).toBe('ready 1 N2 notFound 1');
    view.rerender(tree(2));
    await act(async () => { live.change(); await wait(); });
    expect(view.container.textContent).toBe('ready 2 N2 notFound 2');
    await act(async () => { await client.auth.logout(); });
    expect(view.container.textContent).toMatch(/^guest/);
    view.unmount();
    expect(live.listeners.size).toBe(0);
  });
});
