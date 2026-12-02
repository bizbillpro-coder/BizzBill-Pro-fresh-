# BizBill Pro Security Specification & Threat Model

## 1. Core Data Invariants
1. **Strict Multi-Tenant Isolation**: Every business record (`products`, `invoices`, `purchases`, `customers`, `suppliers`, `expenses`, `stockMovements`, `auditLogs`, `staff`) lives under `/tenants/{tenantId}/...`. Access requires verifying parent `/tenants/{tenantId}.ownerId == request.auth.uid`, active staff membership under `/tenants/{tenantId}/staff/{uid}`, or verified Super Admin privilege.
2. **Verified Email Identity**: Standard write operations require `request.auth != null && request.auth.token.email_verified == true`. Bootstrapped Super Admin (`bchiranth90@gmail.com`) MUST verify `email_verified == true`.
3. **Immutability**: `ownerId`, `tenantId`, and `createdAt` cannot be modified after creation. Cancelled invoices are terminal (`status == 'cancelled'`) unless overridden by Super Admin.
4. **Immutable Audit & Stock Trails**: `auditLogs` and `stockMovements` are append-only (`update` and `delete` denied for non-admins).
5. **PII Isolation**: `/userDirectory/{uid}` and `/admins/{uid}` are strictly restricted to the owning user or Super Admin — never blanket-readable.
6. **Subscription Integrity**: Shop owners cannot self-modify `planType`, `planStatus`, `monthlyFee`, `subscriptionEndsAt`, or `features` — only Super Admin can change subscription entitlements.

## 2. "Dirty Dozen" Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Cross-Tenant Product Read**: Tenant B user calls `get(/tenants/tenantA/products/prod1)`.
2. **Cross-Tenant Invoice Injection**: Tenant B user attempts `create(/tenants/tenantA/invoices/inv999)`.
3. **Self-Promoted Super Admin**: Shop owner attempts `create(/admins/{myUid})`.
4. **Self-Extended Subscription**: Shop owner attempts `update(/tenants/{myTenantId})` changing `planStatus` or `subscriptionEndsAt`.
5. **Shadow Field Injection**: Client creates product with unexpected ghost field `isFreeForever: true`.
6. **Unverified Admin Email Spoof**: Request with `email == 'bchiranth90@gmail.com'` and `email_verified == false`.
7. **Owner Hijack on Update**: Tenant owner attempts `update(/tenants/{id})` changing `ownerId` to another UID.
8. **ID Poisoning**: Creating document with 200-char invalid ID containing spaces/slashes.
9. **Audit Log Tampering**: Cashier attempts `delete` or `update` on `/tenants/{id}/auditLogs/{logId}`.
10. **Cancelled Invoice Resurrection**: Cashier attempts `update` on an invoice whose existing `status == 'cancelled'`.
11. **Oversized String Resource Exhaustion**: Creating product with 50,000-character `name`.
12. **Blanket User Directory Scraping**: Authenticated user executes `list(/userDirectory)`.
