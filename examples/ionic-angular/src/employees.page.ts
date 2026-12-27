import { Component, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel, IonList, IonModal, IonText, IonTitle, IonToolbar } from '@ionic/angular';
import { FourDDatePipe, injectLiveQuery } from '@miyako/four-d-angular';
import { SyncModel, type LocalEntity } from '@miyako/four-d-ionic';
import { BACKEND } from './app.component';
import type { Employee } from './backend';

@Component({
  selector: 'app-employees',
  imports: [FormsModule, FourDDatePipe, IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel, IonList, IonModal, IonText, IonTitle, IonToolbar],
  template: `
    <ion-header><ion-toolbar>
      <ion-title>Employees</ion-title>
      <ion-buttons slot="end"><ion-button (click)="edit()">New</ion-button><ion-button (click)="logout()">Log out</ion-button></ion-buttons>
    </ion-toolbar></ion-header>
    <ion-content>
      <ion-item lines="full">
        <ion-label><p>{{ sync().status }}, {{ sync().operations.length }} unsent</p>@if (sync().error; as e) { <p>{{ e }}</p> }</ion-label>
        <ion-button slot="end" size="small" (click)="model.sync()">Sync</ion-button>
      </ion-item>
      <ion-list>
        @for (e of list.data()?.entities; track e.key) {
          <ion-item button (click)="edit(e)">
            <ion-label><h2>{{ e.values.lastName }}, {{ e.values.firstName }}</h2><p>{{ e.values.employerName }} {{ e.values.birthDate | fourDDate }}</p></ion-label>
            @if (e.pending || e.conflict) { <ion-badge [color]="e.conflict ? 'danger' : 'warning'">{{ e.conflict ? 'conflict' : 'unsent' }}</ion-badge> }
          </ion-item>
        }
      </ion-list>
      <ion-modal [isOpen]="open()" (didDismiss)="open.set(false)">
        <ng-template>
          <ion-header><ion-toolbar>
            <ion-title>{{ entity ? 'Edit' : 'New employee' }}</ion-title>
            <ion-buttons slot="end"><ion-button (click)="open.set(false)">Cancel</ion-button></ion-buttons>
          </ion-toolbar></ion-header>
          <ion-content class="ion-padding">
            <form (ngSubmit)="save()">
              <ion-input [(ngModel)]="firstName" label="First name" labelPlacement="stacked" name="firstName" />
              <ion-input [(ngModel)]="lastName" label="Last name" labelPlacement="stacked" name="lastName" />
              @if (error()) { <ion-text color="danger"><p>{{ error() }}</p></ion-text> }
              <ion-button type="submit" expand="block">Save</ion-button>
              @if (entity) { <ion-button expand="block" fill="clear" color="danger" (click)="remove()">Delete</ion-button> }
            </form>
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>`,
})
export class EmployeesPage {
  private readonly backend = inject(BACKEND);
  protected readonly list = injectLiveQuery(this.backend.employees, { orderBy: 'lastName' });
  protected readonly model = new SyncModel(this.backend.client, this.backend.offline);
  protected readonly sync = signal(this.model.state);
  protected readonly open = signal(false);
  protected readonly error = signal('');
  protected entity?: LocalEntity<Employee>;
  protected firstName = '';
  protected lastName = '';
  constructor() {
    this.model.subscribe(() => { this.sync.set(this.model.state); });
    inject(DestroyRef).onDestroy(() => { this.model.dispose(); });
  }

  edit(entity?: LocalEntity<Employee>): void {
    this.entity = entity;
    this.firstName = entity?.values.firstName ?? '';
    this.lastName = entity?.values.lastName ?? '';
    this.error.set('');
    this.open.set(true);
  }
  save(): Promise<void> {
    const values = { firstName: this.firstName, lastName: this.lastName };
    return this.run(() => (this.entity ? this.backend.employees.update(this.entity.key, values) : this.backend.employees.create({ ...values, companyID: 1 })));
  }
  remove(): Promise<void> { return this.run(() => this.backend.employees.delete(this.entity!.key)); }
  async logout(): Promise<void> {
    const waiting = (await this.backend.offline.pending()).length;
    if (!waiting || window.confirm(`Discard ${waiting} unsent changes?`)) await this.backend.client.auth.logout({ discardPending: true });
  }
  private async run(work: () => Promise<unknown>): Promise<void> {
    try { await work(); this.open.set(false); } catch (error) { this.error.set(String(error)); }
  }
}
