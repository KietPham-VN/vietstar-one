// Evidence for the forms decision (README): Signal Forms' [formField] drives
// NG-ZORRO's input, select and checkbox in both directions, including the
// disabled state, through their ControlValueAccessor support.
import { Component, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { disabled, form, FormField } from '@angular/forms/signals'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { describe, expect, it } from 'vitest'

@Component({
  imports: [FormField, NzInputModule, NzSelectModule, NzCheckboxModule],
  template: `
    <input nz-input id="name" [formField]="model.name" />
    <nz-select nzId="kind" [formField]="model.kind">
      <nz-option nzValue="a" nzLabel="Loại A" />
      <nz-option nzValue="b" nzLabel="Loại B" />
    </nz-select>
    <label nz-checkbox id="active" [formField]="model.active">Đang hoạt động</label>
  `,
})
class Spike {
  readonly locked = signal(false)
  readonly values = signal({ name: 'Ban đầu', kind: 'a', active: false })
  readonly model = form(this.values, (path) => {
    disabled(path.kind, { when: () => this.locked() })
  })
}

describe('Signal Forms with NG-ZORRO controls', () => {
  it('binds nz-input, nz-select and nz-checkbox both ways', async () => {
    const fixture = TestBed.createComponent(Spike)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    const input = root.querySelector<HTMLInputElement>('#name')
    const checkbox = root.querySelector<HTMLInputElement>('#active input[type="checkbox"]')
    expect(input?.value).toBe('Ban đầu')
    expect(root.querySelector('nz-select')?.textContent).toContain('Loại A')

    if (!input || !checkbox) throw new Error('controls missing')
    input.value = 'Đã sửa'
    input.dispatchEvent(new Event('input'))
    checkbox.click()
    await fixture.whenStable()
    expect(fixture.componentInstance.values()).toMatchObject({ name: 'Đã sửa', active: true })

    fixture.componentInstance.values.set({ name: 'Từ mô hình', kind: 'b', active: false })
    await fixture.whenStable()
    expect(input.value).toBe('Từ mô hình')
    expect(root.querySelector('nz-select')?.textContent).toContain('Loại B')
    expect(checkbox.checked).toBe(false)

    fixture.componentInstance.locked.set(true)
    await fixture.whenStable()
    expect(root.querySelector('nz-select')?.classList).toContain('ant-select-disabled')
  })
})
