import { render, screen } from '@testing-library/react'
import { Input, NativeSelect } from '@vietstar/ui'
import { describe, expect, it } from 'vite-plus/test'

function classesOf(element: HTMLElement) {
  return [...element.classList]
}

// The chevron itself (theme.css `select-chevron`, one per theme) is checked
// in a real browser by e2e/website-first-paint.spec.ts.
describe('NativeSelect styling', () => {
  it('keeps the surface background and the chevron, also with size overrides', () => {
    for (const className of [undefined, 'h-8 w-auto', 'font-mono']) {
      const { unmount } = render(
        <NativeSelect aria-label="Giao diện" className={className}>
          <option>Sáng</option>
        </NativeSelect>,
      )
      const classes = classesOf(screen.getByRole('combobox', { name: 'Giao diện' }))
      expect(classes).toEqual(expect.arrayContaining(['bg-surface', 'select-chevron', 'appearance-none', 'pr-8']))
      unmount()
    }
  })

  it('has only well-formed class names', () => {
    // An arbitrary value with spaces splits into fragments such as
    // "viewBox='0" that match no rule (the chevron never rendered).
    render(
      <NativeSelect aria-label="Giao diện">
        <option>Sáng</option>
      </NativeSelect>,
    )
    for (const name of classesOf(screen.getByRole('combobox'))) {
      expect(name, name).toMatch(/^[\w:/.\-[\]%()]+$/)
      expect(name.split('[').length, name).toBe(name.split(']').length)
    }
  })

  it('is not styled as read-only, which every select matches', () => {
    render(
      <NativeSelect aria-label="Giao diện">
        <option>Sáng</option>
      </NativeSelect>,
    )
    expect(classesOf(screen.getByRole('combobox'))).not.toContain('read-only:bg-surface-subtle')
  })

  it('leaves the read-only style on text fields', () => {
    render(<Input aria-label="Mã" readOnly />)
    expect(classesOf(screen.getByRole('textbox', { name: 'Mã' }))).toContain('read-only:bg-surface-subtle')
  })
})
