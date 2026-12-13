import { useForm } from '@tanstack/react-form'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { describe, expect, it } from 'vite-plus/test'
import { type EditBaseline, useEditBaseline } from './edit-baseline'

let latest: EditBaseline | undefined
let submitted: Array<{ name: string; expectedVersion: bigint }> = []

function Editor({ name, version, onSave }: { name: string; version: bigint; onSave?: () => Promise<void> }) {
  const saved = { name }
  const form = useForm({
    defaultValues: saved,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: async ({ value, meta }) => {
      submitted.push({ name: value.name, expectedVersion: meta.expectedVersion })
      await onSave?.()
    },
  })
  const baseline = useEditBaseline(form, saved, version)
  useEffect(() => {
    latest = baseline
  })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
    >
      <form.Field name="name">
        {(field) => <input aria-label="name" value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />}
      </form.Field>
      <button type="submit">save</button>
    </form>
  )
}

const input = () => screen.getByLabelText<HTMLInputElement>('name')
const save = () => fireEvent.click(screen.getByRole('button', { name: 'save' }))

describe('useEditBaseline (D6)', () => {
  it('keeps edits when only the version changes and saves with the new version', async () => {
    submitted = []
    const view = render(<Editor name="EK43" version={1n} />)
    fireEvent.change(input(), { target: { value: 'EK43 edited' } })
    view.rerender(<Editor name="EK43" version={2n} />)
    expect(input().value).toBe('EK43 edited')
    expect(latest?.changedElsewhere).toBe(false)
    await act(async () => save())
    expect(submitted).toEqual([{ name: 'EK43 edited', expectedVersion: 2n }])
  })

  it('adopts new saved values when there are no edits', async () => {
    const view = render(<Editor name="EK43" version={1n} />)
    view.rerender(<Editor name="Linea" version={2n} />)
    await act(async () => {})
    expect(input().value).toBe('Linea')
    expect(latest?.version).toBe(2n)
  })

  it('keeps edits but the old version when the field changed elsewhere, until discarded', async () => {
    submitted = []
    const view = render(<Editor name="EK43" version={1n} />)
    fireEvent.change(input(), { target: { value: 'Mine' } })
    view.rerender(<Editor name="Theirs" version={2n} />)
    expect(input().value).toBe('Mine')
    expect(latest?.changedElsewhere).toBe(true)
    await act(async () => save())
    // The server refuses version 1 as a conflict instead of losing "Theirs".
    expect(submitted).toEqual([{ name: 'Mine', expectedVersion: 1n }])

    await act(async () => latest?.discard())
    expect(input().value).toBe('Theirs')
    expect(latest?.changedElsewhere).toBe(false)
    expect(latest?.version).toBe(2n)
  })

  it('adopts the values stored by its own save, even when normalized', async () => {
    let view: ReturnType<typeof render> | undefined
    // The save stores the trimmed value while the submit is still running.
    const onSave = async () => view?.rerender(<Editor name="Trimmed" version={2n} onSave={onSave} />)
    view = render(<Editor name="Original" version={1n} onSave={onSave} />)
    fireEvent.change(input(), { target: { value: '  Trimmed  ' } })
    await act(async () => save())
    expect(latest?.changedElsewhere).toBe(false)
    expect(latest?.version).toBe(2n)
    expect(input().value).toBe('Trimmed')
  })
})
