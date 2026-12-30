import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { DateTime } from '../../../shared/ui/form-field'

/** An expiry, or "never" when there is none. */
@Component({
  selector: 'vs-expiry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DateTime],
  template: `
    @if (value()) {
      <vs-date-time [value]="value()" />
    } @else {
      <span class="text-muted">Không giới hạn</span>
    }
  `,
})
export class Expiry {
  readonly value = input<Timestamp | undefined>()
}
