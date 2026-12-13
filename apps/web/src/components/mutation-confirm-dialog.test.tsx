import { Code, ConnectError } from '@connectrpc/connect'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { vi as viText } from '../i18n/vi'
import { MutationConfirmDialog } from './mutation-confirm-dialog'
import { useConfirmTarget } from './use-confirm-target'

describe('MutationConfirmDialog', () => {
  it('shows the mutation error and resets it when dismissed', () => {
    const reset = vi.fn()
    const onClose = vi.fn()
    const onConfirm = vi.fn()
    render(
      <MutationConfirmDialog
        open
        onClose={onClose}
        mutation={{ isPending: false, error: new ConnectError('denied', Code.PermissionDenied), reset }}
        title="Remove"
        description="Remove it?"
        confirmLabel="Remove now"
        destructive
        onConfirm={onConfirm}
      />,
    )

    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove now' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(reset).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: viText.common.cancel }))
    expect(reset).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows no error before the mutation fails', () => {
    render(
      <MutationConfirmDialog
        open
        onClose={() => {}}
        mutation={{ isPending: false, error: null, reset: () => {} }}
        title="Remove"
        description="Remove it?"
        confirmLabel="Remove now"
        onConfirm={() => {}}
      />,
    )
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('useConfirmTarget', () => {
  it('holds the target until closed, with stable callbacks', () => {
    const { result } = renderHook(() => useConfirmTarget<{ id: string }>())
    const { open, close } = result.current
    expect(result.current.target).toBeNull()

    act(() => open({ id: 'a' }))
    expect(result.current.target).toEqual({ id: 'a' })
    expect(result.current.open).toBe(open)

    act(() => close())
    expect(result.current.target).toBeNull()
    expect(result.current.close).toBe(close)
  })
})
