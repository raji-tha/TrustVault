import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import S3rver from 's3rver';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../src/config/env.js';
import { disconnectPrisma } from '../src/db/prisma.js';
import { hmacSha256Hex } from '../src/lib/crypto.js';
import { resetS3Client } from '../src/services/storage.js';
import { createApp } from '../src/app.js';
import { seedDatabase } from '../prisma/seed.js';

const TEST_PORT_S3 = 4599;
const TEST_BUCKET = 'trustvault-test-private';
const TEST_WEBHOOK_SECRET = 'test_webhook_secret_for_vitest_hmac_32chars';

interface ActorSession {
  agent: ReturnType<typeof request.agent>;
  userId: string;
  email: string;
  csrfToken: string;
}

function makePdfBuffer(text = 'Confidential TrustVault PDF Content'): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${text}\n%%EOF`, 'utf8');
}

describe('TrustVault Mandatory Security & Persistence Suite (Tests 1-23)', () => {
  let s3Server: S3rver;
  let s3Dir: string;
  let superPrisma: PrismaClient;
  let appPrisma: PrismaClient;
  let app: ReturnType<typeof createApp>;

  let actorA: ActorSession;
  let actorB: ActorSession;
  let actorC: ActorSession;
  let actorAdmin: ActorSession;
  let docId: string;
  let bTaskId: string;
  let bNotificationId: string;

  beforeAll(async () => {
    const testDbUrl =
      process.env.TEST_DATABASE_URL ||
      'postgresql://trustvault_app:TrustVaultAppRole2026!@127.0.0.1:5433/trustvault_test?schema=public';
    const testMigrateUrl =
      process.env.TEST_MIGRATE_DATABASE_URL ||
      'postgresql://postgres@127.0.0.1:5433/trustvault_test?schema=public';

    s3Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-test-s3-'));
    s3Server = new S3rver({
      port: TEST_PORT_S3,
      address: '127.0.0.1',
      silent: true,
      directory: s3Dir,
      configureBuckets: [{ name: TEST_BUCKET, configs: [] }],
    });
    await s3Server.run();

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = testDbUrl;
    process.env.MIGRATE_DATABASE_URL = testMigrateUrl;
    process.env.S3_ENDPOINT = `http://127.0.0.1:${TEST_PORT_S3}`;
    process.env.S3_BUCKET = TEST_BUCKET;
    process.env.S3_ACCESS_KEY_ID = 'S3RVER';
    process.env.S3_SECRET_ACCESS_KEY = 'S3RVER';
    process.env.S3_FORCE_PATH_STYLE = 'true';
    process.env.PAYMENT_MODE = 'local_sandbox';
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_stripe_secret_for_vitest_32chars';
    process.env.SESSION_SECRET = 'a'.repeat(64);
    process.env.AUDIT_EXTERNAL_ANCHOR_SECRET = 'b'.repeat(64);
    process.env.SEED_ADMIN_EMAIL = 'admin.test@trustvault.local';
    process.env.SEED_ADMIN_PASSWORD = 'AdminTest!Password2026';

    resetEnvCache();
    resetS3Client();

    superPrisma = new PrismaClient({ datasources: { db: { url: testMigrateUrl } } });
    appPrisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });

    // Clean test DB cleanly (temporarily disable audit trigger only for test suite reset)
    await superPrisma.$executeRawUnsafe(
      `ALTER TABLE "AuditLog" DISABLE TRIGGER trg_audit_log_no_update_delete`,
    );
    await superPrisma.$executeRawUnsafe(
      `TRUNCATE TABLE "AuditAnchor", "AuditLog", "DocumentShare", "Document", "Notification", "Task", "WebhookEvent", "Payment", "UserSubscription", "SubscriptionPlan", "OnboardingProgress", "Session", "User" RESTART IDENTITY CASCADE`,
    );
    await superPrisma.$executeRawUnsafe(
      `ALTER TABLE "AuditLog" ENABLE TRIGGER trg_audit_log_no_update_delete`,
    );

    await seedDatabase(superPrisma);

    app = createApp();

    // Register User A (owner), User B (recipient), User C (unauthorized), and login Admin
    const registerActor = async (name: string, email: string, password: string): Promise<ActorSession> => {
      const agent = request.agent(app);
      const res = await agent.post('/api/auth/register').send({ name, email, password });
      expect(res.status).toBe(201);
      return {
        agent,
        userId: res.body.user.id,
        email: res.body.user.email,
        csrfToken: res.body.csrfToken,
      };
    };

    actorA = await registerActor('Alice Owner', 'alice@trustvault.test', 'AlicePass!2026');
    actorB = await registerActor('Bob Viewer', 'bob@trustvault.test', 'BobPass!2026');
    actorC = await registerActor('Charlie Outsider', 'charlie@trustvault.test', 'CharliePass!2026');

    const adminAgent = request.agent(app);
    const adminLogin = await adminAgent.post('/api/auth/login').send({
      email: 'admin.test@trustvault.local',
      password: 'AdminTest!Password2026',
    });
    expect(adminLogin.status).toBe(200);
    actorAdmin = {
      agent: adminAgent,
      userId: adminLogin.body.user.id,
      email: adminLogin.body.user.email,
      csrfToken: adminLogin.body.csrfToken,
    };
  });

  afterAll(async () => {
    await disconnectPrisma();
    await appPrisma?.$disconnect();
    await superPrisma?.$disconnect();
    await s3Server?.close();
    if (s3Dir && fs.existsSync(s3Dir)) {
      fs.rmSync(s3Dir, { recursive: true, force: true });
    }
  });

  it('Test 1: A uploads a private document', async () => {
    const res = await actorA.agent
      .post('/api/documents')
      .set('X-CSRF-Token', actorA.csrfToken)
      .field('title', 'Board Resolution Q4')
      .attach('file', makePdfBuffer('Confidential Board Minutes'), {
        filename: 'board-q4.pdf',
        contentType: 'application/pdf',
      });

    expect(res.status).toBe(201);
    expect(res.body.document.title).toBe('Board Resolution Q4');
    docId = res.body.document.id;
    expect(docId).toBeTruthy();
  });

  it('Test 2 & 3: B and C cannot access A’s private document before sharing', async () => {
    for (const outsider of [actorB, actorC]) {
      const meta = await outsider.agent.get(`/api/documents/${docId}`);
      expect(meta.status).toBe(404);

      const view = await outsider.agent.get(`/api/documents/${docId}/view`);
      expect(view.status).toBe(404);

      const dl = await outsider.agent.get(`/api/documents/${docId}/download`);
      expect(dl.status).toBe(404);
    }
  });

  it('Test 4 & 5: B can view after VIEW permission, but cannot download (403)', async () => {
    const shareRes = await actorA.agent
      .post(`/api/documents/${docId}/share`)
      .set('X-CSRF-Token', actorA.csrfToken)
      .send({
        recipientEmail: actorB.email,
        permission: 'VIEW',
      });
    expect(shareRes.status).toBe(201);

    const viewRes = await actorB.agent.get(`/api/documents/${docId}/view`);
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers['x-content-type-options']).toBe('nosniff');
    expect(viewRes.headers['content-disposition']).toContain('inline');

    const dlRes = await actorB.agent.get(`/api/documents/${docId}/download`);
    expect(dlRes.status).toBe(403);
  });

  it('Test 6: B can download after permission is upgraded to DOWNLOAD', async () => {
    const upgradeRes = await actorA.agent
      .post(`/api/documents/${docId}/share`)
      .set('X-CSRF-Token', actorA.csrfToken)
      .send({
        recipientEmail: actorB.email,
        permission: 'DOWNLOAD',
      });
    expect(upgradeRes.status).toBe(200);

    const dlRes = await actorB.agent.get(`/api/documents/${docId}/download`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-disposition']).toContain('attachment');
  });

  it('Test 7: C cannot access by guessing or changing the document ID (IDOR protection)', async () => {
    const randomUuid = crypto.randomUUID();
    const res1 = await actorC.agent.get(`/api/documents/${docId}`);
    const res2 = await actorC.agent.get(`/api/documents/${randomUuid}`);
    // Both return identical 404 status so existence is never leaked
    expect(res1.status).toBe(404);
    expect(res2.status).toBe(404);
  });

  it('Test 8 & 9: B cannot share A’s document and cannot revoke permissions', async () => {
    const shareAttempt = await actorB.agent
      .post(`/api/documents/${docId}/share`)
      .set('X-CSRF-Token', actorB.csrfToken)
      .send({ recipientEmail: actorC.email, permission: 'VIEW' });
    expect(shareAttempt.status).toBe(403);

    const revokeAttempt = await actorB.agent
      .delete(`/api/documents/${docId}/share/${actorB.userId}`)
      .set('X-CSRF-Token', actorB.csrfToken);
    expect(revokeAttempt.status).toBe(403);

    const deleteAttempt = await actorB.agent
      .delete(`/api/documents/${docId}`)
      .set('X-CSRF-Token', actorB.csrfToken);
    expect(deleteAttempt.status).toBe(403);
  });

  it('Test 10, 11 & 12: A revokes B’s permission; B immediately loses access and prior links fail', async () => {
    const revokeRes = await actorA.agent
      .delete(`/api/documents/${docId}/share/${actorB.userId}`)
      .set('X-CSRF-Token', actorA.csrfToken);
    expect(revokeRes.status).toBe(200);

    const sharedList = await actorB.agent.get('/api/documents/shared');
    expect(sharedList.status).toBe(200);
    expect(sharedList.body.documents.some((d: { id: string }) => d.id === docId)).toBe(false);

    const metaAfter = await actorB.agent.get(`/api/documents/${docId}`);
    expect(metaAfter.status).toBe(404);

    const viewAfter = await actorB.agent.get(`/api/documents/${docId}/view`);
    expect(viewAfter.status).toBe(404);

    const dlAfter = await actorB.agent.get(`/api/documents/${docId}/download`);
    expect(dlAfter.status).toBe(404);
  });

  it('Test 13: Invalid, logged-out, or expired sessions and missing CSRF tokens are rejected', async () => {
    const noAuth = await request(app).get('/api/auth/me');
    expect(noAuth.status).toBe(401);

    const forgedCookie = await request(app)
      .get('/api/auth/me')
      .set('Cookie', ['tv_session=invalid_forged_token_value_1234567890']);
    expect(forgedCookie.status).toBe(401);

    // Missing CSRF on state-changing call
    const noCsrf = await actorC.agent.post('/api/tasks').send({ title: 'Should fail CSRF' });
    expect(noCsrf.status).toBe(403);

    // Expired session in PostgreSQL is rejected
    const tempAgent = request.agent(app);
    const reg = await tempAgent.post('/api/auth/register').send({
      name: 'Temp Expiry User',
      email: 'temp.expiry@trustvault.test',
      password: 'TempPassword!2026',
    });
    expect(reg.status).toBe(201);

    await superPrisma.session.updateMany({
      where: { userId: reg.body.user.id },
      data: { idleExpiresAt: new Date(Date.now() - 60_000) },
    });

    const expiredRes = await tempAgent.get('/api/auth/me');
    expect(expiredRes.status).toBe(401);

    // Logout invalidates session
    const tempAgent2 = request.agent(app);
    const login2 = await tempAgent2.post('/api/auth/login').send({
      email: 'temp.expiry@trustvault.test',
      password: 'TempPassword!2026',
    });
    expect(login2.status).toBe(200);
    const logoutRes = await tempAgent2
      .post('/api/auth/logout')
      .set('X-CSRF-Token', login2.body.csrfToken);
    expect(logoutRes.status).toBe(200);
    const afterLogout = await tempAgent2.get('/api/auth/me');
    expect(afterLogout.status).toBe(401);
  });

  it('Test 14: Audit events are written correctly, exactly once per action', async () => {
    const logs = await superPrisma.auditLog.findMany({
      where: { documentId: docId },
      orderBy: { sequence: 'asc' },
    });

    const actions = logs.map((l) => l.action);
    expect(actions).toEqual(['UPLOAD', 'SHARE', 'VIEW', 'SHARE', 'DOWNLOAD', 'REVOKE']);

    const verifyRes = await actorA.agent.get('/api/audit/verify');
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.valid).toBe(true);
  });

  it('Test 15: Audit records cannot be modified or deleted via app or restricted DB role', async () => {
    const targetLog = await superPrisma.auditLog.findFirstOrThrow({
      orderBy: { sequence: 'asc' },
    });

    // No update/delete HTTP endpoints exist
    const putAttempt = await actorAdmin.agent
      .put(`/api/audit/${targetLog.id}`)
      .set('X-CSRF-Token', actorAdmin.csrfToken)
      .send({ action: 'LOGIN' });
    expect(putAttempt.status).toBe(404);

    // Restricted application DB role cannot UPDATE or DELETE AuditLog
    await expect(
      appPrisma.$executeRawUnsafe(
        `UPDATE "AuditLog" SET "actorEmailSnapshot" = 'tampered@evil.test' WHERE id = $1`,
        targetLog.id,
      ),
    ).rejects.toThrow();

    await expect(
      appPrisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = $1`, targetLog.id),
    ).rejects.toThrow();

    // Even superuser UPDATE/DELETE is blocked by DB trigger unless explicitly disabled
    await expect(
      superPrisma.$executeRawUnsafe(
        `UPDATE "AuditLog" SET "actorEmailSnapshot" = 'tampered@evil.test' WHERE id = $1`,
        targetLog.id,
      ),
    ).rejects.toThrow(/append-only/i);
  });

  it('Test 16: Audit verification detects modification, deletion, and reordering', async () => {
    // Ensure clean chain before tampering tests
    const baseline = await actorA.agent.get('/api/audit/verify');
    expect(baseline.body.valid).toBe(true);

    const allLogs = await superPrisma.auditLog.findMany({ orderBy: { sequence: 'asc' } });
    expect(allLogs.length).toBeGreaterThanOrEqual(5);
    const victim = allLogs[2]!;
    const originalEmail = victim.actorEmailSnapshot;

    // 1) Detect MODIFICATION
    await superPrisma.$executeRawUnsafe(
      `ALTER TABLE "AuditLog" DISABLE TRIGGER trg_audit_log_no_update_delete`,
    );
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET "actorEmailSnapshot" = 'forged@attacker.test' WHERE id = $1`,
      victim.id,
    );
    const modifiedCheck = await actorA.agent.get('/api/audit/verify');
    expect(modifiedCheck.body.valid).toBe(false);
    expect(modifiedCheck.body.reason).toBe('MODIFIED');
    expect(modifiedCheck.body.firstBrokenIndex).toBe(2);

    // Restore field
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET "actorEmailSnapshot" = $1 WHERE id = $2`,
      originalEmail,
      victim.id,
    );

    // 2) Detect REORDERING (swap sequence numbers of row 1 and row 2)
    const row1 = allLogs[1]!;
    const row2 = allLogs[2]!;
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = 999991 WHERE id = $1`,
      row1.id,
    );
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = $1 WHERE id = $2`,
      row1.sequence,
      row2.id,
    );
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = $1 WHERE id = $2`,
      row2.sequence,
      row1.id,
    );
    const reorderCheck = await actorA.agent.get('/api/audit/verify');
    expect(reorderCheck.body.valid).toBe(false);
    expect(reorderCheck.body.reason).toBe('REORDERED');
    expect(reorderCheck.body.firstBrokenIndex).toBe(1);

    // Restore sequence order
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = 999992 WHERE id = $1`,
      row2.id,
    );
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = $1 WHERE id = $2`,
      row1.sequence,
      row1.id,
    );
    await superPrisma.$executeRawUnsafe(
      `UPDATE "AuditLog" SET sequence = $1 WHERE id = $2`,
      row2.sequence,
      row2.id,
    );

    // 3) Detect DELETION
    await superPrisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = $1`, victim.id);
    const deleteCheck = await actorA.agent.get('/api/audit/verify');
    expect(deleteCheck.body.valid).toBe(false);
    expect(deleteCheck.body.reason).toBe('DELETED');
    expect(deleteCheck.body.firstBrokenIndex).toBe(2);

    // Re-insert deleted row to leave chain healthy for subsequent tests
    await superPrisma.auditLog.create({
      data: {
        id: victim.id,
        sequence: victim.sequence,
        actorId: victim.actorId,
        actorEmailSnapshot: victim.actorEmailSnapshot,
        action: victim.action,
        documentId: victim.documentId,
        documentTitleSnapshot: victim.documentTitleSnapshot,
        timestamp: victim.timestamp,
        metadata: victim.metadata as object,
        previousHash: victim.previousHash,
        currentHash: victim.currentHash,
        idempotencyKey: victim.idempotencyKey,
      },
    });
    await superPrisma.$executeRawUnsafe(
      `ALTER TABLE "AuditLog" ENABLE TRIGGER trg_audit_log_no_update_delete`,
    );

    const restoredCheck = await actorA.agent.get('/api/audit/verify');
    expect(restoredCheck.body.valid).toBe(true);
  });

  it('Test 17, 18, 19 & 20: Payments reject invalid signatures, deduplicate webhooks, ignore failed payments, and never bypass doc ACLs', async () => {
    // User C initiates PRO checkout
    const checkout = await actorC.agent
      .post('/api/payments/checkout')
      .set('X-CSRF-Token', actorC.csrfToken)
      .send({ planCode: 'PRO' });
    expect(checkout.status).toBe(201);
    const orderId = checkout.body.payment.providerOrderId;
    const amount = checkout.body.payment.amountInrPaise;

    // Test 17: Invalid webhook signature rejected
    const badWebhookPayload = JSON.stringify({
      id: 'evt_bad_sig_1',
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_bad_1', order_id: orderId, amount } } },
    });
    const badSigRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', '0'.repeat(64))
      .send(badWebhookPayload);
    expect(badSigRes.status).toBe(401);

    // Test 19: Failed payment does NOT activate PRO subscription
    const checkoutFail = await actorC.agent
      .post('/api/payments/checkout')
      .set('X-CSRF-Token', actorC.csrfToken)
      .send({ planCode: 'PRO' });
    const failOrderId = checkoutFail.body.payment.providerOrderId;
    const failBody = JSON.stringify({
      id: 'evt_fail_1',
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_1',
            order_id: failOrderId,
            amount,
            error_description: 'Card declined',
          },
        },
      },
    });
    const failSig = hmacSha256Hex(TEST_WEBHOOK_SECRET, failBody);
    const failWebhookRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', failSig)
      .send(failBody);
    expect(failWebhookRes.status).toBe(200);

    const subAfterFail = await actorC.agent.get('/api/subscriptions/current');
    expect(subAfterFail.body.subscription.plan.code).toBe('FREE');

    // Test 18: Valid webhook activates PRO once; duplicate webhook is idempotent
    const successBody = JSON.stringify({
      id: 'evt_success_1',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_success_1', order_id: orderId, amount, status: 'captured' },
        },
      },
    });
    const successSig = hmacSha256Hex(TEST_WEBHOOK_SECRET, successBody);

    const firstCall = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', successSig)
      .send(successBody);
    expect(firstCall.status).toBe(200);
    expect(firstCall.body.duplicate).toBe(false);

    const duplicateCall = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', successSig)
      .send(successBody);
    expect(duplicateCall.status).toBe(200);
    expect(duplicateCall.body.duplicate).toBe(true);

    const successAuditCount = await superPrisma.auditLog.count({
      where: { actorId: actorC.userId, action: 'PAYMENT_SUCCESS' },
    });
    expect(successAuditCount).toBe(1);

    const subAfterSuccess = await actorC.agent.get('/api/subscriptions/current');
    expect(subAfterSuccess.body.subscription.plan.code).toBe('PRO');

    // Test 20: Paid PRO subscription does NOT bypass A’s document ACL
    const cAccessDoc = await actorC.agent.get(`/api/documents/${docId}`);
    expect(cAccessDoc.status).toBe(404);

    // Stripe webhook signature verification, stale replay rejection, and idempotency
    const stripeCheckout = await actorB.agent
      .post('/api/payments/checkout')
      .set('X-CSRF-Token', actorB.csrfToken)
      .send({ planCode: 'BUSINESS' });
    expect(stripeCheckout.status).toBe(201);
    const stripeSessionId = stripeCheckout.body.payment.providerOrderId;
    const stripeAmount = stripeCheckout.body.payment.amountInrPaise;

    const stripeBody = JSON.stringify({
      id: 'evt_stripe_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: stripeSessionId,
          payment_status: 'paid',
          amount_total: stripeAmount,
          payment_intent: 'pi_stripe_test_1',
        },
      },
    });
    const staleTs = Math.floor(Date.now() / 1000) - 900;
    const staleSig = hmacSha256Hex(
      process.env.STRIPE_WEBHOOK_SECRET!,
      `${staleTs}.${stripeBody}`,
    );
    const staleRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', `t=${staleTs},v1=${staleSig}`)
      .send(stripeBody);
    expect(staleRes.status).toBe(401);

    const freshTs = Math.floor(Date.now() / 1000);
    const freshSig = hmacSha256Hex(
      process.env.STRIPE_WEBHOOK_SECRET!,
      `${freshTs}.${stripeBody}`,
    );
    const stripeOk = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', `t=${freshTs},v1=${freshSig}`)
      .send(stripeBody);
    expect(stripeOk.status).toBe(200);
    expect(stripeOk.body.duplicate).toBe(false);

    const subB = await actorB.agent.get('/api/subscriptions/current');
    expect(subB.body.subscription.plan.code).toBe('BUSINESS');
  });

  it('Test 21: Tasks and notifications are only visible to their owner', async () => {
    const taskRes = await actorB.agent
      .post('/api/tasks')
      .set('X-CSRF-Token', actorB.csrfToken)
      .send({ title: 'Bob confidential security review', priority: 'HIGH' });
    expect(taskRes.status).toBe(201);
    bTaskId = taskRes.body.task.id;

    const notifRes = await actorB.agent.get('/api/notifications');
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.notifications.length).toBeGreaterThan(0);
    bNotificationId = notifRes.body.notifications[0].id;

    // C cannot see B's tasks or mutate B's task/notification
    const cTasks = await actorC.agent.get('/api/tasks');
    expect(cTasks.body.tasks.some((t: { id: string }) => t.id === bTaskId)).toBe(false);

    const cPatchTask = await actorC.agent
      .patch(`/api/tasks/${bTaskId}`)
      .set('X-CSRF-Token', actorC.csrfToken)
      .send({ status: 'DONE' });
    expect(cPatchTask.status).toBe(404);

    const cReadNotif = await actorC.agent
      .patch(`/api/notifications/${bNotificationId}/read`)
      .set('X-CSRF-Token', actorC.csrfToken);
    expect(cReadNotif.status).toBe(404);
  });

  it('Test 22: Uploading a renamed executable (wrong magic bytes) is rejected', async () => {
    const fakeExeAsPdf = Buffer.from('MZ\x90\x00\x03\x00\x00\x00PE_EXECUTABLE_BYTES', 'binary');
    const res1 = await actorA.agent
      .post('/api/documents')
      .set('X-CSRF-Token', actorA.csrfToken)
      .attach('file', fakeExeAsPdf, {
        filename: 'invoice.pdf',
        contentType: 'application/pdf',
      });
    expect(res1.status).toBe(400);
    expect(res1.body.error.code).toBe('INVALID_FILE_SIGNATURE');

    const fakeElfAsPng = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
    const res2 = await actorA.agent
      .post('/api/documents')
      .set('X-CSRF-Token', actorA.csrfToken)
      .attach('file', fakeElfAsPng, {
        filename: 'avatar.png',
        contentType: 'image/png',
      });
    expect(res2.status).toBe(400);
  });

  it('Test 23: Data persists after restarting the server (disconnect, fresh app instance, read)', async () => {
    // Simulate full backend restart: disconnect Prisma pool and recreate Express app
    await disconnectPrisma();
    const restartedApp = createApp();

    const aMe = await actorA.agent.get('/api/auth/me');
    expect(aMe.status).toBe(200);

    // Re-point actorA's cookie against the brand-new restartedApp instance
    const aLoginFresh = await request(restartedApp).post('/api/auth/login').send({
      email: 'alice@trustvault.test',
      password: 'AlicePass!2026',
    });
    expect(aLoginFresh.status).toBe(200);
    const cookieHeader = aLoginFresh.headers['set-cookie'];

    const docsAfterRestart = await request(restartedApp)
      .get('/api/documents/owned')
      .set('Cookie', cookieHeader);
    expect(docsAfterRestart.status).toBe(200);
    expect(docsAfterRestart.body.documents.some((d: { id: string }) => d.id === docId)).toBe(true);

    const viewAfterRestart = await request(restartedApp)
      .get(`/api/documents/${docId}/view`)
      .set('Cookie', cookieHeader);
    expect(viewAfterRestart.status).toBe(200);
    expect(Buffer.from(viewAfterRestart.body).toString('utf8')).toContain('Confidential Board Minutes');

    const verifyAfterRestart = await request(restartedApp)
      .get('/api/audit/verify')
      .set('Cookie', cookieHeader);
    expect(verifyAfterRestart.status).toBe(200);
    expect(verifyAfterRestart.body.valid).toBe(true);
  });
});
