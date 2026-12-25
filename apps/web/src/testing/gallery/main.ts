// The reference gallery (docs/design/screen-patterns.md): `task dev:gallery`. Its own build target (`web:gallery`);
// the application never imports it and scripts/check-bundle.ts fails a production build that contains it.
import './fixed-environment'
import { bootstrapApplication } from '@angular/platform-browser'
import { GalleryApp } from './gallery-app'
import { galleryProviders } from './gallery'

bootstrapApplication(GalleryApp, { providers: galleryProviders }).catch((error: unknown) => {
  console.error(error)
})
