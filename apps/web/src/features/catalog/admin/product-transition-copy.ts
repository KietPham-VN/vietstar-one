export const PRODUCT_TRANSITIONS = {
  publish: {
    label: 'Hiển thị lên website',
    title: 'Hiển thị sản phẩm lên website?',
    description: (name: string) => `Mọi khách truy cập sẽ thấy “${name}” trong danh mục sản phẩm.`,
  },
  unpublish: {
    label: 'Ngừng hiển thị',
    title: 'Ngừng hiển thị sản phẩm?',
    description: (name: string) => `“${name}” sẽ bị gỡ khỏi website và trở về bản nháp.`,
  },
  archive: {
    label: 'Lưu trữ',
    title: 'Lưu trữ sản phẩm?',
    description: (name: string) => `“${name}” sẽ bị gỡ khỏi website và không thể chỉnh sửa cho đến khi được khôi phục.`,
  },
  restore: {
    label: 'Khôi phục',
    title: 'Khôi phục sản phẩm?',
    description: (name: string) => `“${name}” sẽ trở về bản nháp để có thể chỉnh sửa.`,
  },
} as const
