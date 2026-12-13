import { useEffect, useState } from 'react'

/** The parts of a TanStack form the baseline needs. */
export interface BaselineForm<Values> {
  state: { values: Values; isDirty: boolean; isSubmitting: boolean }
  reset: (values: Values) => void
}

export interface EditBaseline {
  /** The version to send as `expectedVersion` when saving. */
  version: bigint
  /** The edited fields changed elsewhere while this form had unsaved edits. */
  changedElsewhere: boolean
  /** Drops the unsaved edits and adopts the latest saved values. */
  discard: () => void
}

/** Stable comparison key for form values (bigint-safe). */
function keyOf(values: unknown): string {
  return JSON.stringify(values, (_, value: unknown) => (typeof value === 'bigint' ? `${value}n` : value))
}

interface Tracked {
  /** Saved values and version last seen. */
  key: string
  version: bigint
  /** Saved values and version the form's edits are based on. */
  baseKey: string
  baseVersion: bigint
  changedElsewhere: boolean
  /** Increments whenever the form must adopt the saved values. */
  resets: number
}

/**
 * Keeps a form's unsaved edits when the record it edits gets a new version
 * (audit defect D6). Previously the form was keyed by the version, so a
 * photo upload, a status change or a refetch silently discarded the edits.
 *
 * When the record changes:
 * - its edited fields are unchanged (only photos, status or other parts
 *   moved): the edits stay and saving uses the new version;
 * - this form's own save stored it (the change arrives while the submit
 *   is running), the form has no edits, or it already holds what the form
 *   holds: the form adopts the saved values;
 * - otherwise someone changed these fields elsewhere: the edits stay but the
 *   save keeps the version they were based on, so the server refuses it as
 *   a conflict instead of overwriting the other change. `changedElsewhere`
 *   lets the screen say so and offer `discard`.
 */
export function useEditBaseline<Values>(form: BaselineForm<Values>, values: Values, version: bigint): EditBaseline {
  const key = keyOf(values)
  const [tracked, setTracked] = useState<Tracked>({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false, resets: 0 })

  // Adjusts the tracked state while rendering, as React recommends for
  // state derived from changing props; the form itself is reset in an effect.
  if (key !== tracked.key || version !== tracked.version) {
    if (key === tracked.baseKey) {
      setTracked({ ...tracked, key, version, baseVersion: version })
    } else if (form.state.isSubmitting || !form.state.isDirty || key === keyOf(form.state.values)) {
      setTracked({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false, resets: tracked.resets + 1 })
    } else {
      setTracked({ ...tracked, key, version, changedElsewhere: true })
    }
  }

  const { resets } = tracked
  useEffect(() => {
    if (resets > 0) form.reset(values)
    // Only a new reset request adopts the values; later renders must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, resets])

  return {
    version: tracked.baseVersion,
    changedElsewhere: tracked.changedElsewhere,
    discard: () => setTracked({ key, version, baseKey: key, baseVersion: version, changedElsewhere: false, resets: tracked.resets + 1 }),
  }
}
