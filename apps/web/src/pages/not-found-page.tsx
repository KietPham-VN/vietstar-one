import type { JSX } from 'react'
import { Link } from '@tanstack/react-router'
import { buttonClasses, EmptyState } from '@vietstar/ui'

export function NotFoundPage(): JSX.Element {
  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-8">
      <EmptyState
        title={<span className="text-headline-md">Không tìm thấy trang</span>}
        description="Trang bạn tìm không tồn tại hoặc đã bị di chuyển."
        action={
          <Link to="/" className={buttonClasses('secondary', 'sm')}>
            Trang chủ
          </Link>
        }
      />
    </main>
  )
}
