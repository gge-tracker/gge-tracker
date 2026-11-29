/// <reference types="@angular/localize" />

import { CommonModule } from '@angular/common';
import { HttpClient, provideHttpClient, withInterceptorsFromDi, withXhr } from '@angular/common/http';
import {
  LOCALE_ID,
  importProvidersFrom,
  inject,
  isDevMode,
  provideAppInitializer,
  provideZoneChangeDetection,
} from '@angular/core';
import { BrowserModule, bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, withNavigationErrorHandler, withPreloading } from '@angular/router';
import { ServiceWorkerModule } from '@angular/service-worker';
import { ServerService } from '@ggetracker-services/server.service';
import { provideTranslateLoader, provideTranslateService } from '@ngx-translate/core';
import 'bootstrap/js/src/modal.js';
import { AppComponent } from './app/app.component';
import { DynamicTranslateLoaderFactory } from './app/app.module';
import { routes } from './app/app.routes';
import { CoreRoutePreloading } from './app/core-route-preloading';
import { reloadOnStaleChunk } from './app/stale-chunk-reload';

void bootstrapApplication(AppComponent, {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true, runCoalescing: true }),
    importProvidersFrom(
      BrowserModule,
      CommonModule,
      ServiceWorkerModule.register('ngsw-worker.js', {
        enabled: !isDevMode(),
        registrationStrategy: 'registerWhenStable:30000',
      }),
    ),
    provideTranslateService({
      loader: provideTranslateLoader(() => DynamicTranslateLoaderFactory(inject(HttpClient))),
      fallbackLang: 'en',
    }),
    provideAppInitializer(() => inject(ServerService).init()),
    { provide: LOCALE_ID, useValue: 'en-GB' },
    provideHttpClient(withXhr(), withInterceptorsFromDi()),
    provideRouter(routes, withNavigationErrorHandler(reloadOnStaleChunk), withPreloading(CoreRoutePreloading)),
  ],
}).then(() => {
  document.querySelector('app-loader')?.remove();
  (document.querySelector('app-root') as HTMLElement)?.style.removeProperty('display');
});
