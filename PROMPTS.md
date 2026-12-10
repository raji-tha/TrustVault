# TrustVault Engineering & Security Prompts Log (`PROMPTS.md`)

All entries below record real architectural decisions, risks caught during implementation and testing, and verified commits in this repository.

---

## Entry 1 — Authorization Status Codes & IDOR Prevention (Authorization)
- **Date**: 2026-12-10
- **Prompt / Goal**: Implement centralized server-side document authorization (`authorizeDocumentAccess`) enforcing `OWNER`, `DOWNLOAD`, and `VIEW` permissions without leaking document existence.
- **Initial AI Suggestion**: Return `403 Forbidden` whenever a user without an active share requests `/api/documents/:id` or `/view`.
- **What Was Wrong or Risky**: Returning `403` to an unshared or revoked user confirms that the guessed document UUID exists in PostgreSQL (an existence oracle / IDOR enumeration leak).
- **What Was Changed**: Updated [authorization.ts](apps/api/src/services/authorization.ts) so callers with no relationship or a `REVOKED` / expired share receive `404 Not Found` (indistinguishable from a random UUID), while *valid active recipients* with `VIEW` attempting `DOWNLOAD` or `SHARE`/`REVOKE`/`DELETE` receive `403 Forbidden`.
- **Tests Run**: `npm test --workspace=@trustvault/api` — Tests 2, 3, 4, 5, 7, 10, 11, 12 passed (15/15).
- **Commit**: [`1810b63`](../../commit/1810b63)

---

## Entry 2 — Tamper-Evident Audit Chain Serialization & Timestamp Determinism (Audit)
- **Date**: 2026-12-10
- **Prompt / Goal**: Implement SHA-256 hash-chained `AuditLog` persistence and chain verification (`GET /api/audit/verify`) that detects modification, deletion, and reordering.
- **Initial AI Suggestion**: Read the latest `AuditLog` hash inside a regular Prisma transaction and serialize fields using `JSON.stringify(row)`.
- **What Was Wrong or Risky**:
  1. Concurrent requests reading the same `latest.currentHash` without serialization can create forked chains (two rows sharing the same `previousHash`).
  2. `JSON.stringify` does not guarantee deterministic key order after PostgreSQL `JSONB` round-trips, which would cause false-positive verification failures on `metadata`.
- **What Was Changed**: Added transaction-scoped `pg_advisory_xact_lock(987654321)` in [audit.ts](apps/api/src/services/audit.ts), wrote recursive key-sorting `canonicalizeJson()` in [crypto.ts](apps/api/src/lib/crypto.ts), and added a monotonic `sequence` column plus PostgreSQL `BEFORE UPDATE OR DELETE` trigger and restricted `trustvault_app` DB role (`SELECT` + `INSERT` only) in [20261210024400_audit_immutability](apps/api/prisma/migrations/20261210024400_audit_immutability/migration.sql).
- **Tests Run**: `npm test --workspace=@trustvault/api` — Tests 14, 15, and 16 passed (verified role blocks `UPDATE`/`DELETE`, trigger blocks superuser mutation, and `/api/audit/verify` catches `MODIFIED`, `DELETED`, and `REORDERED` with exact `firstBrokenIndex`).
- **Commit**: [`1810b63`](../../commit/1810b63)

---

## Entry 3 — Binary Magic-Byte Inspection for Office & Executable Spoofing (Upload Security)
- **Date**: 2026-12-10
- **Prompt / Goal**: Prevent attackers from uploading renamed executables (`.exe`/ELF) or arbitrary ZIP archives disguised as `.pdf`, `.png`, `.docx`, or `.xlsx`.
- **Initial AI Suggestion**: Validate `file.mimetype` from Multer and check the first 4 bytes (`PK\x03\x04`) for Office documents.
- **What Was Wrong or Risky**: Client `mimetype` headers are trivial to spoof, and checking only `PK\x03\x04` allows any ZIP file (including ZIPs containing `.exe` scripts) to pass as a `.docx` or `.xlsx`.
- **What Was Changed**: Implemented `detectAndValidateFileType()` in [magicBytes.ts](apps/api/src/lib/magicBytes.ts) to reject `MZ`/ELF/Mach-O headers up-front, verify exact `%PDF-`, PNG, and JPEG byte signatures, and inspect ZIP manifests with `adm-zip` to require `[Content_Types].xml` plus `word/document.xml` (`.docx`) or `xl/workbook.xml` (`.xlsx`). Also ensured orphan S3 cleanup if the DB transaction fails in [documents.ts](apps/api/src/routes/documents.ts).
- **Tests Run**: `npm test --workspace=@trustvault/api` — Tests 1 and 22 passed.
- **Commit**: [`1810b63`](../../commit/1810b63)

---

## Entry 4 — Raw-Body Webhook HMAC Verification & Idempotency (Payments)
- **Date**: 2026-12-10
- **Prompt / Goal**: Verify Razorpay webhooks cryptographically and ensure duplicate webhook deliveries never extend subscriptions twice or emit duplicate audit records.
- **Initial AI Suggestion**: Parse request bodies globally with `express.json()` and verify signatures by re-stringifying `req.body`.
- **What Was Wrong or Risky**: Re-serializing parsed JSON alters whitespace/key formatting and breaks HMAC verification against the provider's exact raw byte payload; missing deduplication allows replay attacks or network retries to double-process orders.
- **What Was Changed**: Mounted `POST /api/payments/webhook` with `express.raw({ type: 'application/json' })` before `express.json()` in [app.ts](apps/api/src/app.ts), verified `X-Razorpay-Signature` with `timingSafeEqualHex`, and enforced unique `WebhookEvent.providerEventId` plus `AuditLog.idempotencyKey` inside a single Prisma transaction in [payments.ts](apps/api/src/routes/payments.ts). Disallowed `local_sandbox` payment mode in `NODE_ENV=production` via Zod in [env.ts](apps/api/src/config/env.ts).
- **Tests Run**: `npm test --workspace=@trustvault/api` — Tests 17, 18, 19, and 20 passed.
- **Commit**: [`1810b63`](../../commit/1810b63)

---

## Entry 5 — Authenticated Blob Streaming & Single-Audit Preview (Frontend + API)
- **Date**: 2026-12-10
- **Prompt / Goal**: Render confidential PDF and image previews in the browser without public S3 URLs while logging exactly one `VIEW` audit event per preview open.
- **Initial AI Suggestion**: Point `<iframe src="/api/documents/:id/view">` directly at the API endpoint.
- **What Was Wrong or Risky**: Browser PDF viewers frequently issue multiple HTTP `Range` or prefetch requests for a single `<iframe src>` load, causing duplicate `VIEW` audit entries and awkward error rendering when access is revoked (`404`).
- **What Was Changed**: Updated `DocumentPreviewPage` in [DocumentDetailPages.tsx](apps/web/src/pages/DocumentDetailPages.tsx) to fetch via authenticated Axios (`responseType: 'blob'`) with a per-open `auditKey` query parameter, paired with `idempotencyKey` and initial-range filtering in [documents.ts](apps/api/src/routes/documents.ts). Added explicit `ErrorState` fallback when access is revoked.
- **Tests Run**: `npm run typecheck`, `npm run build`, and Playwright E2E suite in `e2e/trustvault.spec.ts` (1 passed).
- **Commit**: [`43363f8`](../../commit/43363f8)

---

## Entry 6 — Stripe Timestamp Replay Tolerance & Render Production Build Fix (Payments & Deployment)
- **Date**: 2026-12-10
- **Prompt / Goal**: Support Stripe Checkout in Test Mode without KYC/PAN while enforcing replay-window security and reliable Render production builds.
- **Initial AI Suggestion**: Verify only the `v1` HMAC signature on `Stripe-Signature` and run `npm ci` in `render.yaml`.
- **What Was Wrong or Risky**:
  1. Verifying `v1` without checking the `t=<unix_seconds>` timestamp allows old captured payloads to be replayed indefinitely if `WebhookEvent` retention is ever pruned.
  2. Render injects `NODE_ENV=production` during `buildCommand`, causing `npm ci` to skip `devDependencies` (`typescript`, `prisma`) and fail compilation.
- **What Was Changed**: Added 300-second timestamp tolerance in `verifyStripeSignatureHeader()` plus server-side `fetchStripeCheckoutSession()` confirmation in [payments.ts](apps/api/src/routes/payments.ts), and updated [render.yaml](render.yaml) to `npm ci --include=dev`.
- **Tests Run**: `npm test --workspace=@trustvault/api` — 15/15 passed (including stale Stripe signature `401` and valid `checkout.session.completed` activation).
- **Commits**: [`f2f1726`](../../commit/f2f1726), [`17a1579`](../../commit/17a1579)
