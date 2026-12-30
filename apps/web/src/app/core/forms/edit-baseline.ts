import { computed, signal, type Signal } from '@angular/core'
import { fingerprintOf } from './idempotency'

/** The parts of an edit form the baseline needs. */
export interface BaselineForm<Values> {
  /** The values the form holds now. */
  values: () => Values
  /** A save is running. */
  submitting: () => boolean
  /** Replaces the form's values (and clears its touched state). */
  reset: (values: Values) => void
}

interface Tracked {
  /** Saved values and version last seen. */
  key: string
  version: bigint
  /** Saved values and version the form's edits are based on. */
  baseKey: string
  baseVersion: bigint
  changedElsewhere: boolean
}

/**
 * Keeps a form's unsaved edits when the record it edits gets a new version
 * (audit defect D6): a photo upload, a status change or a refetch must not
 * silently discard them. Call `sync` whenever the saved record changes.
 *
 * When the record changes:
 * - its edited fields are unchanged (only photos, status or other parts
 *   moved): the edits stay and saving uses the new version;
 * - this form's own save stored it (the change arrives while the submit
 *   is running, or the form passed the save's answer to `saved`), the form
 *   has no edits, or it already holds what the form holds: the form adopts
 *   the saved values;
 * - otherwise someone changed these fields elsewhere: the edits stay but the
 *   save keeps the version they were based on, so the server refuses it as
 *   a conflict instead of overwriting the other change. `changedElsewhere`
 *   lets the screen say so and offer `discard`.
 */
export class EditBaseline<Values> {
  private readonly tracked = signal<Tracked | null>(null)
  private latest: { values: Values; version: bigint } | null = null

  /** The version to send as `expectedVersion` when saving. */
  readonly version: Signal<bigint> = computed(() => this.tracked()?.baseVersion ?? 0n)
  /** The edited fields changed elsewhere while this form had unsaved edits. */
  readonly changedElsewhere: Signal<boolean> = computed(() => this.tracked()?.changedElsewhere ?? false)
  /** The form holds something else than the saved values its edits are based on; also after a failed read of the record. */
  readonly dirty: Signal<boolean> = computed(() => {
    const tracked = this.tracked()
    return tracked !== null && fingerprintOf(this.form.values()) !== tracked.baseKey
  })

  constructor(private readonly form: BaselineForm<Values>) {}

  /** Reports the saved record's values and version. */
  sync(values: Values, version: bigint): void {
    const key = fingerprintOf(values)
    this.latest = { values, version }
    const tracked = this.tracked()
    if (!tracked) {
      this.tracked.set({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false })
      this.form.reset(values)
      return
    }
    if (key === tracked.key && version === tracked.version) return
    const formKey = fingerprintOf(this.form.values())
    const dirty = formKey !== tracked.baseKey
    if (key === tracked.baseKey) {
      this.tracked.set({ ...tracked, key, version, baseVersion: version })
    } else if (this.form.submitting() || !dirty || key === formKey) {
      this.adopt(values, version, key)
    } else {
      this.tracked.set({ ...tracked, key, version, changedElsewhere: true })
    }
  }

  /**
   * Reports what this form's own save stored, from the answer to it. The server may store other values than the form
   * holds (trimmed, sorted), and the reload that shows them arrives after the submit: without this it would look like
   * a change made elsewhere. `sent` is what the form held when the save was sent; edits made since then stay.
   */
  saved(values: Values, version: bigint, sent: Values): void {
    const key = fingerprintOf(values)
    this.latest = { values, version }
    if (fingerprintOf(this.form.values()) === fingerprintOf(sent)) this.adopt(values, version, key)
    else this.tracked.set({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false })
  }

  /** Drops the unsaved edits and adopts the latest saved values. */
  discard(): void {
    if (this.latest) this.adopt(this.latest.values, this.latest.version, fingerprintOf(this.latest.values))
  }

  private adopt(values: Values, version: bigint, key: string): void {
    this.tracked.set({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false })
    this.form.reset(values)
  }
}

/** The parts of a Signal Forms form an EditBaseline drives. */
export type SignalFormLike<Values> = () => { submitting: () => boolean; reset: (value?: Values) => void }

/** An EditBaseline over a Signal Forms model and its writable values. */
export function signalFormBaseline<Values>(
  values: { (): Values; set: (value: Values) => void },
  model: SignalFormLike<Values>,
): EditBaseline<Values> {
  return new EditBaseline<Values>({
    values: () => values(),
    submitting: () => model().submitting(),
    reset: (next) => {
      values.set(next)
      model().reset(next)
    },
  })
}
