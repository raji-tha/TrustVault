import { test, expect } from '@playwright/test';

test.describe('TrustVault End-to-End Browser Flows', () => {
  test('Register, upload document, share with second user, revoke access, and complete sandbox checkout', async ({
    browser,
  }) => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const aliceEmail = `alice.e2e.${suffix}@trustvault.test`;
    const bobEmail = `bob.e2e.${suffix}@trustvault.test`;
    const password = 'VaultPassword!2026';

    // 1. Bob registers in a separate browser context
    const bobCtx = await browser.newContext();
    const bobPage = await bobCtx.newPage();
    await bobPage.goto('/register');
    await bobPage.getByLabel('Full Name').fill('Bob E2E');
    await bobPage.getByLabel('Work or Personal Email').fill(bobEmail);
    await bobPage.getByLabel('Password').fill(password);
    await bobPage.getByRole('button', { name: 'Create Account' }).click();
    await expect(bobPage).toHaveURL(/\/dashboard/);

    // 2. Alice registers in her own browser context
    const aliceCtx = await browser.newContext();
    const alicePage = await aliceCtx.newPage();
    await alicePage.goto('/register');
    await alicePage.getByLabel('Full Name').fill('Alice E2E');
    await alicePage.getByLabel('Work or Personal Email').fill(aliceEmail);
    await alicePage.getByLabel('Password').fill(password);
    await alicePage.getByRole('button', { name: 'Create Account' }).click();
    await expect(alicePage).toHaveURL(/\/dashboard/);

    // 3. Alice creates a persistent task and refreshes to prove PostgreSQL persistence
    await alicePage.goto('/tasks');
    await alicePage.getByRole('button', { name: 'New Task' }).click();
    await alicePage.getByLabel('Task Title').fill('Verify E2E Audit Chain');
    await alicePage.getByRole('button', { name: 'Save Task' }).click();
    await expect(alicePage.getByText('Verify E2E Audit Chain')).toBeVisible();
    await alicePage.reload();
    await expect(alicePage.getByText('Verify E2E Audit Chain')).toBeVisible();

    // 4. Alice uploads a genuine PDF document
    await alicePage.goto('/upload');
    const pdfPayload = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'utf8');
    await alicePage.locator('#vault-file-input').setInputFiles({
      name: 'confidential-e2e.pdf',
      mimeType: 'application/pdf',
      buffer: pdfPayload,
    });
    await alicePage.getByLabel('Document Title').fill('E2E Confidential Brief');
    await alicePage.getByRole('button', { name: 'Upload to Private Vault' }).click();
    await expect(alicePage).toHaveURL(/\/documents\/[0-9a-f-]+/);
    await expect(alicePage.getByText('E2E Confidential Brief')).toBeVisible();

    const docUrl = alicePage.url();
    const docId = docUrl.split('/documents/')[1]!;

    // 5. Alice shares document with Bob as VIEW
    await alicePage.getByRole('link', { name: 'Manage Shares' }).click();
    await alicePage.getByLabel('Recipient Email').fill(bobEmail);
    await alicePage.getByLabel('Permission Level').selectOption('VIEW');
    await alicePage.getByRole('button', { name: 'Grant Access' }).click();
    await expect(alicePage.getByText(bobEmail)).toBeVisible();

    // 6. Bob sees document in Shared With Me and opens preview (Download button hidden for VIEW)
    await bobPage.goto('/shared');
    await expect(bobPage.getByText('E2E Confidential Brief')).toBeVisible();
    await bobPage.getByRole('link', { name: 'Open Preview' }).first().click();
    await expect(bobPage.getByText('E2E Confidential Brief')).toBeVisible();
    await expect(bobPage.getByRole('button', { name: 'Download' })).toHaveCount(0);

    // 7. Alice revokes Bob's access via confirmation dialog
    await alicePage.getByRole('button', { name: 'Revoke' }).first().click();
    await alicePage.getByRole('button', { name: 'Revoke Access' }).click();
    await expect(alicePage.getByText('REVOKED', { exact: true })).toBeVisible();

    // 8. Bob immediately loses access when visiting document URL or Shared With Me
    await bobPage.goto(`/documents/${docId}`);
    await expect(bobPage.getByText('Document not found')).toBeVisible();
    await bobPage.goto('/shared');
    await expect(bobPage.getByText('E2E Confidential Brief')).toHaveCount(0);

    // 9. Alice verifies tamper-evident audit chain
    await alicePage.goto('/audit');
    await alicePage.getByRole('button', { name: 'Verify Chain Integrity' }).click();
    await expect(alicePage.getByText(/PASS — \d+ entries verified/)).toBeVisible();

    // 10. Alice upgrades to PRO via Sandbox Checkout & webhook verification
    await alicePage.goto('/plans');
    await alicePage.getByRole('button', { name: 'Choose Pro Security' }).click();
    await expect(alicePage).toHaveURL(/\/sandbox-checkout\//);
    await alicePage.getByRole('button', { name: 'Complete Payment (Simulate Captured Webhook)' }).click();
    await expect(alicePage).toHaveURL(/\/payments\/result/);
    await expect(alicePage.getByText('Payment Verified & Plan Activated')).toBeVisible();

    await aliceCtx.close();
    await bobCtx.close();
  });
});
