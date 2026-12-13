// Search parameters of the user screens, shared by the router and the pages.
// Dependency-free so the router (entry chunk) can import it.

/** Status filter codes of the users list. */
export const USER_STATUS_FILTER_KEYS = ['pending', 'active', 'disabled'] as const
export type UserStatusFilter = (typeof USER_STATUS_FILTER_KEYS)[number]

export const USER_DETAIL_TABS = ['profile', 'access', 'effective'] as const
export type UserDetailTab = (typeof USER_DETAIL_TABS)[number]
