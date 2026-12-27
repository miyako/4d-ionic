import { createRouter, createWebHistory } from '@ionic/vue-router';
import type { FourDClient } from '@miyako/four-d';
import type { InjectionKey } from 'vue';
import type { Backend } from './backend';
import EmployeesPage from './EmployeesPage.vue';
import LoginPage from './LoginPage.vue';

export const BACKEND: InjectionKey<Backend> = Symbol('backend');

export function createAppRouter(client: FourDClient) {
  const router = createRouter({
    history: createWebHistory(),
    routes: [{ path: '/', redirect: '/employees' }, { path: '/login', component: LoginPage }, { path: '/employees', component: EmployeesPage }],
  });
  router.beforeEach((to) => {
    const open = ['ready', 'syncing', 'offlineReady'].includes(client.state.status);
    return to.path === '/login' || open ? true : '/login';
  });
  return router;
}
