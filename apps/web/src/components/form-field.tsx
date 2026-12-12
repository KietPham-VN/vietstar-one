import { FormField as UiFormField } from '@vietstar/ui'
import type { ReactNode } from 'react'
import { fieldErrorMessages } from '../lib/form'

export interface FormFieldProps {
  id: string
  label: ReactNode
  required?: boolean
  hint?: ReactNode
  /** A TanStack Form field's error list. */
  errors?: ReadonlyArray<unknown>
  labelAside?: ReactNode
  className?: string
  children: ReactNode
}

/**
 * Label, control, hint and validation messages for one form control. The
 * control receives aria-invalid / aria-describedby automatically.
 */
export function FormField({ errors = [], ...props }: FormFieldProps) {
  return <UiFormField errors={fieldErrorMessages(errors)} {...props} />
}
