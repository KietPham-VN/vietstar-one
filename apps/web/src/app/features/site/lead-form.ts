import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  effect,
  inject,
  input,
  type OnInit,
  signal,
  untracked,
} from '@angular/core'
import { disabled, form, FormField, maxLength, readonly, submit, validate } from '@angular/forms/signals'
import { Code } from '@connectrpc/connect'
import { LeadSource } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { connectCode, errorMessage } from '../../core/errors'
import { requiredPhoneError } from '../../core/format/phone'
import { injectMutation, injectQuery } from '../../core/query/query'
import { describedBy, FormFieldFrame, shownError } from '../../shared/ui/form-field'

/** Where the form sits; the server stores it with the lead. */
export type LeadFormPlacement = 'contact' | 'home'

const SOURCES: Record<LeadFormPlacement, LeadSource> = { contact: LeadSource.CONTACT_PAGE, home: LeadSource.HOME_PAGE }
export const NAME_MAX = 100
export const NOTE_MAX = 1000

const invalid = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)
const tooLong = (field: string, value: string, limit: number) =>
  Array.from(value.trim()).length > limit ? `${field} tối đa ${String(limit)} ký tự.` : undefined

interface LeadValues {
  name: string
  phone: string
  note: string
  consent: boolean
  /** Left empty by people: the field is hidden from them. Anything typed here marks the request as automated. */
  website: string
}

const EMPTY: LeadValues = { name: '', phone: '', note: '', consent: false, website: '' }

/**
 * "Leave your number": a visitor asks Vietstar to call back. The consent wording comes from the server (rendered with
 * the page) and is sent back by version; when it changed meanwhile, the new wording is shown and must be accepted
 * again. Native controls only: the public website loads no NG-ZORRO.
 */
@Component({
  selector: 'vs-lead-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, FormFieldFrame],
  host: { class: 'block' },
  template: `
    @let wording = consent.isOutdated() ? undefined : consent.data()?.consent;
    @if (consent.isPending()) {
      <div class="space-y-3" aria-busy="true">
        <span class="sr-only">Đang tải biểu mẫu…</span>
        <div class="vs-skeleton h-control w-full"></div>
        <div class="vs-skeleton h-control w-full"></div>
        <div class="vs-skeleton h-24 w-full"></div>
      </div>
    } @else if (!wording) {
      <div role="alert" class="space-y-3">
        <p class="text-body-md text-foreground">Không tải được biểu mẫu. Vui lòng thử lại hoặc gọi trực tiếp cho Vietstar.</p>
        <button
          type="button"
          class="vs-button vs-button-secondary vs-button-sm"
          [disabled]="consent.isFetching()"
          [attr.aria-busy]="consent.isFetching()"
          (click)="consent.refetch()"
        >
          @if (consent.isFetching()) {
            <span class="vs-spinner" aria-hidden="true"></span>
          }
          Thử lại
        </button>
      </div>
    } @else {
      <form novalidate class="space-y-4" [attr.aria-labelledby]="labelledBy()" (submit)="$event.preventDefault(); send(wording.version)">
        @if (sent()) {
          <p role="status" class="rounded-sm bg-success-container px-3 py-2 text-body-md text-on-success-container">
            Vietstar đã nhận yêu cầu và sẽ liên hệ với bạn sớm.
          </p>
        }
        @if (failure(); as text) {
          <p role="alert" class="rounded-sm border border-error px-3 py-2 text-body-md text-error">{{ text }}</p>
        }
        <div class="grid gap-4 sm:grid-cols-2">
          <vs-form-field label="Họ tên" [for]="id('name')" [error]="err.name()" [required]="true">
            <input
              [id]="id('name')"
              type="text"
              autocomplete="name"
              class="vs-native-input"
              [formField]="model.name"
              [attr.aria-invalid]="!!err.name()"
              [attr.aria-describedby]="describedBy(id('name'), err.name())"
            />
          </vs-form-field>
          <vs-form-field label="Số điện thoại" [for]="id('phone')" [error]="err.phone()" [hint]="phoneHint" [required]="true">
            <input
              [id]="id('phone')"
              type="tel"
              autocomplete="tel"
              inputmode="tel"
              class="vs-native-input tabular-nums"
              [formField]="model.phone"
              [attr.aria-invalid]="!!err.phone()"
              [attr.aria-describedby]="describedBy(id('phone'), err.phone(), phoneHint)"
            />
          </vs-form-field>
          <vs-form-field class="sm:col-span-2" label="Nhu cầu của bạn" [for]="id('note')" [error]="err.note()" [hint]="noteHint">
            <textarea
              [id]="id('note')"
              rows="3"
              class="vs-native-input"
              [formField]="model.note"
              [attr.aria-invalid]="!!err.note()"
              [attr.aria-describedby]="describedBy(id('note'), err.note(), noteHint)"
            ></textarea>
          </vs-form-field>
        </div>
        <div class="sr-only" aria-hidden="true">
          <label [for]="id('website')">Website</label>
          <input [id]="id('website')" type="text" tabindex="-1" autocomplete="off" [formField]="model.website" />
        </div>
        <div class="space-y-1.5">
          <label class="flex items-start gap-3 text-body-md text-foreground" [for]="id('consent')">
            <input
              [id]="id('consent')"
              type="checkbox"
              class="vs-native-checkbox"
              aria-required="true"
              [formField]="model.consent"
              [attr.aria-invalid]="!!err.consent()"
              [attr.aria-describedby]="err.consent() ? id('consent') + '-error' : null"
            />
            <span class="vs-required">{{ wording.text }}</span>
          </label>
          @if (err.consent(); as text) {
            <p [id]="id('consent') + '-error'" role="alert" class="text-body-sm text-error">{{ text }}</p>
          }
        </div>
        <button
          type="submit"
          class="vs-button vs-button-primary"
          [disabled]="model().submitting() || consent.isFetching()"
          [attr.aria-busy]="model().submitting()"
        >
          @if (model().submitting()) {
            <span class="vs-spinner" aria-hidden="true"></span>
            Đang gửi…
          } @else {
            Gửi yêu cầu
          }
        </button>
      </form>
    }
  `,
})
export class LeadForm implements OnInit {
  private readonly document = inject(DOCUMENT)
  readonly placement = input.required<LeadFormPlacement>()
  /** The id of the heading that names the form. */
  readonly labelledBy = input<string>()
  /** What the visitor asks about, when the link they followed says so: the note starts with it, theirs to change. */
  readonly topic = input<string>()

  protected readonly consent = injectQuery(() => ({ method: PublicCatalogService.method.getLeadConsent, input: {} }))
  private readonly submitLead = injectMutation(PublicCatalogService.method.submitLead)
  protected readonly describedBy = describedBy
  protected readonly phoneHint = 'Vietstar gọi lại hoặc nhắn Zalo theo số này.'
  protected readonly noteHint = `Không bắt buộc, tối đa ${String(NOTE_MAX)} ký tự.`
  protected readonly sent = signal(false)
  private readonly error = signal<unknown>(undefined)
  private readonly wordingChanged = signal(false)
  protected readonly failure = computed(() => {
    if (this.wordingChanged()) return 'Nội dung đồng ý vừa được cập nhật. Vui lòng đọc lại và đánh dấu đồng ý trước khi gửi.'
    const error = this.error()
    if (error === undefined) return undefined
    if (connectCode(error) === Code.ResourceExhausted) {
      return 'Vietstar đang nhận quá nhiều yêu cầu. Vui lòng thử lại sau ít phút hoặc gọi trực tiếp cho cửa hàng.'
    }
    return errorMessage(error)
  })

  /** True while a request is on its way: the fields are read-only, so the reset after it loses nothing typed meanwhile. */
  private readonly sending = signal(false)
  private readonly values = signal<LeadValues>({ ...EMPTY })
  /** What the form itself wrote into the note. A note that differs is the visitor's, also an emptied one. */
  private startOfNote = ''
  protected readonly model = form(this.values, (path) => {
    readonly(path.name, { when: () => this.sending() })
    readonly(path.phone, { when: () => this.sending() })
    readonly(path.note, { when: () => this.sending() })
    // Consent is given to the wording on screen: never while a new wording is loading.
    disabled(path.consent, { when: () => this.sending() || this.consent.isFetching() })
    maxLength(path.name, NAME_MAX)
    maxLength(path.note, NOTE_MAX)
    validate(path.name, ({ value }) => invalid(value().trim() ? tooLong('Họ tên', value(), NAME_MAX) : 'Vui lòng nhập họ tên.'))
    validate(path.phone, ({ value }) => invalid(requiredPhoneError(value())))
    validate(path.note, ({ value }) => invalid(tooLong('Nhu cầu', value(), NOTE_MAX)))
    validate(path.consent, ({ value }) => invalid(value() ? undefined : 'Vui lòng đánh dấu đồng ý để Vietstar liên hệ với bạn.'))
  })
  protected readonly err = {
    name: () => shownError(this.model.name()),
    phone: () => shownError(this.model.phone()),
    note: () => shownError(this.model.note()),
    consent: () => shownError(this.model.consent()),
  }

  constructor() {
    // A different wording (after a refresh) has not been accepted yet, whatever the box showed before.
    let shown: string | undefined
    effect(() => {
      const version = this.consent.data()?.consent?.version
      if (shown !== undefined && version !== shown) {
        untracked(() => {
          this.values.update((current) => ({ ...current, consent: false }))
        })
      }
      shown = version
    })
    effect(() => {
      const topic = this.topic()
      const before = this.startOfNote
      const note = topic ? `Tôi quan tâm: ${topic}` : ''
      this.startOfNote = note
      this.values.update((current) => (current.note === before ? { ...current, note } : current))
    })
  }

  /**
   * Takes over what the visitor typed into the server-rendered fields before the page hydrated: binding the form would
   * empty them. This runs before the first binding. Consent counts only for the wording it was given to, the one
   * rendered with the page.
   */
  ngOnInit(): void {
    const field = (name: string) => this.document.getElementById(this.id(name)) as HTMLInputElement | null
    if (!field('name')) return
    this.startOfNote = field('note')?.defaultValue ?? ''
    this.values.set({
      name: field('name')?.value ?? '',
      phone: field('phone')?.value ?? '',
      note: field('note')?.value ?? '',
      consent: this.consent.data() !== undefined && !!field('consent')?.checked,
      website: field('website')?.value ?? '',
    })
  }

  protected id(field: string): string {
    return `lead-${this.placement()}-${field}`
  }

  protected send(consentVersion: string): void {
    if (this.consent.isFetching()) return
    this.sent.set(false)
    this.error.set(undefined)
    this.wordingChanged.set(false)
    void submit(this.model, async () => {
      const v = this.values()
      this.sending.set(true)
      try {
        await this.submitLead.mutate({
          name: v.name.trim(),
          phone: v.phone.trim(),
          note: v.note.trim(),
          source: SOURCES[this.placement()],
          consentVersion,
          consent: v.consent,
          website: v.website,
        })
        this.model().reset({ ...EMPTY })
        this.startOfNote = ''
        this.sent.set(true)
      } catch (failure) {
        if (connectCode(failure) === Code.FailedPrecondition) {
          // The wording changed since the page loaded: show the new one and ask again.
          this.values.update((current) => ({ ...current, consent: false }))
          this.wordingChanged.set(true)
          this.consent.refetch()
        } else {
          this.error.set(failure)
        }
      } finally {
        this.sending.set(false)
      }
      return undefined
    })
  }
}
