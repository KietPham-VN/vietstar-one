import type { Provider } from '@angular/core'
import { analyticsId } from '../../../analytics-tag'
import { ANALYTICS_ID } from './analytics-id'

export function provideServerAnalyticsId(): Provider {
  return { provide: ANALYTICS_ID, useFactory: () => analyticsId(process.env) }
}
