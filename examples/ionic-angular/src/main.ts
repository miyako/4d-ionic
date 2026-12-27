import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { provideIonicAngular } from '@ionic/angular';
import { fourDGuard, provideFourD } from '@miyako/four-d-angular';
import { AppComponent, BACKEND } from './app.component';
import { createBackend } from './backend';
import { EmployeesPage } from './employees.page';
import { LoginPage } from './login.page';

void createBackend().then((backend) => bootstrapApplication(AppComponent, {
  providers: [
    provideZonelessChangeDetection(),
    provideIonicAngular(),
    provideRouter([
      { path: '', pathMatch: 'full', redirectTo: 'employees' },
      { path: 'login', component: LoginPage },
      { path: 'employees', component: EmployeesPage, canActivate: [fourDGuard({ login: '/login', offline: true })] },
    ]),
    provideFourD(backend.client),
    { provide: BACKEND, useValue: backend },
  ],
}));
