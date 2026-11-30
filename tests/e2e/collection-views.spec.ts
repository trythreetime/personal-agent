import { expect, test, type Page } from '@playwright/test';

async function switchView(page: Page, name: '卡片' | '表格') {
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name, exact: true }) })
    .click();
  await expect(page.getByRole('radio', { name, exact: true })).toBeChecked();
}
for (const entry of [
  {
    path: '/',
    key: 'workers',
    search: '搜索数字人',
    query: '需求分析师',
    cards: '.worker-card',
    empty: '没有找到匹配的数字人',
  },
  {
    path: '/mcp',
    key: 'mcp',
    search: '搜索 MCP 服务',
    query: 'reference',
    cards: '.mcp-service-card',
    empty: '没有找到匹配的 MCP 服务',
  },
  {
    path: '/skills',
    key: 'skills',
    search: '搜索技能',
    query: 'requirement-analysis',
    cards: '.skill-card',
    empty: '没有找到匹配的技能',
  },
]) {
  test(`${entry.key} 默认卡片、表格切换共享筛选，刷新保留且页面偏好独立`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(entry.path);
    await expect(page.getByRole('radio', { name: '卡片', exact: true })).toBeChecked();
    await page.getByRole('textbox', { name: entry.search, exact: true }).fill(entry.query);
    await expect(page.locator(entry.cards)).toHaveCount(1);
    await switchView(page, '表格');
    await expect(page.locator(entry.cards)).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: entry.query })).toHaveCount(1);
    await page
      .getByRole('textbox', { name: entry.search, exact: true })
      .fill('no-such-resource-zzzz');
    await expect(page.getByText(entry.empty, { exact: true })).toBeVisible();
    await switchView(page, '卡片');
    await expect(page.getByText(entry.empty, { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: entry.search, exact: true }).fill(entry.query);
    await expect(page.locator(entry.cards)).toHaveCount(1);
    // Native radio keyboard interaction must update the same view state.
    await page.getByRole('radio', { name: '卡片', exact: true }).press('ArrowRight');
    await expect(page.getByRole('radio', { name: '表格', exact: true })).toBeChecked();
    await page.reload();
    await expect(page.getByRole('radio', { name: '表格', exact: true })).toBeChecked();
    await page.goto(entry.path === '/mcp' ? '/skills' : '/mcp');
    await expect(page.getByRole('radio', { name: '卡片', exact: true })).toBeChecked();
    await page.goto(entry.path);
    await expect(page.getByRole('radio', { name: '表格', exact: true })).toBeChecked();
    await page.setViewportSize({ width: 390, height: 844 });
    await switchView(page, '卡片');
    await expect(page.locator(entry.cards).first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: `test-results/${entry.key}-cards-mobile.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

test('卡片操作与表格使用同一数据：数字人会话、MCP 工具/编辑/启停/删除、技能详情/编辑', async ({
  page,
}) => {
  await page.goto('/');
  await switchView(page, '表格');
  await page.getByRole('button', { name: '打开需求分析师的会话', exact: true }).click();
  await expect(page.getByLabel('消息内容', { exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '关闭对话', exact: true }).click();

  const id = 'card-' + crypto.randomUUID().slice(0, 8);
  const initial = await (await page.request.get('/api/mcp')).json();
  const saved = await page.request.post('/api/mcp', {
    data: {
      name: '卡片资料服务',
      expectedRevision: initial.revision,
      workerIds: [],
      config: {
        id,
        transport: 'stdio',
        command: 'node',
        args: ['mcp-servers/reference/src/index.mjs'],
        envRefs: {},
        enabled: true,
        allowedTools: ['read_note'],
        timeoutMs: 10000,
      },
    },
  });
  expect(saved.status()).toBe(201);
  await page.goto('/mcp');
  const card = page.locator(`[data-mcp-id="${id}"]`);
  await expect(card).toContainText('已验证');
  await card.getByRole('button', { name: '查看工具', exact: true }).click();
  const tools = page.getByRole('dialog');
  await expect(tools).toContainText('read_note');
  await tools.getByRole('button', { name: 'Close', exact: true }).click();
  await card.getByRole('button', { name: '编辑 卡片资料服务', exact: true }).click();
  const editor = page.locator('.mcp-editor .ant-drawer-content');
  await editor.getByLabel(/服务名称/).fill('卡片资料服务 已编辑');
  await editor.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(card).toContainText('卡片资料服务 已编辑');
  await card.getByRole('switch').click();
  await expect(card).toContainText('已停用');
  await switchView(page, '表格');
  const row = page.getByRole('row').filter({ hasText: id });
  await expect(row).toContainText('已停用');
  await expect(row).toContainText('卡片资料服务 已编辑');
  await switchView(page, '卡片');
  await card.getByRole('button', { name: '删除', exact: true }).click();
  await page
    .getByRole('tooltip')
    .getByRole('button', { name: /^删\s*除$/ })
    .click();
  await expect(card).toHaveCount(0);

  await page.goto('/skills');
  const skill = page.locator('[data-skill-id="requirement-analysis"]');
  await skill.getByRole('button', { name: '查看技能 需求分析', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '技能详情', exact: true });
  await expect(detail).toContainText('requirement-analysis');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await skill.getByRole('button', { name: '编辑技能 需求分析', exact: true }).click();
  const skillEditor = page.locator('.skill-editor .ant-drawer-content');
  await expect(skillEditor.getByLabel('SKILL.md', { exact: true })).toHaveValue(
    /name: requirement-analysis/,
  );
  await skillEditor.getByRole('button', { name: /^取\s*消$/ }).click();
});

test('浏览器存储不可用时仍可切换展示方式', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, 'getItem', {
      value: () => {
        throw new Error('storage unavailable');
      },
    });
    Object.defineProperty(Storage.prototype, 'setItem', {
      value: () => {
        throw new Error('storage unavailable');
      },
    });
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/mcp');
  await expect(page.locator('.mcp-service-card').first()).toBeVisible();
  await switchView(page, '表格');
  await expect(page.getByRole('table')).toBeVisible();
  await switchView(page, '卡片');
  await expect(page.locator('.mcp-service-card').first()).toBeVisible();
  expect(errors).toEqual([]);
});
