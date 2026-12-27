import { IonicVue } from '@ionic/vue';
import '@ionic/vue/css/core.css';
import '@ionic/vue/css/normalize.css';
import '@ionic/vue/css/structure.css';
import '@ionic/vue/css/typography.css';
import '@ionic/vue/css/padding.css';
import { createFourDPlugin } from '@miyako/four-d-vue';
import { createApp } from 'vue';
import App from './App.vue';
import { createBackend } from './backend';
import { BACKEND, createAppRouter } from './router';

void createBackend().then(async (backend) => {
  const router = createAppRouter(backend.client);
  createApp(App).use(IonicVue).use(router).use(createFourDPlugin(backend.client)).provide(BACKEND, backend).mount('#app');
  await router.isReady();
});
