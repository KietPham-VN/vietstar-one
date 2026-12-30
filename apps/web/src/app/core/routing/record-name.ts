import { DestroyRef, effect, inject, Injectable, signal } from '@angular/core'

/** The name of the record the page shows, which only the page knows: the last breadcrumb. */
@Injectable({ providedIn: 'root' })
export class RecordName {
  readonly shown = signal<string | undefined>(undefined)
}

/** Names the record of a detail page while the page is open; nothing while it loads. Call in an injection context. */
export function showRecordName(name: () => string | undefined): void {
  const { shown } = inject(RecordName)
  effect(() => {
    shown.set(name())
  })
  inject(DestroyRef).onDestroy(() => {
    shown.set(undefined)
  })
}
