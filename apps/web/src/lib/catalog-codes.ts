// URL and translation codes for the catalog enums, as plain tuples: the
// router (entry chunk) validates search parameters with them without
// loading the generated protobuf modules. lib/catalog.ts maps each code to
// its enum value and a test checks that every enum value has one.

export const CATEGORY_KEYS = ['espresso_machine', 'grinder', 'brewer', 'water_treatment', 'accessory', 'spare_part'] as const
export type CategoryCode = (typeof CATEGORY_KEYS)[number]

export const CONDITION_KEYS = ['new', 'refurbished', 'used'] as const
export type ConditionCode = (typeof CONDITION_KEYS)[number]

export const STATUS_KEYS = ['draft', 'published', 'archived'] as const
export type StatusCode = (typeof STATUS_KEYS)[number]
