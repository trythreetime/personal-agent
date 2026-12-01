import { expect, test } from '@playwright/test';

test('系统设置明确范围、取消和输入确认，备份重置后恢复预设并可重新对话', async ({ page }) => {
  const marker = 'reset-' + crypto.randomUUID().slice(0, 8);
  const listed = await (await page.request.get('/api/workers')).json();
  expect(
    (
      await page.request.post('/api/workers', {
        data: {
          id: marker,
          name: '待重置数字人 ' + marker,
          role: '验收岗位',
          description: '验收自定义配置清理',
          instructions: '验收职责',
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
          name: 'factory-reset.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# 重置验收附件'),
        },
      },
    })
  ).json();
  const created = await (
    await page.request.post('/api/tasks', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: { workerId: marker, input: '查询示例资料', uploadId: upload.id },
    })
  ).json();
  await expect
    .poll(
      async () => (await (await page.request.get('/api/tasks/' + created.id)).json()).run.status,
    )
    .toBe('succeeded');
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/system/factory-reset'))
      posts.push(request.postData() ?? '');
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('link', { name: '系统设置', exact: true }).click();
  await expect(page.getByRole('heading', { name: '系统设置', exact: true })).toBeVisible();
  await expect(page.getByLabel('当前重置范围')).toContainText('个任务');
  await expect(page.getByText('保留的内容', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '备份后重置', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '确认备份后重置', exact: true });
  await expect(modal).toContainText('上传文件');
  await expect(
    modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }),
  ).toBeDisabled();
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  expect(posts).toEqual([]);
  expect((await page.request.get('/api/tasks/' + created.id)).status()).toBe(200);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '备份后重置', exact: true }).click();
  const confirm = modal.getByLabel('输入“恢复出厂设置”以确认', { exact: true });
  await confirm.fill('确认');
  await expect(
    modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }),
  ).toBeDisabled();
  await confirm.fill('恢复出厂设置');
  await expect(
    modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }),
  ).toBeEnabled();
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect
    .poll(async () => {
      const bounds = await modal.boundingBox();
      return Boolean(
        bounds && bounds.width >= 350 && bounds.x >= 0 && bounds.x + bounds.width <= 390,
      );
    })
    .toBe(true);
  await page.screenshot({
    path: 'test-results/factory-reset-confirm-mobile.png',
    animations: 'disabled',
  });
  const response = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/system/factory-reset') &&
      response.request().method() === 'POST',
  );
  await modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(modal).toBeHidden();
  await expect(page.getByText('已恢复出厂设置', { exact: true })).toBeVisible();
  await expect(page.locator('.ant-alert-success')).toContainText('factory-reset-');
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0]!).mode).toBe('backup');
  expect((await page.request.get('/api/tasks/' + created.id)).status()).toBe(404);
  const resetWorkers = await (await page.request.get('/api/workers')).json();
  expect(resetWorkers.items.map((worker: { id: string }) => worker.id)).toEqual([
    'requirements-analyst',
  ]);
  const resetHistory = await (await page.request.get('/api/tasks')).json();
  expect(resetHistory.total).toBe(0);
  await page.reload();
  await expect(page.getByLabel('当前重置范围')).toContainText('0 个会话');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect
    .poll(async () => Math.round((await page.locator('.sidebar').boundingBox())?.width ?? 0))
    .toBe(200);
  await expect(page.getByRole('button', { name: '备份后重置', exact: true })).toBeEnabled();
  await page.screenshot({ path: 'test-results/factory-reset-settings-desktop.png' });
  await page.goto('/');
  await page.getByRole('button', { name: '打开需求分析师的会话', exact: true }).click();
  await page.getByLabel('消息内容', { exact: true }).fill('查询示例资料');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.locator('.conversation-turn .status-pill')).toHaveText('已完成', {
    timeout: 15000,
  });
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  expect(errors).toEqual([]);
});

test('确认期间新增数据返回冲突，清空确认输入并保留所有数据', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: '备份后重置', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '确认备份后重置', exact: true });
  const input = modal.getByLabel('输入“恢复出厂设置”以确认', { exact: true });
  await input.fill('恢复出厂设置');
  const upload = await page.request.post('/api/uploads', {
    multipart: {
      file: { name: 'keep-new.md', mimeType: 'text/markdown', buffer: Buffer.from('保留新附件') },
    },
  });
  expect(upload.status()).toBe(201);
  await modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }).click();
  await expect(modal).toContainText('数量已变化');
  await expect(input).toHaveValue('');
  await expect(
    modal.getByRole('button', { name: '备份并恢复出厂设置', exact: true }),
  ).toBeDisabled();
  expect(
    (await (await page.request.get('/api/system/reset-preview')).json()).current.uploads,
  ).toBeGreaterThan(0);
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
});

test('直接重置有独立入口和明确无备份确认，取消不提交，成功不显示备份编号', async ({ page }) => {
  const uploaded = await page.request.post('/api/uploads', {
    multipart: {
      file: {
        name: 'direct-reset.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('直接重置附件'),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/system/factory-reset'))
      posts.push(request.postData() ?? '');
  });
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: '备份后重置', exact: true })).toBeEnabled();
  const entry = page.getByRole('button', { name: '直接重置（不备份）', exact: true });
  await entry.click();
  const modal = page.getByRole('dialog', { name: '确认直接重置', exact: true });
  await expect(modal).toContainText('本次不会生成恢复备份');
  const confirm = modal.getByRole('button', { name: '不备份，直接重置', exact: true });
  await expect(confirm).toBeDisabled();
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  await expect(modal).toBeHidden();
  expect(posts).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await entry.click();
  const input = modal.getByLabel('输入“恢复出厂设置”以确认', { exact: true });
  await input.fill('确认');
  await expect(confirm).toBeDisabled();
  await input.fill('恢复出厂设置');
  await expect(confirm).toBeEnabled();
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({
    path: 'test-results/direct-reset-confirm-mobile.png',
    animations: 'disabled',
  });
  const response = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/system/factory-reset') &&
      response.request().method() === 'POST',
  );
  await confirm.click();
  const result = await response;
  expect(result.status()).toBe(200);
  expect(await result.json()).toEqual({ mode: 'direct', backupId: null });
  await expect(modal).toBeHidden();
  await expect(page.locator('.ant-alert-success')).toContainText('本次未生成备份');
  await expect(page.locator('.ant-alert-success')).not.toContainText('factory-reset-');
  expect(posts).toHaveLength(1);
  expect(JSON.parse(posts[0]!).mode).toBe('direct');
  await expect(page.getByLabel('当前重置范围')).toContainText('0 个上传文件');
  await page.reload();
  await expect(page.getByLabel('当前重置范围')).toContainText('0 个会话');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
