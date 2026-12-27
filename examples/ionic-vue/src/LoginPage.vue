<script setup lang="ts">
import { IonButton, IonContent, IonHeader, IonInput, IonPage, IonText, IonTitle, IonToolbar } from '@ionic/vue';
import { LoginModel } from '@miyako/four-d-ionic';
import { inject, onScopeDispose, ref, shallowRef } from 'vue';
import { BACKEND } from './router';

const { client } = inject(BACKEND)!;
const model = new LoginModel(client);
const state = shallowRef(model.state);
onScopeDispose(model.subscribe(() => { state.value = model.state; }));
const name = ref('');
const password = ref('');
async function submit() {
  if (await model.submit({ name: name.value, password: password.value })) password.value = '';
}
</script>

<template>
  <ion-page>
    <ion-header><ion-toolbar><ion-title>Log in</ion-title></ion-toolbar></ion-header>
    <ion-content class="ion-padding">
      <form @submit.prevent="submit">
        <ion-input v-model="name" label="User" label-placement="stacked" name="user" autocapitalize="off" autocomplete="username" />
        <ion-input v-model="password" label="Password" label-placement="stacked" name="password" type="password" autocomplete="current-password" />
        <ion-text v-if="state.error" color="danger"><p>{{ state.error }}</p></ion-text>
        <ion-button type="submit" expand="block" :disabled="state.busy">Log in</ion-button>
      </form>
    </ion-content>
  </ion-page>
</template>
