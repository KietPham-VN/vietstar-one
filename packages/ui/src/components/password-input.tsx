import { Eye, EyeOff } from 'lucide-react'
import { type ComponentProps, useState } from 'react'
import { cn } from '../lib/cn'
import { controlClasses } from './input'

/** Password field with a show/hide toggle; the toggle is a real button announced with its state. */
export function PasswordInput({
  className,
  labels,
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { labels: { show: string; hide: string } }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative">
      <input type={visible ? 'text' : 'password'} className={cn(controlClasses, 'pr-10', className)} {...props} />
      <button
        type="button"
        aria-label={visible ? labels.hide : labels.show}
        aria-pressed={visible}
        onClick={() => setVisible((value) => !value)}
        className="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center rounded-r-sm text-faint hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
      </button>
    </div>
  )
}
