<script setup lang="ts">
import { IonApp, IonRouterOutlet, useIonRouter } from '@ionic/vue';
import { useFourDState } from '@miyako/four-d-vue';
import { watch } from 'vue';

const state = useFourDState();
const router = useIonRouter();
watch(() => ['ready', 'syncing', 'offlineReady'].includes(state.value.status), (open) => { router.replace(open ? '/employees' : '/login'); });
</script>

<template>
  <ion-app><ion-router-outlet /></ion-app>
</template>
