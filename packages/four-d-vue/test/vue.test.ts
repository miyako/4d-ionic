// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import * as vue from '../src/index';
import { liveSource, loggedIn, wait } from '../../../tests/support/wrappers';

describe('Vue', () => {
  it('loads, follows reactive options, live data and state, and cleans up', async () => {
    const { client } = await loggedIn();
    const live = liveSource();
    const top = ref(1), key = ref<number>();
    const root = document.createElement('div');
    const app = createApp({ setup() {
      const state = vue.useFourDState(), page = vue.useQuery<any>('Employees', () => ({ top: top.value })), one = vue.useEntity<any>('Employees', key), count = vue.useLiveQuery(live);
      return () => h('p', `${state.value.status} ${page.data.value?.length} ${one.data.value?.get('lastName')} ${count.data.value}`);
    } });
    app.use(vue.createFourDPlugin(client)).mount(root);
    await wait();
    expect(root.textContent).toBe('ready 1 undefined 1');
    top.value = 3; key.value = 2; live.change();
    await wait();
    expect(root.textContent).toBe('ready 3 N2 2');
    await client.auth.logout(); await nextTick();
    expect(root.textContent).toMatch(/^guest/);
    app.unmount();
    expect(live.listeners.size).toBe(0);
  });
});
