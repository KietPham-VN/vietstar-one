-- Photographs get their own permission, catalog.photos.manage, split from
-- catalog.products.update. Forward-only. Everyone who could manage
-- photographs before keeps that ability: the permission is granted to every
-- role holding catalog.products.update and alongside every live direct grant
-- of it, with the same scope and expiry. The server's permission sync
-- (startup) keeps the description current and the administrator role whole.
INSERT INTO identity_permissions (code, description, created_at)
VALUES (
    'catalog.photos.manage',
    'Upload, describe, reorder and delete product photographs; published products also need catalog.products.publish',
    clock_timestamp()
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity_role_permissions (role_id, permission_code)
SELECT role_id, 'catalog.photos.manage'
FROM identity_role_permissions
WHERE permission_code = 'catalog.products.update'
ON CONFLICT DO NOTHING;

INSERT INTO identity_permission_grants (
    id, user_id, permission_code, scope_kind, scope_type, scope_id, granted_by, granted_at, expires_at
)
SELECT gen_random_uuid(), user_id, 'catalog.photos.manage', scope_kind, scope_type, scope_id,
       granted_by, clock_timestamp(), expires_at
FROM identity_permission_grants
WHERE permission_code = 'catalog.products.update'
  AND revoked_at IS NULL
  AND (expires_at IS NULL OR expires_at > clock_timestamp())
ON CONFLICT DO NOTHING;
