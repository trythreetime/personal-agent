import { expect, test, type Page, type Locator } from '@playwright/test';
import { modelServer } from '../fixtures/model-server.js';
async function switchView(page: Page, name: '卡片' | '表格') {
  await page
    .locator('label')
    .filter({ has: page.getByRole('radio', { name, exact: true }) })
    .click();
}
async function expectActionLayout(card: Locator) {
  const actions = [
    card.getByRole('button', { name: /^编辑模型 / }),
    card.getByRole('button', { name: /^测试模型 / }),
    card.getByRole('button', { name: /^(停用|启用)模型 / }),
    card.getByRole('button', { name: /^取消接入模型 / }),
  ];
  await expect
    .poll(async () => {
      const boxes = await Promise.all(actions.map((action) => action.boundingBox()));
      const separated = boxes.every(
        (box, index) =>
          box && (index === 0 || boxes[index - 1]!.x + boxes[index - 1]!.width <= box.x),
      );
      const textFits = await Promise.all(
        actions.map((action) =>
          action.evaluate((button) => {
            const bounds = button.getBoundingClientRect();
            const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = text.nextNode())) {
              if (!node.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const label = range.getBoundingClientRect();
              if (label.left < bounds.left - 1 || label.right > bounds.right + 1) return false;
            }
            return true;
          }),
        ),
      );
      return separated && textFits.every(Boolean);
    })
    .toBe(true);
}
async function chooseModel(page: Page, input: Locator, id: string) {
  const options = await (await page.request.get('/api/worker-options')).json();
  await input.press('ArrowDown');
  await expect(page.locator('.ant-select-dropdown:visible')).toBeVisible();
  let found = false;
  for (let attempt = 0; attempt <= options.models.length; attempt++) {
    const active = await input.getAttribute('aria-activedescendant');
    if (active && (await page.locator(`[id="${active}"]`).textContent()) === id) {
      found = true;
      break;
    }
    await input.press('ArrowUp');
  }
  expect(found).toBe(true);
  await input.press('Enter');
}
async function createProvider(page: Page, name: string, url: string) {
  const list = await (await page.request.get('/api/model-providers')).json();
  const id = 'provider-' + crypto.randomUUID().slice(0, 8);
  const result = await page.request.post('/api/model-providers', {
    data: {
      id,
      name,
      provider: 'openai-compatible',
      protocol: 'chat_completions',
      baseURL: url,
      enabled: true,
      credentialMode: 'managed',
      apiKey: 'browser-fixture-key',
      expectedRevision: list.revision,
    },
  });
  expect(result.status()).toBe(201);
  return result.json();
}
const drawerFor = (page: Page) => page.locator('.provider-models .ant-drawer-content');
const providerEditor = (page: Page) => page.locator('.provider-editor .ant-modal-content');
const importEditor = (page: Page) => page.locator('.provider-import .ant-modal-content');
const modelEditor = (page: Page) => page.locator('.provider-model-editor .ant-modal-content');
async function pickProtocol(page: Page, input: Locator, name: string) {
  await input.press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible').getByTitle(name, { exact: true }).click();
}

test('网页新增提供商、批量勾选两个模型、独立编辑与测试，数字人绑定后刷新恢复', async ({ page }) => {
  const server = await modelServer();
  try {
    const name = '提供商验收 ' + crypto.randomUUID().slice(0, 8);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/models');
    await page.getByRole('button', { name: '新增提供商', exact: true }).click();
    const editor = providerEditor(page);
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('请填写提供商名称');
    await editor.getByLabel('提供商名称', { exact: true }).fill(name);
    await editor.getByLabel('提供商接口地址', { exact: true }).fill(server.url);
    await editor.getByLabel('提供商 API Key', { exact: true }).fill('browser-provider-key');
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toBeHidden();
    const drawer = drawerFor(page);
    await expect(drawer).toContainText('暂无模型');
    await drawer.getByRole('button', { name: '获取模型', exact: true }).click();
    const importer = importEditor(page);
    await expect(importer).toContainText('fixture-model');
    await importer.getByLabel('搜索可用模型', { exact: true }).fill('reason');
    await expect(importer).toContainText('fixture-reasoner');
    await expect(importer.getByRole('row').filter({ hasText: 'fixture-model' })).toHaveCount(0);
    await importer.getByLabel('搜索可用模型', { exact: true }).clear();
    await importer
      .getByRole('row')
      .filter({ hasText: 'fixture-model' })
      .getByRole('checkbox')
      .check();
    await importer
      .getByRole('row')
      .filter({ hasText: 'fixture-reasoner' })
      .getByRole('checkbox')
      .check();
    await importer.getByRole('button', { name: '接入所选模型', exact: true }).click();
    await expect(importer).toBeHidden();
    const row = drawer.locator('[data-model-id]').filter({ hasText: 'fixture-model' });
    await expect(row).toContainText('Chat Completions · 继承');
    await expect(drawer.locator('[data-model-id]')).toHaveCount(2);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      await expectActionLayout(row);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await row.screenshot({
      path: 'test-results/provider-model-actions.png',
      animations: 'disabled',
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/model-providers/*/models/*/probe', async (route) => {
      await gate;
      await route.continue();
    });
    await row.getByRole('button', { name: '测试模型 fixture-model', exact: true }).click();
    try {
      await expect(
        row.getByRole('button', { name: '停用模型 fixture-model', exact: true }),
      ).toBeDisabled();
      await expectActionLayout(row);
    } finally {
      release();
    }
    await expect(row.getByRole('status')).toContainText('连接成功');
    await page.unrouteAll({ behavior: 'wait' });
    await row.getByRole('button', { name: '编辑模型 fixture-model', exact: true }).click();
    const model = modelEditor(page);
    await model.getByLabel('模型显示名称', { exact: true }).fill('网页模型 A');
    await model.getByLabel('最大输出 Token', { exact: true }).fill('8192');
    await model.getByRole('button', { name: '保存模型', exact: true }).click();
    await expect(model).toBeHidden();
    await expect(row).toContainText('8,192 输出上限');
    const id = await row.getAttribute('data-model-id');
    await drawer.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(importer).toContainText('已接入');
    await expect(
      importer.getByRole('row').filter({ hasText: 'fixture-model' }).getByRole('checkbox'),
    ).toBeDisabled();
    await importer.getByRole('button', { name: '取消', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 1000 });
    await expect.poll(() => drawer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({
      path: 'test-results/provider-models-mobile.png',
      animations: 'disabled',
    });
    await drawer.locator('.ant-drawer-close').click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByRole('button', { name: '新增数字人', exact: true }).click();
    const worker = page.locator('.worker-editor .ant-drawer-content'),
      workerId = 'provider-worker-' + crypto.randomUUID().slice(0, 8);
    await worker.getByLabel('数字人 ID', { exact: true }).fill(workerId);
    await worker.getByLabel('名称', { exact: true }).fill('提供商绑定验收');
    await worker.getByLabel('岗位', { exact: true }).fill('验收');
    await worker.getByLabel('用途说明', { exact: true }).fill('选择提供商下的模型');
    await worker.getByLabel('职责指令', { exact: true }).fill('输出结果');
    await chooseModel(page, worker.getByLabel('模型', { exact: true }), id!);
    await worker.getByRole('button', { name: '保存数字人', exact: true }).click();
    await expect(worker).toBeHidden();
    expect(
      (await (await page.request.get('/api/workers/' + workerId + '/config')).json()).modelId,
    ).toBe(id);
    await page.goto('/models');
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await page.getByRole('button', { name: '管理模型 ' + name, exact: true }).click();
    await expect(drawer.locator(`[data-model-id="${id}"]`)).toContainText('1 位数字人');
    expect(server.requests.map((request) => request.path)).toEqual([
      '/v1/models',
      '/v1/chat/completions',
      '/v1/models',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});

test('提供商卡片和表格共享连接配置，子模型协议可覆盖默认，停用提供商不改子模型启用选择', async ({
  page,
}) => {
  const server = await modelServer();
  try {
    const name = '协议连接 ' + crypto.randomUUID().slice(0, 8),
      provider = await createProvider(page, name, server.url);
    const result = await page.request.post(`/api/model-providers/${provider.id}/models/import`, {
      data: { models: ['fixture-model', 'fixture-reasoner'], expectedRevision: provider.revision },
    });
    expect(result.status()).toBe(200);
    await page.goto('/models');
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await switchView(page, '表格');
    const tableRow = page.getByRole('row').filter({ hasText: name });
    const editConnection = tableRow.getByRole('button', {
      name: '编辑提供商 ' + name,
      exact: true,
    });
    await expect(editConnection).toHaveClass(/\bant-btn-link\b/);
    await editConnection.click();
    const editor = providerEditor(page);
    await expect(editor.getByLabel('提供商 API Key', { exact: true })).toHaveValue('');
    await pickProtocol(page, editor.getByLabel('默认协议', { exact: true }), 'Responses');
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toBeHidden();
    const drawer = drawerFor(page),
      first = drawer.locator('[data-model-id]').filter({ hasText: 'fixture-model' }),
      second = drawer.locator('[data-model-id]').filter({ hasText: 'fixture-reasoner' });
    await expect(first).toContainText('Responses · 继承');
    await second.getByRole('button', { name: '编辑模型 fixture-reasoner', exact: true }).click();
    const model = modelEditor(page);
    await pickProtocol(page, model.getByLabel('接口协议', { exact: true }), 'Chat Completions');
    await model.getByRole('button', { name: '保存模型', exact: true }).click();
    await expect(model).toBeHidden();
    await expect(second).toContainText('Chat Completions · 独立设置');
    await second.getByRole('button', { name: '停用模型 fixture-reasoner', exact: true }).click();
    await expect(second).toContainText('已停用');
    await drawer.getByRole('button', { name: '编辑提供商', exact: true }).click();
    await editor.getByRole('switch', { name: '启用提供商', exact: true }).click();
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(first).toContainText('提供商停用');
    await expect(second).toContainText('已停用');
    await drawer.getByRole('button', { name: '编辑提供商', exact: true }).click();
    await editor.getByRole('switch', { name: '启用提供商', exact: true }).click();
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(first).toContainText('可用');
    await expect(second).toContainText('已停用');
    await drawer.locator('.ant-drawer-close').click();
    await page.reload();
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await expect(page.getByRole('row').filter({ hasText: name })).toContainText('1 / 2 已启用');
    await switchView(page, '卡片');
    await page.setViewportSize({ width: 390, height: 1000 });
    const card = page.locator(`[data-provider-id="${provider.id}"]`);
    for (const action of ['编辑提供商', '删除提供商']) {
      const button = card.getByRole('button', { name: action + ' ' + name, exact: true });
      await expect(button).toHaveClass(/\bant-btn-icon-only\b/);
      await expect(button).toHaveCSS('width', '32px');
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({ path: 'test-results/providers-mobile.png', animations: 'disabled' });
  } finally {
    await server.close();
  }
});

test('提供商编辑并发冲突保留输入，清除凭证作用于连接下多个模型', async ({ page }) => {
  const server = await modelServer();
  try {
    const name = '冲突连接 ' + crypto.randomUUID().slice(0, 8),
      provider = await createProvider(page, name, server.url);
    await page.request.post(`/api/model-providers/${provider.id}/models/import`, {
      data: { models: ['fixture-model', 'fixture-reasoner'], expectedRevision: provider.revision },
    });
    await page.goto('/models');
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await page.getByRole('button', { name: '编辑提供商 ' + name, exact: true }).click();
    const editor = providerEditor(page);
    await editor.getByLabel('提供商名称', { exact: true }).fill(name + ' 未保存');
    const current = await (await page.request.get('/api/model-providers/' + provider.id)).json();
    const {
      revision,
      models,
      ready,
      hasManagedKey,
      modelCount,
      enabledModelCount,
      workerCount,
      ...config
    } = current;
    expect(
      (
        await page.request.put('/api/model-providers/' + provider.id, {
          data: { ...config, name: name + ' 外部更新', expectedRevision: revision },
        })
      ).status(),
    ).toBe(200);
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toContainText('已变化');
    await expect(editor.getByLabel('提供商名称', { exact: true })).toHaveValue(name + ' 未保存');
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await page.reload();
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await page
      .getByRole('button', { name: '编辑提供商 ' + name + ' 外部更新', exact: true })
      .click();
    await editor.getByRole('checkbox', { name: '清除当前提供商凭证', exact: true }).check();
    await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(editor).toBeHidden();
    const drawer = drawerFor(page);
    await expect(drawer.locator('[data-model-id]')).toHaveCount(2);
    for (const row of await drawer.locator('[data-model-id]').all())
      await expect(row).toContainText('待配置');
    const detail = await (await page.request.get('/api/model-providers/' + provider.id)).json();
    expect(detail.hasManagedKey).toBe(false);
    expect(JSON.stringify(detail)).not.toContain('browser-fixture-key');
  } finally {
    await server.close();
  }
});

test('获取失败可手动接入模型，关闭窗口撤销旧请求，空列表有回退提示', async ({ page }) => {
  const server = await modelServer({ status: 404 });
  try {
    const name = '手动连接 ' + crypto.randomUUID().slice(0, 8),
      provider = await createProvider(page, name, server.url);
    await page.goto('/models');
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await page.getByRole('button', { name: '管理模型 ' + name, exact: true }).click();
    const drawer = drawerFor(page),
      importer = importEditor(page);
    await drawer.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(importer.getByRole('alert')).toContainText('请手动填写模型名称');
    await importer.getByRole('button', { name: '取消', exact: true }).click();
    await drawer.getByRole('button', { name: '手动添加模型', exact: true }).click();
    const model = modelEditor(page);
    await model.getByLabel('模型显示名称', { exact: true }).fill('手动模型');
    await model.getByLabel('模型名称', { exact: true }).fill('custom/manual-model');
    await model.getByRole('button', { name: '保存模型', exact: true }).click();
    await expect(model).toBeHidden();
    await expect(drawer).toContainText('custom/manual-model');
    let release!: () => void, enter!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        enter = resolve;
      });
    await page.route('**/api/model-providers/discover', async (route) => {
      enter();
      await gate;
      await route.fulfill({ json: { items: ['stale-model'] } });
    });
    await drawer.getByRole('button', { name: '获取模型', exact: true }).click();
    await started;
    await importer.getByRole('button', { name: '取消', exact: true }).click();
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await page.route('**/api/model-providers/discover', (route) =>
      route.fulfill({ json: { items: [] } }),
    );
    await drawer.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(importer).toContainText('未返回可用模型');
    await expect(importer).not.toContainText('stale-model');
    await expect(
      importer.getByRole('button', { name: '接入所选模型', exact: true }),
    ).toBeDisabled();
    await importer.getByRole('button', { name: '取消', exact: true }).click();
    await drawer.locator('.ant-drawer-close').click();
    await page.reload();
    expect(
      (await (await page.request.get('/api/model-providers/' + provider.id)).json()).models[0]
        .model,
    ).toBe('custom/manual-model');
  } finally {
    await server.close();
  }
});

test('数字人按提供商分组搜索具体模型，旧绑定明确显示原始模型名，同名模型可切换并刷新恢复', async ({
  page,
}) => {
  const suffix = crypto.randomUUID().slice(0, 8),
    nameA = '账号甲 ' + suffix,
    nameB = '账号乙 ' + suffix;
  const sharedModel = 'shared-model-' + suffix;
  const a = await createProvider(page, nameA, 'http://127.0.0.1:1/v1');
  const b = await createProvider(page, nameB, 'http://127.0.0.1:1/v1');
  const modelIds: string[] = [];
  for (const provider of [a, b]) {
    const list = await (await page.request.get('/api/model-providers')).json();
    const response = await page.request.post(`/api/model-providers/${provider.id}/models/import`, {
      data: { models: [sharedModel], expectedRevision: list.revision },
    });
    expect(response.status()).toBe(200);
    modelIds.push((await response.json()).models[0].id);
  }
  const detail = await (await page.request.get('/api/model-providers/' + b.id)).json();
  const { effectiveProtocol, ready, workerCount, ...config } = detail.models[0];
  expect(
    (
      await page.request.put(`/api/model-providers/${b.id}/models/${config.id}`, {
        data: { ...config, name: '自定义别名 ' + suffix, expectedRevision: detail.revision },
      })
    ).status(),
  ).toBe(200);
  const original = await (
    await page.request.get('/api/workers/requirements-analyst/config')
  ).json();
  const choices = await (await page.request.get('/api/worker-options')).json();
  const previous = choices.models.find((model: { id: string }) => model.id === original.modelId);
  await page.goto('/');
  await page.getByRole('button', { name: '编辑数字人 ' + original.name, exact: true }).click();
  const editor = page.locator('.worker-editor .ant-drawer-content'),
    model = editor.getByLabel('模型', { exact: true });
  await expect(editor.locator('#worker-model').locator('..').locator('..')).toContainText(
    previous.model,
  );
  expect(
    (await (await page.request.get('/api/workers/requirements-analyst/config')).json()).modelId,
  ).toBe(original.modelId);
  await model.fill(nameA);
  const dropdown = page.locator('.worker-model-dropdown:visible');
  await expect(dropdown.locator('.ant-select-item-group')).toHaveText([nameA]);
  await expect(dropdown).toContainText(sharedModel);
  await dropdown.getByTitle(nameA + ' / ' + sharedModel, { exact: true }).click();
  await model.fill(sharedModel);
  await expect(dropdown.locator('.ant-select-item-group')).toHaveText([nameA, nameB]);
  await model.fill('自定义别名 ' + suffix);
  await expect(dropdown.locator('.ant-select-item-group')).toHaveText([nameB]);
  await expect(dropdown).toContainText(sharedModel);
  await expect(dropdown).toContainText('自定义别名 ' + suffix);
  await dropdown.getByTitle(nameB + ' / ' + sharedModel, { exact: true }).click();
  await editor.getByRole('button', { name: '保存数字人', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(
    (await (await page.request.get('/api/workers/requirements-analyst/config')).json()).modelId,
  ).toBe(modelIds[1]);
  await page.reload();
  await page.getByRole('button', { name: '编辑数字人 ' + original.name, exact: true }).click();
  await expect(model.locator('..').locator('..')).toContainText(nameB + ' / ' + sharedModel);
  await page.setViewportSize({ width: 390, height: 1000 });
  await model.scrollIntoViewIfNeeded();
  await model.fill(sharedModel);
  await expect(dropdown.locator('.ant-select-item-group')).toHaveText([nameA, nameB]);
  await expect.poll(() => dropdown.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({
    path: 'test-results/worker-model-selection-mobile.png',
    animations: 'disabled',
  });
  await model.press('Escape');
  await expect(editor).toBeHidden();
});

test('刷新期间打开的旧模型表单保留原修订，不能覆盖其他窗口已保存的修改', async ({ page }) => {
  const name = '并发表单 ' + crypto.randomUUID().slice(0, 8);
  const provider = await createProvider(page, name, 'http://127.0.0.1:1/v1');
  const imported = await page.request.post(`/api/model-providers/${provider.id}/models/import`, {
    data: { models: ['concurrent-model'], expectedRevision: provider.revision },
  });
  expect(imported.status()).toBe(200);
  const detail = await imported.json(),
    child = detail.models[0];
  await page.goto('/models');
  await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
  await page.getByRole('button', { name: '管理模型 ' + name, exact: true }).click();
  const drawer = drawerFor(page),
    row = drawer.locator(`[data-model-id="${child.id}"]`);
  await expect(row).toContainText('concurrent-model');
  const { effectiveProtocol, ready, workerCount, ...config } = child;
  const externalName = '其他窗口已保存',
    draftName = '当前窗口草稿';
  expect(
    (
      await page.request.put(`/api/model-providers/${provider.id}/models/${child.id}`, {
        data: { ...config, name: externalName, expectedRevision: detail.revision },
      })
    ).status(),
  ).toBe(200);
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  await page.route('**/api/model-providers/' + provider.id, async (route) => {
    const response = await route.fetch();
    enter();
    await gate;
    await route.fulfill({ response });
  });
  try {
    await drawer.getByRole('button', { name: /^刷\s*新$/ }).click();
    await started;
    await row.getByRole('button', { name: '编辑模型 concurrent-model', exact: true }).click();
    const editor = modelEditor(page);
    await editor.getByLabel('模型显示名称', { exact: true }).fill(draftName);
    release();
    await expect(row).toContainText(externalName);
    await editor.getByRole('button', { name: '保存模型', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('已变化');
    await expect(editor.getByLabel('模型显示名称', { exact: true })).toHaveValue(draftName);
    expect(
      (await (await page.request.get('/api/model-providers/' + provider.id)).json()).models[0].name,
    ).toBe(externalName);
  } finally {
    release();
  }
});

test('连接变更清除旧测试结果，迟到的刷新不能覆盖新保存的模型', async ({ page }) => {
  const server = await modelServer();
  let release: (() => void) | undefined;
  try {
    const name = '刷新保护 ' + crypto.randomUUID().slice(0, 8),
      provider = await createProvider(page, name, server.url);
    const imported = await page.request.post(`/api/model-providers/${provider.id}/models/import`, {
      data: { models: ['fixture-model'], expectedRevision: provider.revision },
    });
    expect(imported.status()).toBe(200);
    const child = (await imported.json()).models[0];
    await page.goto('/models');
    await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
    await page.getByRole('button', { name: '管理模型 ' + name, exact: true }).click();
    const drawer = drawerFor(page),
      row = drawer.locator(`[data-model-id="${child.id}"]`);
    await row.getByRole('button', { name: '测试模型 fixture-model', exact: true }).click();
    await expect(row.getByRole('status')).toContainText('连接成功');
    await drawer.getByRole('button', { name: '编辑提供商', exact: true }).click();
    const providerForm = providerEditor(page);
    await providerForm.getByLabel('提供商 API Key', { exact: true }).fill('updated-browser-key');
    await providerForm.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(providerForm).toBeHidden();
    await expect(row.getByRole('status')).toHaveCount(0);
    let enter!: () => void,
      first = true;
    const started = new Promise<void>((resolve) => {
        enter = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    await page.route('**/api/model-providers/' + provider.id, async (route) => {
      if (!first) {
        await route.continue();
        return;
      }
      first = false;
      const response = await route.fetch();
      enter();
      await gate;
      await route.fulfill({ response });
    });
    await drawer.getByRole('button', { name: /^刷\s*新$/ }).click();
    await started;
    await row.getByRole('button', { name: '编辑模型 fixture-model', exact: true }).click();
    const editor = modelEditor(page);
    await editor.getByLabel('模型显示名称', { exact: true }).fill('保存后的新名称');
    await editor.getByRole('button', { name: '保存模型', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(row).toContainText('保存后的新名称');
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().endsWith('/api/model-providers/' + provider.id),
    );
    release!();
    await (await delivered).finished();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await expect(row.locator('.model-heading')).toContainText('保存后的新名称');
    expect(
      (await (await page.request.get('/api/model-providers/' + provider.id)).json()).models[0].name,
    ).toBe('保存后的新名称');
  } finally {
    release?.();
    await server.close();
  }
});

test('卡片和表格预览提供商删除，抽屉在绑定或确认过期时阻止取消接入', async ({ page }) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const name = '删除验收 ' + suffix;
  const provider = await createProvider(page, name, 'http://127.0.0.1:1/v1');
  const base = '/api/model-providers/' + provider.id;
  const imported = await page.request.post(base + '/models/import', {
    data: { models: ['removable-model'], expectedRevision: provider.revision },
  });
  expect(imported.status()).toBe(200);
  const modelId = (await imported.json()).models[0].id;
  const workerId = 'model-deletion-' + suffix;
  const workerName = '删除阻塞验收 ' + suffix;
  const template = await (
    await page.request.get('/api/workers/requirements-analyst/config')
  ).json();
  const config = {
    id: workerId,
    name: workerName,
    role: template.role,
    description: template.description,
    instructions: template.instructions,
    permissionPolicyId: template.permissionPolicyId,
    modelId,
    skillIds: [],
    mcpServerIds: [],
    status: 'disabled',
    expectedRevision: template.revision,
  };
  expect((await page.request.post('/api/workers', { data: config })).status()).toBe(201);

  await page.goto('/models');
  await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
  const card = page.locator(`[data-provider-id="${provider.id}"]`);
  const providerDelete = card.getByRole('button', { name: '删除提供商 ' + name });
  await providerDelete.click();
  const providerDialog = page.getByRole('dialog', { name: '删除提供商', exact: true });
  await expect(providerDialog).toContainText('当前接入 1 个模型');
  await expect(providerDialog.getByRole('button', { name: '确认删除' })).toBeDisabled();
  await providerDialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(card).toBeVisible();

  await card.getByRole('button', { name: '管理模型 ' + name }).click();
  const drawer = drawerFor(page);
  const modelDelete = drawer.getByRole('button', { name: '取消接入模型 removable-model' });
  await modelDelete.click();
  const dialog = page.getByRole('dialog', { name: '取消接入模型', exact: true });
  const confirm = dialog.getByRole('button', { name: '确认取消接入', exact: true });
  await expect(dialog).toContainText(workerName + '（已停用）');
  await expect(confirm).toBeDisabled();
  const worker = await (await page.request.get('/api/workers/' + workerId + '/config')).json();
  expect(
    (
      await page.request.put('/api/workers/' + workerId, {
        data: { ...config, modelId: 'deepseek', expectedRevision: worker.revision },
      })
    ).status(),
  ).toBe(200);

  const refresh = dialog.getByRole('button', { name: '刷新范围', exact: true });
  await refresh.click();
  await expect(confirm).toBeEnabled();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(modelDelete).toBeVisible();
  expect((await (await page.request.get(base)).json()).models[0].id).toBe(modelId);

  await modelDelete.click();
  await expect(confirm).toBeEnabled();
  const detail = await (await page.request.get(base)).json();
  const { effectiveProtocol, ready, workerCount, ...model } = detail.models[0];
  expect(
    (
      await page.request.put(base + '/models/' + modelId, {
        data: { ...model, enabled: false, expectedRevision: detail.revision },
      })
    ).status(),
  ).toBe(200);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('已变化');
  await expect(confirm).toBeDisabled();
  await refresh.click();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(drawer).toContainText('暂无模型');
  const options = await (await page.request.get('/api/worker-options')).json();
  expect(options.models.map((item: { id: string }) => item.id)).not.toContain(modelId);
  await drawer.locator('.ant-drawer-close').click();

  await switchView(page, '表格');
  await page
    .getByRole('row')
    .filter({ hasText: name })
    .getByRole('button', { name: '删除提供商 ' + name })
    .click();
  await expect(providerDialog).toContainText('当前接入 0 个模型');
  await providerDialog.getByRole('button', { name: '确认删除' }).click();
  await expect(providerDialog).toBeHidden();
  await page.reload();
  await page.getByRole('textbox', { name: '搜索提供商', exact: true }).fill(name);
  await expect(page.getByText('暂无匹配的提供商')).toBeVisible();
  expect((await page.request.get(base)).status()).toBe(404);
});
