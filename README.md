# TrustVault

**TrustVault** is a production-ready, zero-trust confidential document sharing platform with real-time access revocation, a tamper-evident SHA-256 hash-chained audit ledger, persistent personal/system tasks and notifications, and signature-verified subscription billing.

Every document is private by default and never reachable via a public URL. All access is mediated by the backend API after a fresh PostgreSQL authorization check on every request.

---

## Architecture

```
+-----------------------------------+        HTTPS + HttpOnly Cookie + CSRF
|   React + Vite + Tailwind (SPA)   | ---------------------------------------+
|   Vercel (apps/web)               | <----- SSE (/api/events) --------------+
+-----------------------------------+                                        |
                                                                             v
+-----------------------------------+        @aws-sdk/client-s3     +-------------------+
|   Private S3-Compatible Bucket    | <---------------------------- | Express + TS API  |
|   (AWS S3 / R2 / Supabase / S3rver|                               | Render (apps/api) |
|   Block All Public Access = ON)   |                               +-------------------+
+-----------------------------------+                                        |
                                                                             | Prisma ORM
+-----------------------------------+        HMAC-SHA256 Webhook            v
|   Razorpay Checkout & Webhooks    | ----------------------------> +-------------------+
+-----------------------------------+                               | PostgreSQL 18     |
                                                                    | - trustvault_app  |
                                                                    |   (INSERT/SELECT  |
                                                                    |    only on Audit) |
                                                                    | - Immutability    |
                                                                    |   triggers        |
                                                                    +-------------------+
```

---

## Technology Stack

- **Frontend (`apps/web`)**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, TanStack Query, React Hook Form + Zod, Axios, Lucide icons.
- **Backend (`apps/api`)**: Node.js, Express, TypeScript, Zod, Helmet, `express-rate-limit`, `multer`, `adm-zip`, `pino`, `@aws-sdk/client-s3`.
- **Database**: PostgreSQL 18 + Prisma ORM (`apps/api/prisma/schema.prisma`, committed migrations in `apps/api/prisma/migrations/`).
- **Auth & Sessions**: `bcryptjs` (12 rounds), opaque 256-bit tokens hashed with SHA-256 in PostgreSQL `Session`, `HttpOnly` + `SameSite` + `Secure` cookies, idle (2h) and absolute (7d) expiration, session rotation on login/password change, synchronizer `X-CSRF-Token`.
- **Storage**: Private S3-compatible object storage (AWS S3, Cloudflare R2, Supabase Storage, MinIO, or `s3rver` for local dev).
- **Payments**: Razorpay Orders + Checkout + HMAC-SHA256 webhook verification (with a non-production `local_sandbox` mode for local end-to-end testing).
- **Realtime**: Server-Sent Events (`/api/events`) for live notifications, share updates, revocation UI sync, and task updates (never used as an authorization boundary).

---

## Repository Structure

```
.
├── apps/
│   ├── api/
│   │   ├── prisma/
│   │   │   ├── schema.prisma
│   │   │   ├── migrations/
│   │   │   └── seed.ts
│   │   ├── scripts/
│   │   │   ├── setup-db-role.ts
│   │   │   └── start-local-s3.ts
│   │   ├── src/
│   │   │   ├── config/env.ts
│   │   │   ├── db/prisma.ts
│   │   │   ├── lib/{crypto,errors,logger,magicBytes}.ts
│   │   │   ├── middleware/{auth,csrf,errorHandler,rateLimit}.ts
│   │   │   ├── routes/{admin,audit,auth,documents,payments,shares,workspace}.ts
│   │   │   ├── services/{audit,authorization,entitlements,notifications,realtime,storage}.ts
│   │   │   ├── app.ts
│   │   │   └── index.ts
│   │   └── tests/security.test.ts
│   └── web/
│       ├── src/
│       │   ├── components/{AppShell,ui}.tsx
│       │   ├── context/{AuthContext,ToastContext}.tsx
│       │   ├── lib/api.ts
│       │   └── pages/
│       └── vercel.json
├── e2e/trustvault.spec.ts
├── playwright.config.ts
├── render.yaml
├── .env.example
├── README.md
├── THREATS.md
└── PROMPTS.md
```

---

## Local Development Setup

### 1. Prerequisites
- Node.js 20+ (verified with Node v24.18.1)
- PostgreSQL 18 running locally

### 2. Install Dependencies
```bash
npm install
npm run db:generate --workspace=@trustvault/api
```

### 3. Configure Environment Variables
Copy `.env.example` to `apps/api/.env` and `apps/web/.env` (never commit `.env` files):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Restricted application role (`trustvault_app`) connection string |
| `MIGRATE_DATABASE_URL` | Migrator / superuser connection string for `prisma migrate deploy` |
| `SESSION_SECRET` | 64-char hex secret for session cryptography |
| `AUDIT_EXTERNAL_ANCHOR_SECRET` | 64-char hex secret for HMAC-signed `AuditAnchor` snapshots |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Private S3-compatible storage credentials |
| `PAYMENT_MODE` | `razorpay` (required in production) or `local_sandbox` (dev/test only) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay credentials and webhook HMAC secret |
| `APP_ORIGIN` | Allowed CORS origin(s), e.g. `http://localhost:5173` |
| `TRUST_PROXY` | Set `true` behind Render/reverse proxy HTTPS termination |

### 4. Database Migrations, Restricted Role & Seed
```bash
DATABASE_URL="$MIGRATE_DATABASE_URL" npx --workspace=@trustvault/api prisma migrate deploy
npx --workspace=@trustvault/api tsx scripts/setup-db-role.ts
npx --workspace=@trustvault/api tsx prisma/seed.ts
```

### 5. Run Local S3, API & Frontend
```bash
# Terminal 1: Private local S3-compatible bucket
npx --workspace=@trustvault/api tsx scripts/start-local-s3.ts

# Terminal 2: API + Vite frontend
npm run dev
```

---

## Testing

### Security & Integration Suite (23 Mandatory Checks)
Runs Vitest + Supertest against a real PostgreSQL test database (`trustvault_test` using restricted role `trustvault_app`) and a real `S3rver` bucket:
```bash
npm test --workspace=@trustvault/api
```

### End-to-End Browser Tests (Playwright)
Covers two independent user contexts (Alice & Bob), registration, persistent tasks across reload, document upload, VIEW share enforcement, instant revocation, audit chain verification, and sandbox checkout:
```bash
npm run test:e2e
```

---

## Security Architecture & Explicit Boundaries

### Revocation Boundary (Explicit Policy)
1. **Immediate denial on new requests**: When an owner revokes a share (`DELETE /api/documents/:id/share/:userId`), PostgreSQL marks `DocumentShare.status = 'REVOKED'` and appends a `REVOKE` audit event in the same transaction. Every subsequent metadata, preview (`/view`), or download (`/download`) request queries PostgreSQL freshly and fails immediately with `404`.
2. **Live UI eviction**: Online recipients receive an SSE `share:revoked` event and their "Shared With Me" list refreshes immediately.
3. **Already-delivered bytes**: Bytes already transmitted to a recipient's browser cache, memory, or local disk before revocation cannot be remotely deleted once delivered. Responses carry `Cache-Control: no-store, private` to discourage caching.
4. **In-flight streams**: Authorization is checked at request start before opening the S3 stream. An in-flight stream initiated before revocation finishes or aborts if the socket closes; no new range/retry requests succeed after revocation.

### Tamper-Evident Audit Chain & Trust Assumptions
- Each `AuditLog` row computes `currentHash = SHA-256(previousHash + canonicalizeJson(fields))` under a PostgreSQL `pg_advisory_xact_lock` inside the same database transaction as the business action.
- The application connects using `trustvault_app`, which has only `SELECT` and `INSERT` privileges on `"AuditLog"`, backed by `BEFORE UPDATE OR DELETE` PostgreSQL triggers.
- `GET /api/audit/verify` recomputes the entire chain from genesis and reports the exact first broken index and reason (`MODIFIED`, `DELETED`, or `REORDERED`).
- **Honest trust assumption**: Hash chaining in PostgreSQL detects tampering by application bugs, compromised app credentials, or naive row edits, **but a malicious database administrator with OS/superuser access can disable triggers and rewrite the entire chain from genesis**. To mitigate this, TrustVault provides HMAC-signed chain snapshots (`AuditAnchor` via `POST /api/audit/anchor`) and recommends periodically publishing the latest `(sequence, headHash, signatureHmac)` externally (e.g., to an immutable external log or WORM bucket).

### Optional Antivirus Hook
`scanBufferForMalware()` in `apps/api/src/services/storage.ts` provides a pre-persistence hook right after magic-byte inspection so ClamAV (`clamdscan`) or cloud malware scanning can be wired in without altering route handlers.

---

## API Reference

- **Auth**: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Documents**: `POST /api/documents`, `GET /api/documents/owned`, `GET /api/documents/shared`, `GET /api/documents/:id`, `GET /api/documents/:id/view`, `GET /api/documents/:id/download`, `DELETE /api/documents/:id`
- **Sharing**: `POST /api/documents/:id/share`, `GET /api/documents/:id/shares`, `GET /api/shares/outgoing`, `DELETE /api/documents/:id/share/:userId`
- **Audit**: `GET /api/audit`, `GET /api/audit/documents/:documentId`, `GET /api/audit/verify`, `POST /api/audit/anchor`
- **Payments & Plans**: `GET /api/plans`, `POST /api/payments/checkout`, `POST /api/payments/webhook`, `GET /api/payments/order/:orderId`, `GET /api/payments/history`, `GET /api/subscriptions/current`, `POST /api/subscriptions/cancel`
- **Workspace & Admin**: `GET/PATCH /api/profile`, `POST /api/profile/password`, `GET /api/sessions`, `DELETE /api/sessions/:id`, `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`, `GET/POST/PATCH/DELETE /api/tasks`, `GET /api/dashboard/stats`, `PATCH /api/onboarding`, `GET /api/users/search`, `GET /api/events`, `GET /api/admin/overview`, `GET /api/admin/users`, `GET /api/admin/audit`, `GET /health`

---

## Deployment (Vercel + Render)

1. **Managed PostgreSQL**: Provision managed PostgreSQL, run `prisma migrate deploy` using `MIGRATE_DATABASE_URL`, run `setup-db-role.ts` (if superuser/role creation is supported) or ensure `DATABASE_URL` connects with least-privilege permissions, and run `prisma/seed.ts` once with a strong `SEED_ADMIN_PASSWORD`.
2. **Private Object Storage**: Create a private AWS S3 / Cloudflare R2 / Supabase Storage bucket with **Block all public access** enabled. Set `S3_*` environment variables on Render.
3. **Backend (Render)**: Deploy using `render.yaml`. Set `NODE_ENV=production`, `TRUST_PROXY=true`, `PAYMENT_MODE=razorpay`, `APP_ORIGIN=https://<your-vercel-domain>`, and real Razorpay secrets. Register `https://<your-render-domain>/api/payments/webhook` in the Razorpay dashboard for `payment.captured`, `payment.failed`, and `order.paid`.
4. **Frontend (Vercel)**: Deploy `apps/web` (uses `apps/web/vercel.json` SPA rewrites) with `VITE_API_URL=https://<your-render-domain>`.
5. **Cross-site cookies**: In production when `APP_ORIGIN` is an HTTPS non-localhost origin, `getCookieOptions()` sets `HttpOnly`, `Secure`, `SameSite=None` automatically so cross-domain Vercel → Render authenticated requests work reliably in incognito browsers and across devices.
