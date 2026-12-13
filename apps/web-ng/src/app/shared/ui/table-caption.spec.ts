// nz-table projects its content into the rendered <table>: a <caption> gives
// the table its accessible name (the e2e specs find tables by name).
import { Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { NzTableModule } from 'ng-zorro-antd/table'
import { describe, expect, it } from 'vitest'

@Component({
  imports: [NzTableModule],
  template: `
    <nz-table #t [nzData]="rows" [nzFrontPagination]="false" [nzShowPagination]="false">
      <caption class="sr-only">
        Người dùng
      </caption>
      <thead>
        <tr>
          <th>Tên</th>
        </tr>
      </thead>
      <tbody>
        @for (row of t.data; track row) {
          <tr>
            <td>{{ row }}</td>
          </tr>
        }
      </tbody>
    </nz-table>
    <nz-table nzTemplateMode>
      <caption class="sr-only">
        Ma trận
      </caption>
      <thead>
        <tr>
          <th>Nhóm</th>
        </tr>
      </thead>
    </nz-table>
  `,
})
class Captioned {
  readonly rows = ['An', 'Bình']
}

describe('nz-table caption', () => {
  it('lands inside the rendered table element', async () => {
    const fixture = TestBed.createComponent(Captioned)
    await fixture.whenStable()
    const tables = [...(fixture.nativeElement as HTMLElement).querySelectorAll('table')]
    expect(tables.map((table) => table.querySelector(':scope > caption')?.textContent?.trim())).toEqual(['Người dùng', 'Ma trận'])
  })
})
