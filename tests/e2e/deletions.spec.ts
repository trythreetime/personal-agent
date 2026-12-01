import { expect, test, type Page } from '@playwright/test';
async function switchView(page: Page, name: '卡片' | '表格') {
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name, exact: true }) })
    .click();
}
async function createWorker(page: Page, id: string, name: string) {
  const list = await (await page.request.get('/api/workers')).json();
  expect(
    (
      await page.request.post('/api/workers', {
        data: {
          id,
          name,
          role: '历史保留验收',
          description: '验证删除和历史只读',
          instructions: '查询资料并标注来源',
          modelId: 'local-demo',
          permissionPolicyId: 'analyst-readonly',
          status: 'active',
          skillIds: ['requirement-analysis'],
          mcpServerIds: ['reference'],
          expectedRevision: list.revision,
        },
      })
    ).status(),
  ).toBe(201);
}
async function createSkill(page: Page, id: string, name: string) {
  const list = await (await page.request.get('/api/skills')).json();
  expect(
    (
      await page.request.post('/api/skills', {
        data: {
          document: `---\nname: ${id}\ndisplayName: ${name}\ndescription: 删除验收用途\n---\n\n保留任务快照`,
          resources: { 'references/guide.md': '删除验收资料' },
          workerIds: ['requirements-analyst'],
          expectedRevision: list.revision,
        },
      })
    ).status(),
  ).toBe(201);
}

test('数字人卡片取消不删除，表格删除后从执行记录打开历史并保持只读，刷新和小屏可用', async ({
  page,
}) => {
  const id = 'dw-' + crypto.randomUUID().slice(0, 8),
    name = '删除验收数字人 ' + id;
  await createWorker(page, id, name);
  const upload = await (
    await page.request.post('/api/uploads', {
      multipart: {
        file: {
          name: 'keep-history.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('# 保留历史附件'),
        },
      },
    })
  ).json();
  const created = await (
    await page.request.post('/api/tasks', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: { workerId: id, input: '删除验收 ' + id + ' 查询示例资料', uploadId: upload.id },
    })
  ).json();
  await expect
    .poll(
      async () => (await (await page.request.get('/api/tasks/' + created.id)).json()).run.status,
    )
    .toBe('succeeded');
  const deleted: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE' && request.url().endsWith('/api/workers/' + id))
      deleted.push(request.url());
  });
  await page.goto('/');
  const card = page.locator(`[data-worker-id="${id}"]`);
  await card.getByRole('button', { name: '删除数字人 ' + name, exact: true }).click();
  expect(await page.locator('.worker-drawer').count()).toBe(0);
  const modal = page.getByRole('dialog', { name: '删除数字人', exact: true });
  await expect(modal).toContainText('保留 1 个会话、1 个任务');
  await expect(modal).toContainText('1 项技能与 1 个 MCP');
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  expect(deleted).toEqual([]);
  await expect(card).toBeVisible();
  await switchView(page, '表格');
  await page.getByRole('textbox', { name: '搜索数字人', exact: true }).fill(id);
  const row = page.getByRole('row').filter({ hasText: name });
  await row.getByRole('button', { name: '删除数字人 ' + name, exact: true }).click();
  await modal.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(row).toHaveCount(0);
  expect(deleted).toHaveLength(1);
  await page.goto('/history');
  await page.locator(`a.task-link[href="/tasks/${created.id}"]`).click();
  await expect(page.locator('.worker-drawer')).toContainText(name);
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  await expect(page.getByText('该数字人已删除，仅可查看历史会话。', { exact: true })).toBeVisible();
  await expect(page.getByLabel('消息内容', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '新建会话', exact: true })).toBeDisabled();
  await page.reload();
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开会话列表', exact: true }).click();
  await expect(page.getByRole('button', { name: '新建会话', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: 'test-results/deleted-worker-history-mobile.png',
    animations: 'disabled',
  });
  expect((await page.request.get('/api/workers/' + id)).status()).toBe(200);
  expect((await page.request.get('/api/tasks/' + created.id)).status()).toBe(200);
});

test('技能卡片取消不删除，表格确认删除展示绑定影响，解绑后刷新不复活', async ({ page }) => {
  const id = 'ds-' + crypto.randomUUID().slice(0, 8),
    name = '删除验收技能 ' + id;
  await createSkill(page, id, name);
  await page.goto('/skills');
  await page.getByRole('textbox', { name: '搜索技能', exact: true }).fill(id);
  const card = page.locator(`[data-skill-id="${id}"]`);
  await card.getByRole('button', { name: '删除技能 ' + name, exact: true }).click();
  const modal = page.getByRole('dialog', { name: '删除技能', exact: true });
  await expect(modal).toContainText('1 份参考资料');
  await expect(modal).toContainText('解除 1 位数字人');
  await expect(modal.getByText('需求分析师', { exact: true })).toBeVisible();
  await modal.getByRole('button', { name: /^取\s*消$/ }).click();
  await expect(modal).toBeHidden();
  expect((await page.request.get('/api/skills/' + id)).status()).toBe(200);
  await switchView(page, '表格');
  const row = page.getByRole('row').filter({ hasText: id });
  await row.getByRole('button', { name: '删除技能 ' + name, exact: true }).click();
  await expect(modal).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(modal.getByRole('button', { name: '确认删除', exact: true })).toBeVisible();
  await expect(modal.locator('.ant-modal')).not.toHaveClass(/ant-zoom-enter/);
  await expect.poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({
    path: 'test-results/delete-skill-confirm-mobile.png',
    animations: 'disabled',
  });
  await modal.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(row).toHaveCount(0);
  const workers = await (await page.request.get('/api/workers')).json(),
    analyst = workers.items.find((worker: { id: string }) => worker.id === 'requirements-analyst');
  expect(analyst.skills.some((skill: { id: string }) => skill.id === id)).toBe(false);
  expect(analyst.tools).toContain('mcp_reference__read_note');
  await page.reload();
  await page.getByRole('textbox', { name: '搜索技能', exact: true }).fill(id);
  await expect(page.getByText('没有找到匹配的技能', { exact: true })).toBeVisible();
  expect((await page.request.get('/api/skills/' + id)).status()).toBe(404);
});

for (const kind of ['workers', 'skills'] as const) {
  test(`${kind} 删除确认遇到并发编辑时拒绝旧请求，刷新范围后可重新确认`, async ({ page }) => {
    const id = (kind === 'workers' ? 'dcw-' : 'dcs-') + crypto.randomUUID().slice(0, 8),
      name = '冲突验收 ' + id;
    if (kind === 'workers') await createWorker(page, id, name);
    else await createSkill(page, id, name);
    await page.goto(kind === 'workers' ? '/' : '/skills');
    await page
      .getByRole('button', {
        name: (kind === 'workers' ? '删除数字人 ' : '删除技能 ') + name,
        exact: true,
      })
      .click();
    const modal = page.getByRole('dialog', {
      name: kind === 'workers' ? '删除数字人' : '删除技能',
      exact: true,
    });
    if (kind === 'workers') {
      const { revision, ...config } = await (
        await page.request.get(`/api/workers/${id}/config`)
      ).json();
      expect(
        (
          await page.request.put(`/api/workers/${id}`, {
            data: { ...config, name: name + ' 已更新', expectedRevision: revision },
          })
        ).status(),
      ).toBe(200);
    } else {
      const detail = await (await page.request.get(`/api/skills/${id}`)).json();
      expect(
        (
          await page.request.put(`/api/skills/${id}`, {
            data: {
              document: detail.document + '\n并发更新',
              resources: detail.resources,
              workerIds: detail.workerIds,
              expectedRevision: detail.revision,
            },
          })
        ).status(),
      ).toBe(200);
    }
    await modal.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(modal).toContainText('已变化');
    await expect(modal.getByRole('button', { name: '确认删除', exact: true })).toBeDisabled();
    await modal.getByRole('button', { name: '刷新范围', exact: true }).click();
    await expect(modal.getByRole('button', { name: '确认删除', exact: true })).toBeEnabled();
    if (kind === 'workers') await expect(modal).toContainText(name + ' 已更新');
    await modal.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(modal).toBeHidden();
  });
}
