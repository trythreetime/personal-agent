import { expect, test, type Page } from '@playwright/test';

async function selectPolicy(page: Page, name: string) {
  await page.getByLabel('工具权限', { exact: true }).press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible').getByTitle(name, { exact: true }).click();
}

test('网页查看和复制内置策略、绑定数字人、保护删除并刷新恢复', async ({ page }) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const id = 'policy-' + suffix;
  const name = '文字策略 ' + suffix;
  const workerName = '文字助手 ' + suffix;
  await page.goto('/');
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '权限策略' })
    .click();
  const builtIn = page.locator('[data-policy-id="analyst-readonly"]');
  await expect(builtIn).toContainText('内置');
  await expect(builtIn.getByRole('button', { name: /^删除策略/ })).toHaveCount(0);
  await expect(builtIn.getByRole('button', { name: '复制后编辑 需求分析只读' })).toHaveText(
    '复制后编辑',
  );
  await builtIn.getByRole('button', { name: '查看策略 需求分析只读' }).click();
  const details = page.getByRole('dialog', { name: '策略详情' });
  await expect(details).toContainText('读取任务文件');
  await expect(details).toContainText('可复制后编辑自定义副本');
  await expect(details.getByRole('checkbox')).toHaveCount(0);
  await details.locator('.ant-modal-close').click();
  await expect(details).toBeHidden();

  await page.setViewportSize({ width: 390, height: 900 });
  await builtIn.getByRole('button', { name: '查看策略 需求分析只读' }).click();
  await details.locator('.ant-modal-footer').getByRole('button', { name: '复制后编辑' }).click();
  const copy = page.getByRole('dialog', { name: '复制策略' });
  await expect(
    copy.locator('.ant-modal-footer').getByRole('button', { name: '取消' }),
  ).toBeVisible();
  await copy.getByLabel('策略 ID', { exact: true }).fill(id);
  await copy.getByLabel('策略名称', { exact: true }).fill(name);
  for (const tool of ['读取技能正文', '读取技能资料', '读取任务文件']) {
    const checkbox = copy.getByRole('checkbox', { name: tool, exact: true });
    await expect(checkbox).toBeChecked();
    await checkbox.uncheck();
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await copy.getByRole('button', { name: '保存策略' }).click();
  await expect(copy).toBeHidden();
  const card = page.locator(`[data-policy-id="${id}"]`);
  await expect(card).toContainText('无内置读取工具');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: '新增数字人', exact: true }).click();
  const worker = page.locator('.worker-editor .ant-drawer-content');
  const workerId = 'policy-worker-' + suffix;
  await worker.getByLabel('数字人 ID', { exact: true }).fill(workerId);
  await worker.getByLabel('名称', { exact: true }).fill(workerName);
  await worker.getByLabel('岗位', { exact: true }).fill('文字协助');
  await worker.getByLabel('用途说明', { exact: true }).fill('回复纯文字问题');
  await worker.getByLabel('职责指令', { exact: true }).fill('回答用户的问题');
  await selectPolicy(page, name);
  await expect(worker.getByLabel('策略权限说明')).toHaveText('保存后该数字人没有内置读取工具。');
  await worker.getByRole('button', { name: '保存数字人' }).click();
  await expect(worker).toBeHidden();
  const workerPath = '/api/workers/' + workerId + '/config';
  expect((await (await page.request.get(workerPath)).json()).permissionPolicyId).toBe(id);

  const upload = await page.request.post('/api/uploads', {
    multipart: {
      file: {
        name: 'policy-fixture.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('此内容未授权'),
      },
    },
  });
  expect(upload.status()).toBe(201);
  const task = await page.request.post('/api/tasks', {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    data: { workerId, input: '用文字回答', uploadId: (await upload.json()).id },
  });
  expect(task.status()).toBe(202);
  const taskId = (await task.json()).id;
  await expect
    .poll(async () => (await (await page.request.get('/api/tasks/' + taskId)).json()).run.status)
    .toBe('succeeded');
  const result = (await (await page.request.get('/api/tasks/' + taskId)).json()).run.output;
  expect(result).toContain('当前权限策略禁止读取附件');
  expect(result).not.toContain('此内容未授权');

  await page.goto('/permissions');
  await expect(card).toContainText('1 位数字人');
  await card.getByRole('button', { name: '删除策略 ' + name }).click();
  const deletion = page.getByRole('dialog', { name: '删除权限策略' });
  await expect(deletion).toContainText(workerName);
  await expect(deletion.getByRole('button', { name: '确认删除' })).toBeDisabled();
  await deletion.getByRole('button', { name: '取消', exact: true }).click();
  const editing = page.getByRole('dialog', { name: '编辑策略' });
  const editAction = card.getByRole('button', { name: '编辑策略 ' + name });
  await expect(editAction).toHaveText('编辑策略');
  await editAction.click();
  await editing.locator('.ant-modal-footer').getByRole('button', { name: '取消' }).click();
  await expect(editing).toBeHidden();
  await card.getByRole('button', { name: '查看策略 ' + name }).click();
  await details.locator('.ant-modal-footer').getByRole('button', { name: '编辑策略' }).click();
  const renamed = name + ' 已编辑';
  await editing.getByLabel('策略名称', { exact: true }).fill(renamed);
  await editing.getByRole('button', { name: '保存策略' }).click();
  await expect(editing).toBeHidden();
  await page.reload();
  await expect(card).toContainText(renamed);

  await page.goto('/');
  await page.getByRole('button', { name: '编辑数字人 ' + workerName }).click();
  await selectPolicy(page, '需求分析只读');
  await expect(worker.getByLabel('策略权限说明')).toContainText('读取当前任务绑定的会话文档');
  await worker.getByRole('button', { name: '保存数字人' }).click();
  await expect(worker).toBeHidden();
  await page.goto('/permissions');
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name: '表格', exact: true }) })
    .click();
  await page
    .getByRole('row')
    .filter({ hasText: renamed })
    .getByRole('button', { name: '删除策略 ' + renamed })
    .click();
  await deletion.getByRole('button', { name: '确认删除' }).click();
  await expect(deletion).toBeHidden();
  expect((await page.request.get('/api/permission-policies/' + id)).status()).toBe(404);
});
