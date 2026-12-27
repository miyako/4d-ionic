import { Component, computed, effect, inject, InjectionToken } from '@angular/core';
import { Router } from '@angular/router';
import { IonApp, IonRouterOutlet } from '@ionic/angular';
import { fourDState } from '@miyako/four-d-angular';
import type { Backend } from './backend';

export const BACKEND = new InjectionToken<Backend>('BACKEND');

@Component({ selector: 'app-root', imports: [IonApp, IonRouterOutlet], template: '<ion-app><ion-router-outlet /></ion-app>' })
export class AppComponent {
  private readonly state = fourDState();
  private readonly open = computed(() => ['ready', 'syncing', 'offlineReady'].includes(this.state().status));
  constructor() {
    const router = inject(Router);
    effect(() => { void router.navigateByUrl(this.open() ? '/employees' : '/login', { replaceUrl: true }); });
  }
}
