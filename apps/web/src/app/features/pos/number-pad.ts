import { ChangeDetectionStrategy, Component, input, output } from '@angular/core'
import { LucideDelete } from '@lucide/angular'

const KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '000', '0', 'back'] as const

/**
 * The POS number pad: 64 px keys (`pos-key`) with an 8 px gap (`pos-gap`). It only emits keys; the field it fills
 * also takes a hardware keyboard. `label` names the field for screen readers.
 */
@Component({
  selector: 'vs-number-pad',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDelete],
  host: { class: 'grid grid-cols-3 gap-pos-gap', role: 'group' },
  template: `
    @for (key of keys; track key) {
      <button
        type="button"
        class="vs-button vs-button-secondary h-pos-key text-headline-sm tabular-nums"
        [disabled]="disabled()"
        [attr.aria-label]="key === 'back' ? 'Xóa chữ số cuối' : key + ' vào ' + label()"
        (click)="pressed.emit(key)"
      >
        @if (key === 'back') {
          <svg lucideDelete aria-hidden="true"></svg>
        } @else {
          {{ key }}
        }
      </button>
    }
  `,
})
export class NumberPad {
  readonly label = input.required<string>()
  readonly disabled = input(false)
  readonly pressed = output<string>()
  protected readonly keys = KEYS
}
