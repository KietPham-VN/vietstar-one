import { type EnvironmentProviders, makeEnvironmentProviders } from '@angular/core'
import {
  CaretDownOutline,
  CaretUpOutline,
  CheckCircleFill,
  CheckCircleOutline,
  CheckOutline,
  CloseCircleFill,
  CloseCircleOutline,
  CloseOutline,
  DownOutline,
  EllipsisOutline,
  ExclamationCircleFill,
  ExclamationCircleOutline,
  InfoCircleFill,
  InfoCircleOutline,
  LoadingOutline,
  SearchOutline,
} from '@ant-design/icons-angular/icons'
import { provideNzConfig } from 'ng-zorro-antd/core/config'
import { provideNzWave } from 'ng-zorro-antd/core/wave'
import { provideNzI18n, vi_VN } from 'ng-zorro-antd/i18n'
import { provideNzIcons } from 'ng-zorro-antd/icon'

/**
 * NG-ZORRO in Vietnamese, with only the icons its own components draw
 * (select arrows, alert and modal icons, spinners), bundled statically so
 * nothing is fetched from a CDN. The application's own icons are Lucide.
 */
export function provideZorro(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideNzI18n(vi_VN),
    provideNzIcons([
      CaretDownOutline,
      CaretUpOutline,
      CheckCircleFill,
      CheckCircleOutline,
      CheckOutline,
      CloseCircleFill,
      CloseCircleOutline,
      CloseOutline,
      DownOutline,
      EllipsisOutline,
      ExclamationCircleFill,
      ExclamationCircleOutline,
      InfoCircleFill,
      InfoCircleOutline,
      LoadingOutline,
      SearchOutline,
    ]),
    // Motion stays short and mechanical (DESIGN.md): no click wave on buttons.
    provideNzWave({ disabled: true }),
    provideNzConfig({
      modal: { nzMaskClosable: false },
      message: { nzDuration: 4000, nzMaxStack: 3 },
    }),
  ])
}
