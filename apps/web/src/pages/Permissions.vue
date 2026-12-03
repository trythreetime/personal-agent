<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Empty, Spin, Table, Tag } from 'ant-design-vue';
import { PlusOutlined, SafetyOutlined } from '@ant-design/icons-vue';
import {
  policyTools,
  type PermissionPolicyDetailDto,
  type PermissionPolicyDto,
  type PermissionPolicyListDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../lib/api';
import DirectoryPage from '../ui/DirectoryPage.vue';
import DirectoryCard from '../ui/DirectoryCard.vue';
import DeletionDialog from '../ui/DeletionDialog.vue';
import PolicyActions from '../features/permissions/PolicyActions.vue';
import PolicyEditor from '../features/permissions/PolicyEditor.vue';

const endpoint = '/permission-policies';
type EditorMode = 'create' | 'view' | 'edit' | 'copy';
const data = ref<PermissionPolicyListDto>({ revision: 0, workerRevision: 0, items: [] });
const search = ref('');
const viewMode = ref<'cards' | 'table'>('cards');
const loading = ref(false);
const error = ref('');
const editor = ref<{ mode: EditorMode; policy?: PermissionPolicyDetailDto }>();
const deletion = ref<PermissionPolicyDetailDto>();
const deleting = ref(false);
const deletionError = ref('');
let loadVersion = 0;
const filtered = computed(() =>
  data.value.items.filter((policy) =>
    (policy.name + ' ' + policy.id).toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
);
const columns = [
  { title: '策略', key: 'name', width: 180 },
  { title: '内置工具', key: 'tools' },
  { title: '数字人', key: 'workers', width: 90 },
  { title: '操作', key: 'actions', width: 200 },
];
const usedTools = (policy: PermissionPolicyDto) =>
  policyTools.filter((tool) => policy.allowedToolIds.includes(tool.id));
const policyPath = (id: string) => endpoint + '/' + encodeURIComponent(id);

async function load() {
  const version = ++loadVersion;
  loading.value = true;
  error.value = '';
  try {
    const value = await api<PermissionPolicyListDto>(endpoint);
    if (version === loadVersion) data.value = value;
  } catch (e) {
    if (version === loadVersion) error.value = describeError(e);
  } finally {
    if (version === loadVersion) loading.value = false;
  }
}

async function open(mode: EditorMode, id?: string) {
  error.value = '';
  try {
    const policy = id ? await api<PermissionPolicyDetailDto>(policyPath(id)) : undefined;
    editor.value = { mode, policy };
  } catch (e) {
    error.value = describeError(e);
  }
}

async function saved() {
  editor.value = undefined;
  await load();
}

async function previewDeletion(id: string) {
  if (deleting.value) return;
  deleting.value = true;
  deletionError.value = '';
  error.value = '';
  try {
    deletion.value = await api<PermissionPolicyDetailDto>(policyPath(id));
  } catch (e) {
    if (deletion.value) deletionError.value = describeError(e);
    else error.value = describeError(e);
  } finally {
    deleting.value = false;
  }
}

async function remove() {
  const policy = deletion.value;
  if (!policy || policy.workers.length || deleting.value || deletionError.value) return;
  deleting.value = true;
  try {
    const result = await api<PermissionPolicyListDto>(policyPath(policy.id), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: policy.revision,
        expectedWorkerRevision: policy.workerRevision,
      }),
    });
    loadVersion++;
    loading.value = false;
    deletion.value = undefined;
    data.value = result;
  } catch (e) {
    deletionError.value = describeError(e);
  } finally {
    deleting.value = false;
  }
}
onMounted(load);
</script>

<template>
  <DirectoryPage
    v-model:search="search"
    v-model:view-mode="viewMode"
    eyebrow="PERMISSION POLICIES"
    title="权限策略"
    description="设置数字人可使用的内置读取工具。"
    section-title="策略目录"
    :summary="`${data.items.length} 项策略`"
    search-label="搜索策略"
    search-placeholder="搜索策略名称或 ID"
    refresh-label="刷新策略列表"
    preference-key="permissions"
    :loading="loading"
    :error="error"
    @refresh="load"
  >
    <template #actions
      ><Button type="primary" :disabled="loading" @click="open('create')"
        ><template #icon><PlusOutlined aria-hidden="true" /></template>新增策略</Button
      ></template
    >
    <div v-if="loading" class="collection-empty"><Spin /></div>
    <Empty v-else-if="!filtered.length" description="暂无匹配的策略" />
    <div v-else-if="viewMode === 'cards'" class="collection-grid">
      <DirectoryCard
        v-for="policy in filtered"
        :key="policy.id"
        :data-policy-id="policy.id"
        :title="policy.name"
        :subtitle="policy.id"
      >
        <template #icon><SafetyOutlined aria-hidden="true" /></template>
        <template #status><Tag v-if="policy.builtIn">内置</Tag></template>
        <Tag v-for="tool in usedTools(policy)" :key="tool.id" class="permission-tool-tag">{{
          tool.label
        }}</Tag>
        <span v-if="!policy.allowedToolIds.length">无内置读取工具</span>
        <template #meta
          ><span>{{ policy.workers.length }} 位数字人</span></template
        >
        <template #actions>
          <PolicyActions
            :policy="policy"
            card
            @view="open('view', policy.id)"
            @copy="open('copy', policy.id)"
            @edit="open('edit', policy.id)"
            @remove="previewDeletion(policy.id)"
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
      :scroll="{ x: 700 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'"
          ><strong>{{ record.name }}</strong
          ><br />{{ record.id }}</template
        >
        <template v-else-if="column.key === 'tools'">
          <Tag
            v-for="tool in usedTools(record as PermissionPolicyDto)"
            :key="tool.id"
            class="permission-tool-tag"
            >{{ tool.label }}</Tag
          >
          <span v-if="!record.allowedToolIds.length">无内置读取工具</span>
        </template>
        <template v-else-if="column.key === 'workers'">{{ record.workers.length }} 位</template>
        <PolicyActions
          v-else-if="column.key === 'actions'"
          :policy="record as PermissionPolicyDto"
          @view="open('view', record.id)"
          @copy="open('copy', record.id)"
          @edit="open('edit', record.id)"
          @remove="previewDeletion(record.id)"
        />
      </template>
    </Table>
    <template #note>在数字人编辑页选择策略。MCP 工具由服务白名单与数字人绑定共同控制。</template>
  </DirectoryPage>
  <PolicyEditor
    v-if="editor"
    :key="editor.mode + ':' + (editor.policy?.id ?? '')"
    :mode="editor.mode"
    :policy="editor.policy"
    :revision="data.revision"
    @close="editor = undefined"
    @configure="open"
    @saved="saved"
  />
  <DeletionDialog
    v-if="deletion"
    open
    title="删除权限策略"
    :name="deletion.name"
    :identifier="deletion.id"
    :loading="deleting"
    :error="deletionError || (deletion.workers.length ? '请先为关联数字人更换策略。' : '')"
    @cancel="deletion = undefined"
    @refresh="previewDeletion(deletion.id)"
    @confirm="remove"
  >
    <p v-if="deletion.workers.length">
      关联数字人：{{ deletion.workers.map((worker) => worker.name).join('、') }}
    </p>
    <p>已提交任务保留提交时的权限快照。</p>
  </DeletionDialog>
</template>

<style scoped>
.permission-tool-tag {
  margin-bottom: 6px;
}
</style>
