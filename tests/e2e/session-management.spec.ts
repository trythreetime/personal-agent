import { expect, test, type Page } from '@playwright/test';
import type { TaskDto } from '../../packages/contracts/src/index.js';

const workerId = 'requirements-analyst';
async function submit(page: Page, input: string, sessionId?: string) {
  const response = await page.request.post('/api/tasks', {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    data: { workerId, input, sessionId },
  });
  expect(response.status()).toBe(202);
  const task: TaskDto = await response.json();
  await expect
    .poll(async () => (await (await page.request.get('/api/tasks/' + task.id)).json()).run.status, {
      intervals: [100, 150, 200],
    })
    .toBe('succeeded');
  return task;
}
async function action(page: Page, title: string, operation: string) {
  await page.getByRole('button', { name: '会话操作 ' + title, exact: true }).click();
  await page.getByRole('menuitem', { name: operation }).click();
}
test('会话重命名、置顶、搜索与手机删除，历史仍只读可见', async ({ page }) => {
  const unique = crypto.randomUUID().slice(0, 8);
  const original = '原始标题' + unique;
  const title = '项目文档' + unique;
  const first = await submit(page, original);
  await submit(page, '第二会话' + unique);
  await page.goto('/?worker=' + workerId + '&session=' + first.sessionId);
  await action(page, original, '重命名');
  const modal = page.getByRole('dialog', { name: '重命名会话', exact: true });
  const input = modal.getByRole('textbox');
  await input.fill('  ');
  await expect(modal.getByRole('button', { name: /保\s*存/ })).toBeDisabled();
  await input.fill(title);
  await modal.getByRole('button', { name: /保\s*存/ }).click();
  await expect(page.locator('.chat-heading h3')).toHaveText(title);
  await expect(page.locator('.user-bubble')).toHaveText(original);
  await action(page, title, '置顶会话');
  const pinned = page.locator('[data-session-id="' + first.sessionId + '"] .pin-marker');
  await expect(pinned).toBeVisible();
  await page.reload();
  await expect(pinned).toBeVisible();
  await expect(page.locator('.session-item').first()).toContainText(title);
  await page.getByPlaceholder('搜索会话标题').fill('第二会话' + unique);
  await expect(page.locator('.session-item')).toHaveCount(1);
  await expect(page.locator('.session-item')).toContainText('第二会话');
  await expect(page.locator('.chat-heading h3')).toHaveText(title);
  await page.getByPlaceholder('搜索会话标题').fill('');
  await action(page, title, '取消置顶');
  await expect(pinned).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开会话列表' }).click();
  await page.getByPlaceholder('搜索会话标题').fill(title);
  await expect(page.locator('.session-item')).toHaveCount(1);
  await action(page, title, '删除会话');
  const deletion = page.getByRole('dialog', { name: '删除会话', exact: true });
  await expect(deletion).toContainText('执行记录');
  await deletion.getByRole('button', { name: '取消', exact: true }).click();
  await action(page, title, '删除会话');
  await deletion.getByRole('button', { name: '确认删除' }).click();
  await expect(page.locator('.chat-heading h3')).toHaveText('新会话');
  await page.goto('/tasks/' + first.id);
  await expect(page.locator('.chat-heading h3')).toHaveText(title);
  await expect(page.getByText('会话已删除，仅可查看历史。')).toBeVisible();
  await expect(page.getByLabel('消息内容')).toBeDisabled();
  await expect(page.locator('.user-bubble')).toHaveText(original);
  await page.getByRole('button', { name: '打开会话列表' }).click();
  await page.getByPlaceholder('搜索会话标题').fill(title);
  await expect(page.getByText('没有匹配的会话')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});
test('执行记录组合筛选、翻页与刷新后跨 20 轮定位，加载更新消息和返回最新', async ({ page }) => {
  test.setTimeout(60000);
  const code = crypto.randomUUID().slice(0, 8);
  const first = await submit(page, code + ' 开始 查询示例资料');
  for (let i = 2; i <= 21; i++)
    await submit(page, code + ' 第' + i + '轮 查询示例资料', first.sessionId);
  await page.goto('/history');
  await page.getByPlaceholder('搜索消息、回复或文件名').fill(code);
  const filters = page.locator('.history-filters');
  await filters.locator('.ant-select').first().click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByTitle('需求分析师 · ' + workerId, { exact: true })
    .click();
  await filters.locator('.ant-select').last().click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByTitle('执行失败', { exact: true })
    .click();
  await expect(page.getByText('没有匹配的执行记录')).toBeVisible();
  await filters.locator('.ant-select').last().click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('已完成', { exact: true }).click();
  for (const placeholder of ['开始日期', '结束日期']) {
    await page.getByPlaceholder(placeholder).click();
    const today = page.locator('.ant-picker-today-btn:visible');
    await today.click({ timeout: 5000 });
    await expect(today).toHaveCount(0);
    await expect(page.getByPlaceholder(placeholder)).not.toHaveValue('');
  }
  await expect(page.locator('.history-pagination')).toContainText('共 21 条');
  await page.locator('.ant-pagination-item-3').click();
  const link = page.locator('a.task-link[href="/tasks/' + first.id + '"]');
  await expect(link).toBeVisible();
  await page.screenshot({ path: 'test-results/history-filtered.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({ path: 'test-results/history-filtered-mobile.png' });
  await link.click();
  const target = page.locator('[data-task-id="' + first.id + '"].focused-turn');
  await expect(target).toBeInViewport();
  await expect(page.locator('.conversation-turn')).toHaveCount(20);
  await page.reload();
  await expect(target).toBeInViewport();
  await page.getByRole('button', { name: '加载更新的消息' }).click();
  await expect(page.locator('.conversation-turn')).toHaveCount(21);
  await expect(page.locator('.user-bubble').last()).toContainText('第21轮');
  await page.reload();
  await page.getByRole('button', { name: '返回最新消息' }).click();
  await expect(page.getByLabel('消息内容')).toBeEnabled();
  await expect(page.locator('.conversation-turn')).toHaveCount(20);
  await page.getByRole('button', { name: '加载更早的消息' }).click();
  await expect(page.locator('.user-bubble').first()).toHaveText(first.input);
});
test('失败重试确认、错误反馈和网络重试复用同一提交标识（模拟失败响应）', async ({ page }) => {
  const latest = await submit(page, '重试后的新记录');
  const failedId = crypto.randomUUID();
  const keys: string[] = [];
  await page.route('**/api/tasks?*', (route) => {
    if (new URL(route.request().url()).searchParams.has('sessionId')) return route.continue();
    return route.fulfill({
      json: {
        total: 1,
        items: [
          { ...latest, id: failedId, input: '失败请求', run: { ...latest.run, status: 'failed' } },
        ],
      },
    });
  });
  await page.route('**/api/tasks/' + failedId + '/retry', (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) return route.abort();
    return route.fulfill({ status: 202, json: latest });
  });
  await page.goto('/history');
  const retryButton = page.getByRole('button', { name: /^重\s*试$/ });
  await retryButton.click();
  const modal = page.getByRole('dialog', { name: '重试失败任务', exact: true });
  await expect(modal).toContainText('原失败记录保留');
  await modal.getByRole('button', { name: /取\s*消/ }).click();
  expect(keys).toHaveLength(0);
  await retryButton.click();
  await modal.getByRole('button', { name: '确认重试' }).click();
  await expect(modal).toContainText('连接失败');
  await modal.getByRole('button', { name: '确认重试' }).click();
  await expect(page.locator('[data-task-id="' + latest.id + '"]')).toBeVisible();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test('其他窗口更新标题后旧确认会冲突，远端删除后正在查看的会话自动变为只读', async ({ page }) => {
  const title = '多窗口验收' + crypto.randomUUID().slice(0, 8);
  const task = await submit(page, title);
  await page.goto('/?worker=' + workerId + '&session=' + task.sessionId);
  await action(page, title, '删除会话');
  const modal = page.getByRole('dialog', { name: '删除会话', exact: true });
  const url = '/api/sessions/' + task.sessionId;
  const renamed = title + ' 新标题';
  expect(
    (
      await page.request.patch(url, { data: { workerId, expectedRevision: 0, title: renamed } })
    ).ok(),
  ).toBe(true);
  await modal.getByRole('button', { name: '确认删除' }).click();
  await expect(modal).toContainText('会话已变化');
  await modal.getByRole('button', { name: '刷新范围' }).click();
  await expect(modal).toContainText(renamed);
  await modal.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.chat-heading h3')).toHaveText(renamed);
  expect((await page.request.delete(url, { data: { workerId, expectedRevision: 1 } })).ok()).toBe(
    true,
  );
  await expect(page.getByText('会话已删除，仅可查看历史。')).toBeVisible({ timeout: 8000 });
  await expect(page.getByLabel('消息内容')).toBeDisabled();
});
