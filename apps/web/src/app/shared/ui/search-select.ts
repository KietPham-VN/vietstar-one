import { CdkConnectedOverlay, CdkOverlayOrigin, type ConnectedPosition } from '@angular/cdk/overlay'
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core'
import { LucideChevronDown } from '@lucide/angular'
import { NzInputModule } from 'ng-zorro-antd/input'
import { matchesText } from '../../core/format/search-text'

export interface SearchSelectOption {
  readonly value: string
  readonly label: string
}

/** Options under a heading; an empty label shows none. */
export interface SearchSelectGroup {
  readonly label: string
  readonly options: readonly SearchSelectOption[]
}

const BELOW: ConnectedPosition = { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 }
const ABOVE: ConnectedPosition = { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 }

/**
 * One choice out of a long list, found by typing any part of its words without accents: an editable combobox with a
 * listbox popup (WAI-ARIA APG), which `nz-select` is not (it exposes neither role nor state). The focus never leaves the
 * field: the active option is named by `aria-activedescendant`. Arrows move, Enter chooses, Escape and Tab close and
 * keep the value.
 */
@Component({
  selector: 'vs-search-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkConnectedOverlay, CdkOverlayOrigin, LucideChevronDown, NzInputModule],
  host: { class: 'block' },
  template: `
    <div class="relative" cdkOverlayOrigin #origin="cdkOverlayOrigin">
      <input
        #field
        nz-input
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        class="w-full truncate pr-8"
        [id]="controlId()"
        [placeholder]="placeholder()"
        [value]="text()"
        [attr.aria-expanded]="listed()"
        [attr.aria-controls]="listed() ? listId() : null"
        [attr.aria-activedescendant]="activeOption() ? optionId(activeIndex()) : null"
        (focus)="field.select()"
        (click)="show()"
        (input)="search(field.value)"
        (keydown)="press($event)"
        (blur)="close()"
      />
      <svg
        lucideChevronDown
        class="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted"
        aria-hidden="true"
      ></svg>
    </div>
    <p role="status" class="sr-only">{{ open() && typed() ? found() : '' }}</p>
    <ng-template
      cdkConnectedOverlay
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions"
      [cdkConnectedOverlayWidth]="width()"
      [cdkConnectedOverlayViewportMargin]="8"
      [cdkConnectedOverlayFlexibleDimensions]="true"
      (detach)="close()"
    >
      <!-- A press in the popup keeps the focus on the field. -->
      <div class="w-full overflow-hidden rounded-md border border-border bg-surface shadow-md" (mousedown)="$event.preventDefault()">
        @if (listed()) {
          <!-- The list itself scrolls: its options are reached from the field. -->
          <div role="listbox" class="max-h-72 overflow-y-auto py-1" [id]="listId()" [attr.aria-label]="label()">
            @for (group of shown(); track group.label) {
              <div [attr.role]="group.label ? 'group' : 'presentation'" [attr.aria-label]="group.label || null">
                @if (group.label) {
                  <div class="px-3 pt-2 pb-1 text-label-md text-muted" aria-hidden="true">{{ group.label }}</div>
                }
                @for (option of group.options; track option.value) {
                  <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -- the field holds the focus and its keys act on the active option (aria-activedescendant) -->
                  <div
                    role="option"
                    class="cursor-pointer px-3 py-2 text-body-md break-words text-foreground"
                    [class.bg-surface-subtle]="option.index === activeIndex()"
                    [class.font-medium]="option.value === value()"
                    [class.text-primary]="option.value === value()"
                    [id]="optionId(option.index)"
                    [attr.aria-selected]="option.value === value()"
                    (mousemove)="active.set(option.index)"
                    (click)="choose(option)"
                  >
                    {{ option.label }}
                  </div>
                }
              </div>
            }
          </div>
        } @else {
          <p class="px-3 py-2 text-body-md text-muted">{{ noMatch() }}</p>
        }
      </div>
    </ng-template>
  `,
})
export class SearchSelect {
  /** The `id` of the field, for its `<label for>`. */
  readonly controlId = input.required<string>()
  /** The field's name, for its list. */
  readonly label = input.required<string>()
  readonly groups = input.required<readonly SearchSelectGroup[]>()
  /** The chosen option's value; one the options do not have shows the placeholder. */
  readonly value = input<string>()
  readonly placeholder = input('')
  readonly noMatch = input.required<string>()
  readonly valueChange = output<string>()

  protected readonly positions = [BELOW, ABOVE]
  protected readonly open = signal(false)
  /** What was typed since the list opened; nothing filters until then. */
  protected readonly typed = signal<string | undefined>(undefined)
  protected readonly active = signal(-1)
  protected readonly width = signal(0)
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field')

  private readonly chosen = computed(() =>
    this.groups()
      .flatMap(({ options }) => options)
      .find(({ value }) => value === this.value()),
  )
  protected readonly text = computed(() => this.typed() ?? this.chosen()?.label ?? '')
  /** The groups with options that match, each option with its position in the whole list. */
  protected readonly shown = computed(() => {
    const typed = this.typed() ?? ''
    let index = 0
    return this.groups()
      .map(({ label, options }) => ({
        label,
        options: options.filter((option) => matchesText(option.label, typed)).map((option) => ({ ...option, index: index++ })),
      }))
      .filter(({ options }) => options.length > 0)
  })
  private readonly options = computed(() => this.shown().flatMap(({ options }) => options))
  protected readonly listed = computed(() => this.open() && this.options().length > 0)
  protected readonly activeIndex = computed(() => Math.min(this.active(), this.options().length - 1))
  protected readonly activeOption = computed(() => (this.listed() ? this.options()[this.activeIndex()] : undefined))
  protected readonly found = computed(() => (this.listed() ? `${String(this.options().length)} lựa chọn` : this.noMatch()))
  protected readonly listId = computed(() => `${this.controlId()}-list`)

  constructor() {
    afterRenderEffect(() => {
      if (this.activeOption()) document.getElementById(this.optionId(this.activeIndex()))?.scrollIntoView({ block: 'nearest' })
    })
    // Closed with the focus still on it, the field holds the choice selected, so that typing replaces it.
    afterRenderEffect(() => {
      this.text()
      const field = this.field().nativeElement
      if (!this.open() && document.activeElement === field) field.select()
    })
  }

  protected optionId(index: number): string {
    return `${this.controlId()}-option-${String(index)}`
  }

  /** Opens the whole list at the chosen option, with the field's text selected so that typing replaces it. */
  protected show(): void {
    if (this.open()) return
    this.active.set(this.options().findIndex(({ value }) => value === this.value()))
    this.reveal()
    this.field().nativeElement.select()
  }

  private reveal(): void {
    this.width.set(this.field().nativeElement.offsetWidth)
    this.open.set(true)
  }

  /** What is typed stays unselected: the next key adds to it. */
  protected search(text: string): void {
    this.reveal()
    this.typed.set(text)
    this.active.set(0)
  }

  protected close(): void {
    this.open.set(false)
    this.typed.set(undefined)
    // The field may hold text its binding never saw change back.
    this.field().nativeElement.value = this.text()
  }

  protected choose({ value }: SearchSelectOption): void {
    this.close()
    if (value !== this.value()) this.valueChange.emit(value)
  }

  protected press(event: KeyboardEvent): void {
    // The Enter that ends a composition (Telex on macOS) belongs to the input method.
    if (event.isComposing) return
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()
        if (this.open()) this.move(event.key === 'ArrowDown' ? 1 : -1)
        else this.show()
        break
      case 'Enter': {
        if (!this.open()) return
        event.preventDefault()
        const option = this.activeOption()
        if (option) this.choose(option)
        break
      }
      case 'Escape':
        if (!this.open()) return
        event.preventDefault()
        event.stopPropagation()
        this.close()
        break
      default:
    }
  }

  /** To the next or previous option, around the ends. */
  private move(step: 1 | -1): void {
    const count = this.options().length
    if (count === 0) return
    const from = this.activeIndex()
    this.active.set(from < 0 && step < 0 ? count - 1 : (from + step + count) % count)
  }
}
