import { ChangeDetectionStrategy, Component } from '@angular/core'

/**
 * A button or a choice in a row of `vs-form-field`s, level with their controls: below the place of a label, whatever
 * message stands under a field beside it. A file of its own, because the public pages load `form-field.ts`.
 */
@Component({
  selector: 'vs-beside-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1.5' },
  template: `
    <span class="block" aria-hidden="true">&nbsp;</span>
    <div class="flex min-h-9 items-center"><ng-content /></div>
  `,
})
export class BesideFields {}
