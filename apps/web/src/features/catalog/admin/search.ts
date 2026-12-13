// Search parameters of the product editor, shared by the router and the page.
// Dependency-free so the router (entry chunk) can import it.

export const PRODUCT_EDITOR_TABS = ['details', 'photos', 'preview'] as const
export type ProductEditorTab = (typeof PRODUCT_EDITOR_TABS)[number]
