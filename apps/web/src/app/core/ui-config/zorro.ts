import { type EnvironmentProviders, makeEnvironmentProviders } from '@angular/core'
import {
  CalendarOutline,
  CaretDownOutline,
  CaretUpOutline,
  CheckCircleFill,
  CheckCircleOutline,
  CheckOutline,
  ClockCircleOutline,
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
import { vi } from 'date-fns/locale/vi'
import { provideNzConfig } from 'ng-zorro-antd/core/config'
import { provideNzDateFnsAdapter } from 'ng-zorro-antd/core/time'
import { provideNzWave } from 'ng-zorro-antd/core/wave'
import { NzI18nService, provideNzI18n, vi_VN } from 'ng-zorro-antd/i18n'
import { provideNzIcons } from 'ng-zorro-antd/icon'

/**
 * NG-ZORRO in Vietnamese, with only the icons its own components draw
 * (select arrows, the date and time pickers' calendar and clock, alert and message icons, spinners), bundled statically so
 * nothing is fetched from a CDN. The application's own icons are Lucide.
 */
export function provideZorro(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideNzI18n(vi_VN),
    // The service is root-provided, where it would not see the locale given here (the staff routes' injector) and
    // fall back to Chinese: the date picker's placeholder, year and "today" come from it.
    NzI18nService,
    // date-fns names the months and weekdays and parses a typed `dd/mm/yyyy` in the date picker.
    provideNzDateFnsAdapter({ locale: vi }),
    provideNzIcons([
      CalendarOutline,
      CaretDownOutline,
      CaretUpOutline,
      CheckCircleFill,
      CheckCircleOutline,
      CheckOutline,
      ClockCircleOutline,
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
      message: { nzDuration: 4000, nzMaxStack: 3 },
    }),
  ])
}
