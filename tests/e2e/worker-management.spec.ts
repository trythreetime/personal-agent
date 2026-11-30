import { expect, test } from '@playwright/test';

test('网页创建数字人、绑定能力、执行 MCP、刷新、编辑停用和小屏恢复启用', async ({ page }) => {
  const id = 'web-worker-' + crypto.randomUUID().slice(0, 8);
  const name = '网页仓库分析师 ' + id;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const githubId = 'wg-' + crypto.randomUUID().slice(0, 8);
  const githubName = '验收 GitHub ' + githubId;
  const mcpBefore = await (await page.request.get('/api/mcp')).json();
  expect(
    (
      await page.request.post('/api/mcp', {
        data: {
          name: githubName,
          workerIds: [],
          expectedRevision: mcpBefore.revision,
          config: {
            id: githubId,
            transport: 'stdio',
            command: 'node',
            args: ['mcp-servers/github/src/index.mjs', '--repo', 'trythreetime/personal-agent'],
            envRefs: {},
            enabled: true,
            allowedTools: ['read_readme'],
            timeoutMs: 10000,
          },
        },
      })
    ).status(),
  ).toBe(201);
  await page.goto('/');
  await page.getByRole('button', { name: '新增数字人', exact: true }).click();
  const editor = page.locator('.worker-editor .ant-drawer-content');
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toContainText('请完整填写基本信息');
  await editor.getByLabel('名称', { exact: true }).fill(name);
  await editor.getByLabel('岗位', { exact: true }).fill('项目资料分析');
  await editor.getByLabel('数字人 ID', { exact: true }).fill(id);
  await editor.getByLabel('用途说明', { exact: true }).fill('分析资料，区分事实与推断');
  await editor
    .getByLabel('职责指令', { exact: true })
    .fill('先加载技能，再查询示例资料，标明来源。');
  await editor.getByLabel('技能', { exact: true }).click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByTitle('需求分析', { exact: true })
    .click();
  await editor.getByLabel('职责指令', { exact: true }).click();
  await editor.getByLabel('MCP 服务', { exact: true }).click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByTitle('内置资料服务 · 1 个工具', { exact: true })
    .click();
  await editor.getByLabel('职责指令', { exact: true }).click();
  await editor.getByLabel('MCP 服务', { exact: true }).click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByTitle(githubName + ' · 1 个工具', { exact: true })
    .click();
  await editor.getByLabel('职责指令', { exact: true }).click();
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
  await editor.locator('.ant-drawer-body').evaluate((element) => {
    element.scrollTop = 0;
  });
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toBeHidden();
  const card = page.locator(`[data-worker-id="${id}"]`);
  await expect(card).toContainText(name);
  await expect(card).toContainText('需求分析');
  const initialConfig = await (await page.request.get(`/api/workers/${id}/config`)).json();
  expect(initialConfig.mcpServerIds).toEqual(expect.arrayContaining(['reference', githubId]));
  const workers = await (await page.request.get('/api/workers')).json();
  expect(workers.items.find((worker: { id: string }) => worker.id === id).tools).toContain(
    `mcp_${githubId}__read_readme`,
  );
  const mcp = await (await page.request.get('/api/mcp')).json();
  expect(
    mcp.items.find((item: { config: { id: string } }) => item.config.id === 'reference').workerIds,
  ).toContain(id);
  const skills = await (await page.request.get('/api/skills')).json();
  expect(
    skills.items.find((item: { id: string }) => item.id === 'requirement-analysis').workerIds,
  ).toContain(id);
  await card.getByRole('button', { name: '编辑数字人 ' + name, exact: true }).click();
  await expect(page.locator('.worker-drawer')).toHaveCount(0);
  await expect(editor.getByLabel('数字人 ID', { exact: true })).toBeDisabled();
  await expect
    .poll(async () => {
      const bounds = await page
        .locator('.worker-editor > .ant-drawer-content-wrapper')
        .boundingBox();
      return Boolean(bounds && Math.abs(bounds.x - 800) <= 1);
    })
    .toBe(true);
  await page.screenshot({ path: 'test-results/worker-editor-desktop.png' });
  await editor.getByRole('button', { name: /^取\s*消$/ }).click();
  await card.getByRole('button', { name: '打开' + name + '的会话', exact: true }).click();
  await page.getByLabel('消息内容', { exact: true }).fill('查询示例资料');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.locator('.conversation-turn .status-pill')).toHaveText('已完成', {
    timeout: 15000,
  });
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  const sessionUrl = page.url();
  await page.reload();
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  await page.getByRole('button', { name: '关闭对话', exact: true }).click();
  await card.getByRole('button', { name: '编辑数字人 ' + name, exact: true }).click();
  await editor.getByLabel('名称', { exact: true }).fill(name + ' 已编辑');
  await editor.getByRole('switch', { name: '启用数字人', exact: true }).click();
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(card).toContainText('已停用');
  await page.goto(sessionUrl);
  await expect(page.locator('.conversation-turn')).toContainText('青禾');
  await expect(page.getByLabel('消息内容', { exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '关闭对话', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await card.getByRole('button', { name: '编辑数字人 ' + name + ' 已编辑', exact: true }).click();
  await expect(editor.getByLabel('职责指令', { exact: true })).toHaveValue(
    '先加载技能，再查询示例资料，标明来源。',
  );
  expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect
    .poll(async () => {
      const bounds = await page
        .locator('.worker-editor > .ant-drawer-content-wrapper')
        .boundingBox();
      return Boolean(
        bounds &&
          bounds.x >= -1 &&
          bounds.x + bounds.width <= 391 &&
          Math.abs(bounds.y) <= 1 &&
          bounds.height <= 845,
      );
    })
    .toBe(true);
  await page.screenshot({ path: 'test-results/worker-editor-mobile.png' });
  await editor.getByRole('switch', { name: '启用数字人', exact: true }).click();
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toBeHidden();
  await page.reload();
  await expect(card).toContainText('可用');
  // Keep subsequent independent runs compact without deleting the worker or its history.
  const current = await (await page.request.get(`/api/workers/${id}/config`)).json();
  const { revision, ...config } = current;
  expect(
    (
      await page.request.put(`/api/workers/${id}`, {
        data: { ...config, status: 'disabled', expectedRevision: revision },
      })
    ).status(),
  ).toBe(200);
  const finalMcp = await (await page.request.get('/api/mcp')).json();
  expect(
    (
      await page.request.delete('/api/mcp/' + githubId, {
        data: { expectedRevision: finalMcp.revision },
      })
    ).status(),
  ).toBe(200);
  expect(errors).toEqual([]);
});

test('数字人编辑保存遇到其他管理页更新时提示冲突，保留未保存内容', async ({ page }) => {
  await page.goto('/');
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name: '表格', exact: true }) })
    .click();
  await page.getByRole('button', { name: '编辑数字人 需求分析师', exact: true }).click();
  const editor = page.locator('.worker-editor .ant-drawer-content');
  await editor.getByLabel('用途说明', { exact: true }).fill('这段未保存的修改应被保留');
  const current = await (await page.request.get('/api/workers/requirements-analyst/config')).json();
  const { revision, ...config } = current;
  const updated = await page.request.put('/api/workers/requirements-analyst', {
    data: { ...config, expectedRevision: revision },
  });
  expect(updated.status()).toBe(200);
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toContainText('配置或绑定已被其他页面更新');
  await expect(editor.getByLabel('用途说明', { exact: true })).toHaveValue(
    '这段未保存的修改应被保留',
  );
  await editor.getByRole('button', { name: /^取\s*消$/ }).click();
});
