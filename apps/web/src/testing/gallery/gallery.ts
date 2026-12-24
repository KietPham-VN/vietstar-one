import {
  type EnvironmentProviders,
  inject,
  type Provider,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core'
import { provideRouter, type Routes, withComponentInputBinding, withInMemoryScrolling, withRouterConfig } from '@angular/router'
import { createRouterTransport } from '@connectrpc/connect'
import { API_TRANSPORT } from '../../app/core/api/api-transport'
import { CurrentUser } from '../../app/core/session/current-user'
import { provideZorro } from '../../app/core/ui-config/zorro'
import { galleryBackend } from './backend'
import { type Example, EXAMPLES } from './examples'
import { GalleryFrame } from './gallery-app'
import { IndexPage } from './pages/index-page'

const route = ({ path, label, load }: Example) => ({ path: path.replace('/p-01', '/:id'), title: label, loadComponent: load })

const routes: Routes = [
  ...EXAMPLES.filter((example) => example.scope).map(route),
  {
    path: '',
    component: GalleryFrame,
    children: [{ path: '', title: 'Mẫu màn hình', component: IndexPage }, ...EXAMPLES.filter((example) => !example.scope).map(route)],
  },
  // The leads page writes its filters to its own address in the application.
  { path: 'admin/leads', redirectTo: 'leads' },
  // A link out of an example (a public product page, the dashboard) has nowhere to go here.
  { path: '**', redirectTo: '' },
]

/** The application's own query layer, session and NG-ZORRO set-up over an in-memory backend: nothing reaches a network. */
export const galleryProviders: (Provider | EnvironmentProviders)[] = [
  provideBrowserGlobalErrorListeners(),
  provideZonelessChangeDetection(),
  provideRouter(
    routes,
    withComponentInputBinding(),
    withRouterConfig({ paramsInheritanceStrategy: 'always' }),
    withInMemoryScrolling({ anchorScrolling: 'enabled' }),
  ),
  provideZorro(),
  { provide: API_TRANSPORT, useFactory: () => createRouterTransport(galleryBackend) },
  provideAppInitializer(() => inject(CurrentUser).ensure()),
]
