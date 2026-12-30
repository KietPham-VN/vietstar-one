import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it } from 'vitest'
import { ConfirmDialog, ConfirmTarget } from './confirm-dialog'

// Ported from 213da57:apps/web/src/components/mutation-confirm-dialog.test.tsx. The
// dialog renders into the CDK overlay container, outside the host element.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    <vs-confirm-dialog
      [open]="true"
      title="Remove"
      description="Remove it?"
      confirmLabel="Remove now"
      [destructive]="true"
      [error]="error()"
      (confirm)="confirmed = confirmed + 1"
      (closed)="error.set(undefined); closed = closed + 1"
    />
  `,
})
class Host {
  readonly error = signal<unknown>(undefined)
  confirmed = 0
  closed = 0
}

/** A page that removes the dialog with @if once its command succeeded (branch settings, product status). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    @if (shown()) {
      <vs-confirm-dialog [open]="true" title="Deactivate" description="Deactivate it?" confirmLabel="Deactivate" [pending]="true" />
    }
  `,
})
class RemovingHost {
  readonly shown = signal(true)
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (candidate) => candidate.textContent.trim() === name,
  )
  if (!found) throw new Error(`no button ${name}`)
  return found
}

async function render(error?: unknown) {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  const fixture = TestBed.createComponent(Host)
  fixture.componentInstance.error.set(error)
  await fixture.whenStable()
  return fixture
}

describe('ConfirmDialog', () => {
  it('shows the mutation error and resets it when dismissed', async () => {
    const fixture = await render(new ConnectError('denied', Code.PermissionDenied))
    const host = fixture.componentInstance

    expect(document.querySelector('[role="alertdialog"] [role="alert"]')).not.toBeNull()
    button('Remove now').click()
    await fixture.whenStable()
    expect(host.confirmed).toBe(1)
    expect(host.closed).toBe(0)

    button('Hủy').click()
    await fixture.whenStable()
    expect(host.closed).toBe(1)
    expect(host.error()).toBeUndefined()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('shows no error before the mutation fails', async () => {
    await render()
    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.querySelector('[role="alert"]')).toBeNull()
    TestBed.resetTestingModule()
  })

  it("tells its page when the browser's Back closes it", async () => {
    const fixture = await render()
    window.dispatchEvent(new PopStateEvent('popstate'))
    await fixture.whenStable()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(fixture.componentInstance.closed).toBe(1)
    TestBed.resetTestingModule()
  })
})

describe('ConfirmDialog removed by its page', () => {
  it('closes its dialog when it is destroyed', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
    const fixture = TestBed.createComponent(RemovingHost)
    await fixture.whenStable()
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()

    fixture.componentInstance.shown.set(false)
    await fixture.whenStable()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    TestBed.resetTestingModule()
  })
})

describe('ConfirmTarget', () => {
  it('holds the target until closed, with stable callbacks', () => {
    const confirm = new ConfirmTarget<{ id: string }>()
    const { open, close } = confirm
    expect(confirm.target()).toBeNull()

    open({ id: 'a' })
    expect(confirm.target()).toEqual({ id: 'a' })
    expect(confirm.isOpen()).toBe(true)
    expect(confirm.open).toBe(open)

    close()
    expect(confirm.target()).toBeNull()
    expect(confirm.close).toBe(close)
  })
})
