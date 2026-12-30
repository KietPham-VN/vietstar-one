import { signal } from '@angular/core'
import { describe, expect, it } from 'vitest'
import { EditBaseline } from './edit-baseline'

// Ported from 213da57:apps/web/src/lib/edit-baseline.test.tsx (useEditBaseline → EditBaseline):
// the form is a signal, `sync` stands in for a re-render with new saved values.

function editor(name: string, version: bigint) {
  const values = signal({ name })
  const submitting = signal(false)
  const submitted: { name: string; expectedVersion: bigint }[] = []
  const baseline = new EditBaseline<{ name: string }>({
    values,
    submitting,
    reset: (next) => {
      values.set(next)
    },
  })
  baseline.sync({ name }, version)
  const save = (onSave?: () => void): Promise<void> => {
    submitting.set(true)
    submitted.push({ name: values().name, expectedVersion: baseline.version() })
    onSave?.()
    submitting.set(false)
    return Promise.resolve()
  }
  return {
    values,
    baseline,
    submitted,
    save,
    type: (text: string) => {
      values.set({ name: text })
    },
  }
}

describe('EditBaseline (D6)', () => {
  it('keeps edits when only the version changes and saves with the new version', async () => {
    const view = editor('EK43', 1n)
    view.type('EK43 edited')
    view.baseline.sync({ name: 'EK43' }, 2n)
    expect(view.values().name).toBe('EK43 edited')
    expect(view.baseline.changedElsewhere()).toBe(false)
    await view.save()
    expect(view.submitted).toEqual([{ name: 'EK43 edited', expectedVersion: 2n }])
  })

  it('adopts new saved values when there are no edits', () => {
    const view = editor('EK43', 1n)
    view.baseline.sync({ name: 'Linea' }, 2n)
    expect(view.values().name).toBe('Linea')
    expect(view.baseline.version()).toBe(2n)
  })

  it('keeps edits but the old version when the field changed elsewhere, until discarded', async () => {
    const view = editor('EK43', 1n)
    view.type('Mine')
    view.baseline.sync({ name: 'Theirs' }, 2n)
    expect(view.values().name).toBe('Mine')
    expect(view.baseline.changedElsewhere()).toBe(true)
    await view.save()
    // The server refuses version 1 as a conflict instead of losing "Theirs".
    expect(view.submitted).toEqual([{ name: 'Mine', expectedVersion: 1n }])

    view.baseline.discard()
    expect(view.values().name).toBe('Theirs')
    expect(view.baseline.changedElsewhere()).toBe(false)
    expect(view.baseline.version()).toBe(2n)
  })

  it('adopts the values stored by its own save, even when normalized', async () => {
    const view = editor('Original', 1n)
    view.type('  Trimmed  ')
    // The save stores the trimmed value while the submit is still running.
    await view.save(() => {
      view.baseline.sync({ name: 'Trimmed' }, 2n)
    })
    expect(view.baseline.changedElsewhere()).toBe(false)
    expect(view.baseline.version()).toBe(2n)
    expect(view.values().name).toBe('Trimmed')
  })

  it('knows its own save from the answer, before the reload that arrives after the submit', async () => {
    const view = editor('Original', 1n)
    view.type('  Trimmed  ')
    await view.save(() => {
      view.baseline.saved({ name: 'Trimmed' }, 2n, { name: '  Trimmed  ' })
    })
    expect(view.values().name).toBe('Trimmed')
    view.type('Next')
    view.baseline.sync({ name: 'Trimmed' }, 2n)
    expect(view.baseline.changedElsewhere()).toBe(false)
    expect(view.baseline.version()).toBe(2n)
    expect(view.values().name).toBe('Next')

    // Somebody else's change is still one.
    view.baseline.sync({ name: 'Theirs' }, 3n)
    expect(view.baseline.changedElsewhere()).toBe(true)
    expect(view.baseline.version()).toBe(2n)
  })

  it('keeps what was typed while the save was running, based on what the save stored', async () => {
    const view = editor('Original', 1n)
    view.type('Sent')
    await view.save(() => {
      view.type('Sent, and more')
      view.baseline.saved({ name: 'Sent' }, 2n, { name: 'Sent' })
    })
    view.baseline.sync({ name: 'Sent' }, 2n)
    expect(view.values().name).toBe('Sent, and more')
    expect(view.baseline.changedElsewhere()).toBe(false)
    expect(view.baseline.version()).toBe(2n)
  })

  it('knows whether the form holds something else than its baseline', () => {
    const view = editor('Original', 1n)
    expect(view.baseline.dirty()).toBe(false)
    view.type('Mine')
    expect(view.baseline.dirty()).toBe(true)
    // Another change of the record is no change of this form; the edits stay ones.
    view.baseline.sync({ name: 'Theirs' }, 2n)
    expect(view.baseline.dirty()).toBe(true)
    view.type('Original')
    expect(view.baseline.dirty()).toBe(false)
    view.type('Mine')
    view.baseline.saved({ name: 'Mine' }, 3n, { name: 'Mine' })
    expect(view.baseline.dirty()).toBe(false)
  })
})
