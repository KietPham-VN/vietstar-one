import { ChangeDetectionStrategy, Component } from '@angular/core'
import { RouterLink } from '@angular/router'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { PageHeader } from '../../shared/ui/page-header'

/** A wrong address opened by somebody signed in: the shell and its menu stay around it. */
@Component({
  selector: 'vs-unknown-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzButtonModule, PageHeader],
  template: `
    <vs-page-header
      title="Không tìm thấy trang"
      description="Địa chỉ này không đúng hoặc trang đã được chuyển đi. Chọn một mục trong menu."
    />
    <a nz-button nzType="primary" routerLink="/dashboard">Về trang tổng quan</a>
  `,
})
export class UnknownPage {}
