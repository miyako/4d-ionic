<script setup lang="ts">
import { IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel, IonList, IonModal, IonPage, IonText, IonTitle, IonToolbar } from '@ionic/vue';
import { formatDate, SyncModel, type LocalEntity } from '@miyako/four-d-ionic';
import { useLiveQuery } from '@miyako/four-d-vue';
import { inject, onScopeDispose, reactive, ref, shallowRef } from 'vue';
import type { Employee } from './backend';
import { BACKEND } from './router';

const { client, offline, employees } = inject(BACKEND)!;
const { data } = useLiveQuery(employees, { orderBy: 'lastName' });
const model = new SyncModel(client, offline);
const sync = shallowRef(model.state);
model.subscribe(() => { sync.value = model.state; });
onScopeDispose(() => { model.dispose(); });

const open = ref(false);
const entity = shallowRef<LocalEntity<Employee>>();
const form = reactive({ firstName: '', lastName: '' });
const error = ref('');
function edit(e?: LocalEntity<Employee>) {
  entity.value = e;
  Object.assign(form, { firstName: e?.values.firstName ?? '', lastName: e?.values.lastName ?? '' });
  error.value = '';
  open.value = true;
}
async function run(work: () => Promise<unknown>) { try { await work(); open.value = false; } catch (e) { error.value = String(e); } }
const save = () => run(() => (entity.value ? employees.update(entity.value.key, { ...form }) : employees.create({ ...form, companyID: 1 })));
const remove = () => run(() => employees.delete(entity.value!.key));
async function logout() {
  const waiting = (await offline.pending()).length;
  if (!waiting || window.confirm(`Discard ${waiting} unsent changes?`)) await client.auth.logout({ discardPending: true });
}
</script>

<template>
  <ion-page>
    <ion-header><ion-toolbar>
      <ion-title>Employees</ion-title>
      <ion-buttons slot="end"><ion-button @click="edit()">New</ion-button><ion-button @click="logout">Log out</ion-button></ion-buttons>
    </ion-toolbar></ion-header>
    <ion-content>
      <ion-item lines="full">
        <ion-label><p>{{ sync.status }}, {{ sync.operations.length }} unsent</p><p v-if="sync.error">{{ sync.error }}</p></ion-label>
        <ion-button slot="end" size="small" @click="model.sync()">Sync</ion-button>
      </ion-item>
      <ion-list>
        <ion-item v-for="e in data?.entities" :key="e.key" button @click="edit(e)">
          <ion-label><h2>{{ e.values.lastName }}, {{ e.values.firstName }}</h2><p>{{ e.values.employerName }} {{ formatDate(e.values.birthDate) }}</p></ion-label>
          <ion-badge v-if="e.pending || e.conflict" :color="e.conflict ? 'danger' : 'warning'">{{ e.conflict ? 'conflict' : 'unsent' }}</ion-badge>
        </ion-item>
      </ion-list>
      <ion-modal :is-open="open" @did-dismiss="open = false">
        <ion-header><ion-toolbar>
          <ion-title>{{ entity ? 'Edit' : 'New employee' }}</ion-title>
          <ion-buttons slot="end"><ion-button @click="open = false">Cancel</ion-button></ion-buttons>
        </ion-toolbar></ion-header>
        <ion-content class="ion-padding">
          <form @submit.prevent="save">
            <ion-input v-model="form.firstName" label="First name" label-placement="stacked" name="firstName" />
            <ion-input v-model="form.lastName" label="Last name" label-placement="stacked" name="lastName" />
            <ion-text v-if="error" color="danger"><p>{{ error }}</p></ion-text>
            <ion-button type="submit" expand="block">Save</ion-button>
            <ion-button v-if="entity" expand="block" fill="clear" color="danger" @click="remove">Delete</ion-button>
          </form>
        </ion-content>
      </ion-modal>
    </ion-content>
  </ion-page>
</template>
