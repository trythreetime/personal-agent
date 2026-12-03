<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Badge, Button, Empty, Spin, Table, Tag } from 'ant-design-vue';
import { CloudServerOutlined, PlusOutlined } from '@ant-design/icons-vue';
import type {
  ModelProviderListDto,
  ModelProviderDetailDto,
  ModelProviderDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../lib/api';
import DirectoryPage from '../ui/DirectoryPage.vue';
import DirectoryCard from '../ui/DirectoryCard.vue';
import ProviderEditor from '../features/models/ProviderEditor.vue';
import ProviderModels from '../features/models/ProviderModels.vue';
import ProviderActions from '../features/models/ProviderActions.vue';
import ModelDeletion from '../features/models/ModelDeletion.vue';
const data = ref<ModelProviderListDto>({ revision: 0, items: [] });
const search = ref(''),
  viewMode = ref<'cards' | 'table'>('cards'),
  loading = ref(false),
  error = ref('');
const editorOpen = ref(false),
  editing = ref<ModelProviderDetailDto>(),
  selected = ref<string>();
const deletion = ref<Pick<ModelProviderDto, 'id' | 'name'>>();
let loadVersion = 0;
const filtered = computed(() =>
  data.value.items.filter((item) =>
    (item.name + ' ' + item.baseURL).toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
);
const columns = [
  { title: '提供商', key: 'name', width: 220 },
  { title: '接口地址', dataIndex: 'baseURL', key: 'baseURL' },
  { title: '模型', key: 'models', width: 120 },
  { title: '状态', key: 'status', width: 100 },
  { title: '操作', key: 'actions', width: 210 },
];
function state(item: Pick<ModelProviderDto, 'enabled' | 'ready'>) {
  return !item.enabled ? '已停用' : item.ready ? '可用' : '待配置';
}
async function load() {
  const version = ++loadVersion;
  loading.value = true;
  error.value = '';
  try {
    const value = await api<ModelProviderListDto>('/model-providers');
    if (version === loadVersion) applyList(value);
  } catch (e) {
    if (version === loadVersion) error.value = describeError(e);
  } finally {
    if (version === loadVersion) loading.value = false;
  }
}
function applyList(value: ModelProviderListDto) {
  data.value = value;
  if (selected.value && !value.items.some((provider) => provider.id === selected.value))
    selected.value = undefined;
}
function removed(value: ModelProviderListDto) {
  loadVersion++;
  loading.value = false;
  error.value = '';
  deletion.value = undefined;
  applyList(value);
}
async function edit(id?: string) {
  try {
    editing.value = id
      ? await api<ModelProviderDetailDto>('/model-providers/' + encodeURIComponent(id))
      : undefined;
    editorOpen.value = true;
  } catch (e) {
    error.value = describeError(e);
  }
}
async function saved(value: ModelProviderDetailDto) {
  editorOpen.value = false;
  editing.value = undefined;
  selected.value = value.id;
  await load();
}
onMounted(load);
</script>
<template>
  <DirectoryPage
    v-model:search="search"
    v-model:view-mode="viewMode"
    eyebrow="MODEL PROVIDERS"
    title="模型管理"
    description="按提供商统一配置连接，为数字人接入多个模型。"
    section-title="模型提供商"
    :summary="`${data.items.length} 个提供商 · ${data.items.reduce((sum, item) => sum + item.modelCount, 0)} 个模型`"
    search-label="搜索提供商"
    search-placeholder="搜索提供商或接口地址"
    refresh-label="刷新提供商列表"
    preference-key="model-providers"
    :loading="loading"
    :error="error"
    @refresh="load"
  >
    <template #actions
      ><Button type="primary" @click="edit()"
        ><template #icon><PlusOutlined aria-hidden="true" /></template>新增提供商</Button
      ></template
    >
    <div v-if="loading" class="collection-empty"><Spin /></div>
    <Empty v-else-if="!filtered.length" description="暂无匹配的提供商" />
    <div v-else-if="viewMode === 'cards'" class="collection-grid">
      <DirectoryCard
        v-for="item in filtered"
        :key="item.id"
        :title="item.name"
        :subtitle="item.provider === 'openai' ? 'OpenAI' : 'OpenAI 兼容接口'"
        :data-provider-id="item.id"
      >
        <template #icon><CloudServerOutlined aria-hidden="true" /></template>
        <template #status
          ><Badge :status="item.ready ? 'success' : 'default'" :text="state(item)"
        /></template>
        <p class="provider-endpoint">{{ item.baseURL }}</p>
        <div class="provider-summary">
          <strong>{{ item.modelCount }}</strong
          ><span>个模型</span
          ><span class="provider-enabled">{{ item.enabledModelCount }} 个已启用</span>
        </div>
        <div>
          <Tag>{{ item.protocol === 'responses' ? 'Responses' : 'Chat Completions' }}</Tag
          ><Tag>{{
            item.credentialMode === 'environment'
              ? '环境变量'
              : item.hasManagedKey
                ? '已保存凭证'
                : '未配置凭证'
          }}</Tag>
        </div>
        <template #meta
          ><span>{{ item.name }}</span
          ><span>{{ item.workerCount }} 位数字人</span></template
        >
        <template #actions>
          <ProviderActions
            :name="item.name"
            card
            @models="selected = item.id"
            @edit="edit(item.id)"
            @remove="deletion = item"
          />
        </template>
      </DirectoryCard>
    </div>
    <Table
      v-else
      class="collection-table"
      :columns="columns"
      :data-source="filtered"
      row-key="id"
      size="small"
      :pagination="false"
      :scroll="{ x: 760 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'"
          ><strong>{{ record.name }}</strong
          ><br /><span class="provider-note">{{ record.provider }}</span></template
        >
        <template v-else-if="column.key === 'models'"
          >{{ record.enabledModelCount }} / {{ record.modelCount }} 已启用</template
        >
        <Badge
          v-else-if="column.key === 'status'"
          :status="record.ready ? 'success' : 'default'"
          :text="state({ enabled: record.enabled, ready: record.ready })"
        />
        <ProviderActions
          v-else-if="column.key === 'actions'"
          :name="record.name"
          @models="selected = record.id"
          @edit="edit(record.id)"
          @remove="deletion = { id: record.id, name: record.name }"
        />
      </template>
    </Table>
    <template #note
      >每个提供商共享接口与凭证，模型参数独立设置。配置更新作用于新任务，历史任务保留快照。</template
    >
  </DirectoryPage>
  <ModelDeletion
    v-if="deletion"
    :provider-id="deletion.id"
    :name="deletion.name"
    @close="deletion = undefined"
    @provider-removed="removed"
  />
  <ProviderModels
    v-if="selected"
    :provider-id="selected"
    :revision="data.revision"
    @close="selected = undefined"
    @changed="load"
    @edit="edit(selected)"
  />
  <ProviderEditor
    v-if="editorOpen"
    :value="editing"
    :revision="data.revision"
    @close="
      editorOpen = false;
      editing = undefined;
    "
    @saved="saved"
  />
</template>
<style scoped>
.provider-endpoint {
  font-size: 13px;
  overflow-wrap: anywhere;
  min-height: 40px;
}
.provider-summary {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 12px 0;
  color: #65758d;
}
.provider-summary strong {
  color: #26344d;
  font-size: 24px;
  font-weight: 600;
}
.provider-enabled {
  margin-left: auto;
  font-size: 12px;
}
.provider-note {
  color: #8b98ad;
  font-size: 12px;
}
</style>
