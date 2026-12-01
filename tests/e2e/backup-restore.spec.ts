import { expect, test, type Page } from '@playwright/test';
async function sourceBackup(page: Page) {
  const id = 'br-' + crypto.randomUUID().slice(0, 8);
  const listed = await (await page.request.get('/api/workers')).json();
  expect(
    (
      await page.request.post('/api/workers', {
        data: {
          id,
          name: '备份数字人 ' + id,
          role: '备份恢复',
          description: '恢复后保留历史',
          instructions: '查询示例资料',
          modelId: 'local-demo',
          permissionPolicyId: 'analyst-readonly',
          status: 'active',
          skillIds: ['requirement-analysis'],
          mcpServerIds: ['reference'],
          expectedRevision: listed.revision,
        },
      })
    ).status(),
  ).toBe(201);
  const upload = await (
    await page.request.post('/api/uploads', {
      multipart: {
        file: {
          name: 'restored-history.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# 恢复历史附件'),
        },
      },
    })
  ).json();
  const task = await (
    await page.request.post('/api/tasks', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: { workerId: id, input: '查询示例资料', uploadId: upload.id },
    })
  ).json();
  await expect
    .poll(async () => (await (await page.request.get('/api/tasks/' + task.id)).json()).run.status)
    .toBe('succeeded');
  const preview = await (await page.request.get('/api/system/reset-preview')).json(),
    { sessions, tasks, uploads } = preview.current;
  const reset = await page.request.post('/api/system/factory-reset', {
    data: {
      confirmation: '恢复出厂设置',
      expectedRevisions: preview.revisions,
      expectedStatistics: { sessions, tasks, uploads },
    },
  });
  expect(reset.status()).toBe(200);
  return { workerId: id, taskId: task.id, backupId: (await reset.json()).backupId as string };
}

test('系统设置选择备份、取消与文字确认，小屏恢复后可查看原数字人历史与附件', async ({ page }) => {
  const source = await sourceBackup(page),
    posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/system/restore-backup'))
      posts.push(request.postData() ?? '');
  });
  await page.goto('/settings');
  const row = page.locator(`[data-backup-id="${source.backupId}"]`);
  await expect(row).toContainText('个会话');
  await row.getByRole('button', { name: '恢复备份 ' + source.backupId, exact: true }).click();
  const modal = page.getByRole('dialog', { name: '确认恢复备份', exact: true }),
    confirm = modal.getByRole('button', { name: '备份当前数据并恢复', exact: true });
  await expect(modal).toContainText('原备份会保留');
  await expect(confirm).toBeDisabled();
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  await expect(modal).toBeHidden();
  expect(posts).toEqual([]);
  expect((await page.request.get('/api/tasks/' + source.taskId)).status()).toBe(404);
  await page.setViewportSize({ width: 390, height: 844 });
  await row.getByRole('button', { name: '恢复备份 ' + source.backupId, exact: true }).click();
  const input = modal.getByLabel('输入“恢复备份”以确认', { exact: true });
  await input.fill('确认');
  await expect(confirm).toBeDisabled();
  await input.fill('恢复备份');
  await expect(confirm).toBeEnabled();
  await expect(modal.locator('.ant-modal')).not.toHaveClass(/ant-zoom-enter/);
  await expect.poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({
    path: 'test-results/backup-restore-confirm-mobile.png',
    animations: 'disabled',
  });
  const response = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/system/restore-backup') &&
      response.request().method() === 'POST',
  );
  await confirm.click();
  const result = await response;
  expect(result.status()).toBe(200);
  expect((await result.json()).restoredBackupId).toBe(source.backupId);
  await expect(modal).toBeHidden();
  await expect(page.getByText('已从备份恢复', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  await page.reload();
  await expect(page.locator(`[data-backup-id="${source.backupId}"]`)).toContainText('恢复此备份');
  await page.goto('/tasks/' + source.taskId);
  await expect(page.locator('.worker-drawer')).toContainText('备份数字人 ' + source.workerId);
  await expect(page.locator('.conversation-turn')).toContainText('restored-history.md');
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  await expect(page.getByLabel('消息内容', { exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
});

test('恢复确认期间数据变化时拒绝旧请求，刷新范围后需重新输入确认', async ({ page }) => {
  const source = await sourceBackup(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: '恢复备份 ' + source.backupId, exact: true }).click();
  const modal = page.getByRole('dialog', { name: '确认恢复备份', exact: true }),
    input = modal.getByLabel('输入“恢复备份”以确认', { exact: true }),
    confirm = modal.getByRole('button', { name: '备份当前数据并恢复', exact: true });
  await input.fill('恢复备份');
  expect(
    (
      await page.request.post('/api/uploads', {
        multipart: {
          file: {
            name: 'preserve-new.md',
            mimeType: 'text/markdown',
            buffer: Buffer.from('新增数据'),
          },
        },
      })
    ).status(),
  ).toBe(201);
  await confirm.click();
  await expect(modal).toContainText('数量已变化');
  await expect(input).toHaveValue('');
  await expect(confirm).toBeDisabled();
  await modal.getByRole('button', { name: '刷新恢复范围', exact: true }).click();
  await expect(modal).toContainText('1 个上传文件');
  await expect(confirm).toBeDisabled();
  await input.fill('恢复备份');
  await expect(confirm).toBeEnabled();
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  expect((await (await page.request.get('/api/system/reset-preview')).json()).current.uploads).toBe(
    1,
  );
});
