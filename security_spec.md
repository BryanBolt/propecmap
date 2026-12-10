# Security Specification — ProspecMap

## 1. Data Invariants
1. Every document in `prospects`, `sequences`, `sendLogs`, and `workspaceSettings` belongs strictly to a single verified user (`ownerId == request.auth.uid` and `request.auth.token.email_verified == true`).
2. `ownerId` and `createdAt` are immutable once created.
3. Timestamps (`createdAt`, `updatedAt`) must match `request.time` (`serverTimestamp()`).
4. Document IDs are bounded (`1..128` chars) and restricted to `^[a-zA-Z0-9_\-]+$`.
5. All strings and arrays have strict maximum lengths (`extraEmails <= 10`, `steps <= 10`, `seoIssues <= 8`, `scoreReasons <= 8`, `products <= 10`).
6. Prospects marked `desinscrit` (opt-out) are terminally locked from automated outreach updates.
7. List queries require `resource.data.ownerId == request.auth.uid`.
8. Scoring weights in `workspaceSettings` are strictly bounded integers (`0..40`) with allowlisted map keys.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/write on `/prospects/p1` (`request.auth == null`).
2. Unverified email write (`email_verified == false`) on `/prospects/p1`.
3. Cross-tenant `get` on `/prospects/p1` owned by another UID.
4. Cross-tenant `list` without `ownerId == request.auth.uid` filter.
5. Spoofed `ownerId` during `create` (`ownerId: "victim_uid"`).
6. Shadow field injection (`isAdmin: true` or `extraField: "hack"`) rejected by `keys().hasOnly(...)`.
7. Oversized `prospectId` (200 chars) or invalid characters (`../etc`) rejected by `isValidId()`.
8. Client-forged `createdAt` timestamp not equal to `request.time`.
9. Mutating `ownerId` or `createdAt` during `update`.
10. Updating a terminally locked `desinscrit` prospect back to `en_sequence`.
11. Unbounded `extraEmails` / `seoIssues` / `scoreReasons` / `products` arrays or out-of-range `leadScore` / `seoScore` (> 100).
12. Mutating an immutable `sendLogs` entry (`allow update: if false`).
