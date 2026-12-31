import type { Routes } from '@angular/router'

/** The public website, server-rendered (see app.routes.server.ts). Route data `seo` lets the pages write their own head. */
export const SITE_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./site-layout').then((m) => m.SiteLayout),
    data: { seo: true },
    children: [
      { path: '', pathMatch: 'full', loadComponent: () => import('./home-page').then((m) => m.HomePage), data: { seo: true } },
      { path: 'products', loadComponent: () => import('./products-page').then((m) => m.ProductsPage), data: { seo: true } },
      { path: 'products/:slug', loadComponent: () => import('./product-page').then((m) => m.ProductPage), data: { seo: true } },
      { path: 'contact', loadComponent: () => import('./contact-page').then((m) => m.ContactPage), data: { seo: true } },
      { path: 'privacy', loadComponent: () => import('../analytics').then((m) => m.PrivacyPage), data: { seo: true } },
    ],
  },
]
