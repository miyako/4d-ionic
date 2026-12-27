import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonButton, IonContent, IonHeader, IonInput, IonText, IonTitle, IonToolbar } from '@ionic/angular';
import { LoginModel } from '@miyako/four-d-ionic';
import { BACKEND } from './app.component';

@Component({
  selector: 'app-login',
  imports: [FormsModule, IonButton, IonContent, IonHeader, IonInput, IonText, IonTitle, IonToolbar],
  template: `
    <ion-header><ion-toolbar><ion-title>Log in</ion-title></ion-toolbar></ion-header>
    <ion-content class="ion-padding">
      <form (ngSubmit)="submit()">
        <ion-input [(ngModel)]="name" label="User" labelPlacement="stacked" name="user" autocapitalize="off" autocomplete="username" />
        <ion-input [(ngModel)]="password" label="Password" labelPlacement="stacked" name="password" type="password" autocomplete="current-password" />
        @if (state().error; as error) { <ion-text color="danger"><p>{{ error }}</p></ion-text> }
        <ion-button type="submit" expand="block" [disabled]="state().busy">Log in</ion-button>
      </form>
    </ion-content>`,
})
export class LoginPage {
  private readonly backend = inject(BACKEND);
  private readonly model = new LoginModel(this.backend.client);
  protected readonly state = signal(this.model.state);
  protected name = '';
  protected password = '';
  constructor() { this.model.subscribe(() => { this.state.set(this.model.state); }); }

  async submit(): Promise<void> {
    if (await this.model.submit({ name: this.name, password: this.password })) this.password = '';
  }
}
