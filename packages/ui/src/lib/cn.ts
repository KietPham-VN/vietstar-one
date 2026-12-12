import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Teach tailwind-merge the design-system type scale so `text-body-sm` and a
// color utility like `text-muted` do not override each other.
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'headline-lg',
            'headline-md',
            'headline-sm',
            'body-md',
            'body-sm',
            'label-lg',
            'label-md',
            'label-sm',
            'mono-sm',
          ],
        },
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs))
}
