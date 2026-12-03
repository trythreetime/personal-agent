<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Form,
  FormItem,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
} from 'ant-design-vue';
import {
  providerModelWriteSchema,
  type ModelDiscoveryResult,
  type ModelProviderDetailDto,
  type ModelProbeResult,
  type ProviderModelConfig,
  type ProviderModelDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';
import ModelActions from './ModelActions.vue';
import ModelDeletion from './ModelDeletion.vue';
const props = defineProps<{ providerId: string; revision: number }>();
const emit = defineEmits<{ close: []; changed: []; edit: [] }>();
const data = ref<ModelProviderDetailDto>(),
  loading = ref(true),
  error = ref(''),
  search = ref('');
const saving = ref(false),
  testing = ref(false),
  statuses = ref<Record<string, string>>({});
const editorOpen = ref(false),
  editingId = ref<string>(),
  form = ref<ProviderModelConfig>();
const modelError = ref('');
const deletion = ref<ProviderModelDto>();
const editingRevision = ref(0);
const importing = ref(false),
  fetching = ref(false),
  importingError = ref(''),
  available = ref<string[]>([]),
  selected = ref<string[]>([]),
  discoverySearch = ref('');
let discoveryController: AbortController | undefined;
let discoveryVersion = 0;
const base = computed(() => '/model-providers/' + encodeURIComponent(props.providerId));
const filtered = computed(
  () =>
    data.value?.models.filter((model) =>
      (model.name + ' ' + model.model).toLowerCase().includes(search.value.trim().toLowerCase()),
    ) ?? [],
);
const discovered = computed(() =>
  available.value
    .filter((id) => id.toLowerCase().includes(discoverySearch.value.trim().toLowerCase()))
    .map((id) => ({ id, added: data.value?.models.some((model) => model.model === id) ?? false })),
);
const selection = computed(() => ({
  selectedRowKeys: selected.value,
  onChange: (keys: (string | number)[]) => {
    selected.value = keys.map(String);
  },
  getCheckboxProps: (record: { added: boolean }) => ({ disabled: record.added }),
  preserveSelectedRowKeys: true,
}));
let loadVersion = 0;
let probeVersion = 0;
function clearTestResults() {
  probeVersion++;
  statuses.value = {};
}
function applyDetail(value: ModelProviderDetailDto) {
  loadVersion++;
  data.value = value;
  loading.value = false;
  clearTestResults();
}
function removed(value: ModelProviderDetailDto) {
  deletion.value = undefined;
  applyDetail(value);
  emit('changed');
}
async function load() {
  const version = ++loadVersion;
  loading.value = true;
  error.value = '';
  clearTestResults();
  try {
    const value = await api<ModelProviderDetailDto>(base.value);
    if (version === loadVersion) applyDetail(value);
  } catch (e) {
    if (version === loadVersion) error.value = describeError(e);
  } finally {
    if (version === loadVersion) loading.value = false;
  }
}
watch(() => [props.providerId, props.revision], load, { immediate: true });
function closeDiscovery() {
  discoveryVersion++;
  discoveryController?.abort();
  fetching.value = false;
  importing.value = false;
}
onBeforeUnmount(() => {
  loadVersion++;
  clearTestResults();
  closeDiscovery();
});
async function discover() {
  if (!data.value) return;
  closeDiscovery();
  importing.value = true;
  fetching.value = true;
  importingError.value = '';
  available.value = [];
  selected.value = [];
  discoverySearch.value = '';
  const version = discoveryVersion,
    controller = new AbortController();
  discoveryController = controller;
  const provider = data.value;
  try {
    const result = await api<ModelDiscoveryResult>('/model-providers/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        id: provider.id,
        baseURL: provider.baseURL,
        credentialMode: provider.credentialMode,
        envKeyRef: provider.envKeyRef,
      }),
    });
    if (version === discoveryVersion) available.value = result.items;
  } catch (e) {
    if (version === discoveryVersion) importingError.value = describeError(e);
  } finally {
    if (version === discoveryVersion) fetching.value = false;
  }
}
async function importSelected() {
  if (!data.value) return;
  saving.value = true;
  importingError.value = '';
  try {
    const next = await api<ModelProviderDetailDto>(base.value + '/models/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ models: selected.value, expectedRevision: data.value.revision }),
    });
    closeDiscovery();
    applyDetail(next);
    emit('changed');
  } catch (e) {
    importingError.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
function editModel(model?: ProviderModelDto) {
  editingRevision.value = data.value?.revision ?? 0;
  editingId.value = model?.id;
  modelError.value = '';
  form.value = model
    ? {
        id: model.id,
        providerId: props.providerId,
        name: model.name,
        model: model.model,
        maxOutputTokens: model.maxOutputTokens,
        thinkingMode: model.thinkingMode,
        protocol: model.protocol,
        enabled: model.enabled,
      }
    : {
        id: 'model-' + crypto.randomUUID(),
        providerId: props.providerId,
        name: '',
        model: '',
        enabled: true,
        maxOutputTokens: 4096,
      };
  editorOpen.value = true;
}
async function saveModel() {
  const input = providerModelWriteSchema.safeParse({
    ...form.value,
    expectedRevision: editingRevision.value,
  });
  if (!input.success) {
    modelError.value = '请填写显示名称、模型名称及有效的输出上限。';
    return;
  }
  saving.value = true;
  modelError.value = '';
  try {
    const next = await api<ModelProviderDetailDto>(
      base.value + '/models' + (editingId.value ? '/' + encodeURIComponent(editingId.value) : ''),
      {
        method: editingId.value ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input.data),
      },
    );
    editorOpen.value = false;
    applyDetail(next);
    emit('changed');
  } catch (e) {
    modelError.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
async function toggle(model: ProviderModelDto) {
  if (!data.value) return;
  saving.value = true;
  error.value = '';
  try {
    const { effectiveProtocol: _, ready: __, workerCount: ___, ...config } = model;
    const next = await api<ModelProviderDetailDto>(
      base.value + '/models/' + encodeURIComponent(model.id),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...config,
          enabled: !model.enabled,
          expectedRevision: data.value.revision,
        }),
      },
    );
    applyDetail(next);
    emit('changed');
  } catch (e) {
    error.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
async function probe(model: ProviderModelDto) {
  const version = probeVersion;
  delete statuses.value[model.id];
  testing.value = true;
  try {
    const result = await api<ModelProbeResult>(
      base.value + '/models/' + encodeURIComponent(model.id) + '/probe',
      { method: 'POST' },
    );
    if (version === probeVersion) statuses.value[model.id] = `连接成功 · ${result.latencyMs} ms`;
  } catch (e) {
    if (version === probeVersion) statuses.value[model.id] = describeError(e);
  } finally {
    testing.value = false;
  }
}
</script>
<template>
  <Drawer
    :open="true"
    :title="data ? data.name + ' · 模型' : '提供商模型'"
    width="min(860px, 100vw)"
    root-class-name="provider-models"
    :mask-closable="!saving && !testing && !deletion"
    :closable="!saving && !testing && !deletion"
    :keyboard="!saving && !testing && !deletion"
    @close="emit('close')"
  >
    <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
    <div v-if="loading && !data" class="collection-empty"><Spin /></div>
    <template v-if="data">
      <div class="provider-connection">
        <span>{{ data.baseURL }}</span
        ><Button
          type="link"
          size="small"
          :disabled="saving || testing"
          @click="
            closeDiscovery();
            emit('edit');
          "
          >编辑提供商</Button
        >
      </div>
      <Alert
        v-if="!data.ready"
        type="warning"
        :message="
          !data.enabled
            ? '提供商已停用，其下模型不会用于新任务。'
            : '请先编辑提供商并配置凭证，模型可提前接入。'
        "
        show-icon
        class="page-alert"
      />
      <div class="model-toolbar">
        <Input
          v-model:value="search"
          allow-clear
          aria-label="搜索提供商模型"
          placeholder="搜索模型"
        /><Space wrap :size="8"
          ><Button type="primary" :disabled="saving || testing" @click="discover">获取模型</Button
          ><Button :disabled="saving || testing" @click="editModel()">手动添加模型</Button
          ><Button :disabled="saving || testing" @click="load">刷新</Button></Space
        >
      </div>
      <p class="models-summary">
        {{ data.models.length }} 个模型 · 默认
        {{ data.protocol === 'responses' ? 'Responses' : 'Chat Completions' }}
      </p>
      <Empty v-if="!filtered.length" description="暂无模型，获取列表后勾选接入，或手动添加。" />
      <div
        v-for="model in filtered"
        :key="model.id"
        class="provider-model-item"
        :data-model-id="model.id"
      >
        <div class="model-heading">
          <strong>{{ model.name }}</strong
          ><Badge
            :status="model.ready ? 'success' : 'default'"
            :text="
              !model.enabled
                ? '已停用'
                : !data.enabled
                  ? '提供商停用'
                  : model.ready
                    ? '可用'
                    : '待配置'
            "
          />
        </div>
        <p class="model-identifier">{{ model.model }}</p>
        <div class="model-metadata">
          <Tag
            >{{ model.effectiveProtocol === 'responses' ? 'Responses' : 'Chat Completions'
            }}{{ model.protocol ? ' · 独立设置' : ' · 继承' }}</Tag
          ><span>{{ model.maxOutputTokens.toLocaleString() }} 输出上限</span
          ><span>{{ model.workerCount }} 位数字人</span>
        </div>
        <ModelActions
          :name="model.name"
          :enabled="model.enabled"
          :card="true"
          :disabled="saving || testing"
          @edit="editModel(model)"
          @toggle="toggle(model)"
          @probe="probe(model)"
          @remove="deletion = model"
        />
        <p v-if="statuses[model.id]" role="status" class="model-result">{{ statuses[model.id] }}</p>
      </div>
    </template>
  </Drawer>
  <ModelDeletion
    v-if="deletion"
    :provider-id="providerId"
    :model-id="deletion.id"
    :name="deletion.name"
    @close="deletion = undefined"
    @model-removed="removed"
  />
  <Modal
    :open="importing"
    title="接入提供商模型"
    :width="620"
    wrap-class-name="provider-import"
    :mask-closable="!saving"
    :closable="!saving"
    :keyboard="!saving"
    @cancel="closeDiscovery"
  >
    <Alert
      v-if="importingError"
      :message="importingError"
      type="error"
      show-icon
      class="page-alert"
    />
    <p class="model-help">
      勾选要接入的模型，最多一次 100
      个。接入后可分别配置参数；列表不保证兼容所选协议，可使用测试连接确认。
    </p>
    <Input
      v-model:value="discoverySearch"
      allow-clear
      aria-label="搜索可用模型"
      placeholder="搜索供应商模型名称"
    />
    <Table
      :loading="fetching"
      :columns="[
        { title: '模型名称', dataIndex: 'id', key: 'id' },
        { title: '状态', key: 'state', width: 90 },
      ]"
      :data-source="discovered"
      row-key="id"
      size="small"
      :row-selection="selection"
      :pagination="{ pageSize: 8, hideOnSinglePage: true, showSizeChanger: false }"
      :locale="{
        emptyText: importingError ? '可关闭此窗口并手动添加模型' : '未返回可用模型，可手动添加',
      }"
      class="import-table"
    >
      <template #bodyCell="{ column, record }"
        ><span v-if="column.key === 'id'" class="model-identifier">{{ record.id }}</span
        ><Tag v-else-if="record.added">已接入</Tag><span v-else>可接入</span></template
      >
    </Table>
    <template #footer
      ><span class="selected-count">已选 {{ selected.length }} 个</span
      ><Button aria-label="取消" :disabled="saving" @click="closeDiscovery">取消</Button
      ><Button
        type="primary"
        :disabled="!selected.length || selected.length > 100 || fetching"
        :loading="saving"
        @click="importSelected"
        >接入所选模型</Button
      ></template
    >
  </Modal>
  <Modal
    :open="editorOpen"
    :title="editingId ? '编辑模型' : '手动添加模型'"
    :footer="null"
    :width="520"
    wrap-class-name="provider-model-editor"
    :mask-closable="!saving"
    :closable="!saving"
    :keyboard="!saving"
    @cancel="editorOpen = false"
  >
    <Alert v-if="modelError" :message="modelError" type="error" show-icon class="page-alert" />
    <Form v-if="form" layout="vertical" :model="form" :disabled="saving" @finish="saveModel">
      <FormItem label="显示名称" required
        ><Input
          v-model:value="form.name"
          aria-label="模型显示名称"
          placeholder="便于数字人选择的名称"
      /></FormItem>
      <FormItem label="模型名称" required
        ><Input v-model:value="form.model" aria-label="模型名称" placeholder="供应商提供的模型 ID"
      /></FormItem>
      <FormItem label="接口协议" html-for="provider-model-protocol"
        ><Select
          v-model:value="form.protocol"
          allow-clear
          id="provider-model-protocol"
          :placeholder="
            '继承提供商：' + (data?.protocol === 'responses' ? 'Responses' : 'Chat Completions')
          "
          :options="[
            { value: 'chat_completions', label: 'Chat Completions' },
            { value: 'responses', label: 'Responses' },
          ]"
      /></FormItem>
      <div class="model-fields">
        <FormItem label="最大输出 Token"
          ><InputNumber
            v-model:value="form.maxOutputTokens"
            :min="1"
            :max="131072"
            style="width: 100%"
            aria-label="最大输出 Token" /></FormItem
        ><FormItem label="思考模式"
          ><Select
            v-model:value="form.thinkingMode"
            allow-clear
            placeholder="接口默认"
            aria-label="模型思考模式"
            :options="[
              { value: 'enabled', label: '开启' },
              { value: 'disabled', label: '关闭' },
            ]"
        /></FormItem>
      </div>
      <FormItem label="启用模型"
        ><Switch v-model:checked="form.enabled" aria-label="启用模型"
      /></FormItem>
      <Space
        ><Button type="primary" html-type="submit" :loading="saving">保存模型</Button
        ><Button aria-label="取消" :disabled="saving" @click="editorOpen = false"
          >取消</Button
        ></Space
      >
    </Form>
  </Modal>
</template>
<style scoped>
.provider-connection {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
  color: #8795aa;
  font-size: 12px;
}
.provider-connection span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.model-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.model-toolbar > .ant-input-affix-wrapper {
  max-width: 240px;
}
.models-summary,
.model-help {
  color: #8795aa;
  font-size: 12px;
  line-height: 1.8;
}
.models-summary {
  margin: 16px 0 0;
}
.provider-model-item {
  border-bottom: 1px solid #edf0f5;
  padding: 20px 0;
}
.model-heading {
  display: flex;
  gap: 12px;
  align-items: baseline;
  justify-content: space-between;
}
.model-heading strong {
  font-size: 15px;
  overflow-wrap: anywhere;
  min-width: 0;
}
.model-identifier {
  overflow-wrap: anywhere;
  font-size: 13px;
  color: #8795aa;
}
p.model-identifier {
  margin: 6px 0 10px;
}
.model-metadata {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: #8795aa;
  font-size: 12px;
}
.provider-model-item :deep(.collection-card-actions) {
  margin-top: 12px;
}
.model-result {
  font-size: 12px;
  color: #62758f;
  margin: 8px 0 0;
  overflow-wrap: anywhere;
}
.model-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.selected-count {
  margin-right: 8px;
  color: #8795aa;
  font-size: 12px;
}
.import-table {
  margin-top: 12px;
}
@media (max-width: 600px) {
  .model-toolbar {
    flex-direction: column;
    align-items: stretch;
  }
  .model-toolbar > .ant-input-affix-wrapper {
    max-width: none;
  }
  .model-fields {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
