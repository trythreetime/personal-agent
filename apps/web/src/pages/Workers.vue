<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Badge, Button, Empty, Spin, Space, Table, Tag } from 'ant-design-vue';
import { PlusOutlined } from '@ant-design/icons-vue';
import type {
  TaskDto,
  WorkerDto,
  WorkerListDto,
  WorkerDeletionPreview,
} from '@digital-worker/contracts';
import { api, describeError } from '../lib/api';
import WorkerDialog from '../features/workers/WorkerDialog.vue';
import WorkerEditor from '../features/workers/WorkerEditor.vue';
import DirectoryPage from '../ui/DirectoryPage.vue';
import DirectoryCard from '../ui/DirectoryCard.vue';
import DeletionDialog from '../ui/DeletionDialog.vue';
import WorkerActions from '../features/workers/WorkerActions.vue';

const route = useRoute();
const router = useRouter();
const workers = ref<WorkerDto[]>([]);
const search = ref('');
const loading = ref(true);
const error = ref('');
const viewMode = ref<'cards' | 'table'>('cards');
const editorOpen = ref(false);
const editingId = ref<string>();
const deletion = ref<WorkerDeletionPreview | null>(null);
const deleting = ref(false),
  previewing = ref(false),
  deletionError = ref('');
const historicalWorker = ref<WorkerDto | null>(null);
let selectionRequest = 0;
const columns = [
  { title: '数字人 / 岗位', key: 'identity', width: 210 },
  { title: '说明', dataIndex: 'description', key: 'description' },
  { title: '技能', key: 'skills', width: 200 },
  { title: '模型', key: 'model', width: 130 },
  { title: '状态', key: 'status', width: 100 },
  { title: '操作', key: 'actions', width: 210 },
];
const filtered = computed(() =>
  workers.value.filter((worker) =>
    (worker.name + ' ' + worker.role + ' ' + worker.description)
      .toLowerCase()
      .includes(search.value.trim().toLowerCase()),
  ),
);
const selected = computed(
  () =>
    workers.value.find((worker) => worker.id === route.query.worker) ??
    (historicalWorker.value?.id === route.query.worker ? historicalWorker.value : undefined),
);
const sessionId = computed(() =>
  typeof route.query.session === 'string' ? route.query.session : undefined,
);
async function loadWorkers() {
  loading.value = true;
  error.value = '';
  try {
    workers.value = (await api<{ items: WorkerDto[] }>('/workers')).items;
    await loadHistoricalWorker();
  } catch (e) {
    error.value = describeError(e);
  } finally {
    loading.value = false;
  }
}
async function loadHistoricalWorker() {
  const request = ++selectionRequest;
  const id = route.query.worker;
  historicalWorker.value = null;
  if (typeof id !== 'string' || workers.value.some((worker) => worker.id === id)) return;
  try {
    const worker = await api<WorkerDto>('/workers/' + encodeURIComponent(id));
    if (request === selectionRequest && route.query.worker === id) historicalWorker.value = worker;
  } catch (e) {
    if (request === selectionRequest) error.value = describeError(e);
  }
}
watch(
  () => route.query.worker,
  () => {
    void loadHistoricalWorker();
  },
);
async function previewDeletion(id: string) {
  previewing.value = true;
  deletionError.value = '';
  try {
    deletion.value = await api<WorkerDeletionPreview>(
      '/workers/' + encodeURIComponent(id) + '/deletion',
    );
  } catch (e) {
    if (deletion.value) deletionError.value = describeError(e);
    else error.value = describeError(e);
  } finally {
    previewing.value = false;
  }
}
async function removeWorker() {
  if (!deletion.value || deleting.value) return;
  deleting.value = true;
  deletionError.value = '';
  try {
    const result = await api<WorkerListDto>('/workers/' + encodeURIComponent(deletion.value.id), {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: deletion.value.revision }),
    });
    workers.value = result.items;
    deletion.value = null;
    await loadHistoricalWorker();
  } catch (e) {
    deletionError.value = describeError(e);
  } finally {
    deleting.value = false;
  }
}
async function legacyTask(id: string) {
  try {
    const task = await api<TaskDto>('/tasks/' + id);
    await router.replace({
      path: '/',
      query: { worker: task.workerId, session: task.sessionId, task: task.id },
    });
  } catch (e) {
    error.value = describeError(e);
  }
}
onMounted(async () => {
  await loadWorkers();
  if (typeof route.params.id === 'string') await legacyTask(route.params.id);
});
watch(
  () => route.params.id,
  (id) => {
    if (typeof id === 'string') void legacyTask(id);
  },
);
function open(worker: WorkerDto) {
  void router.push({ path: '/', query: { worker: worker.id } });
}
function close() {
  void router.replace({ path: '/', query: {} });
}
function changeSession(id: string | null) {
  if (!selected.value) return;
  void router.replace({
    path: '/',
    query: { worker: selected.value.id, ...(id ? { session: id } : {}) },
  });
}
function edit(worker?: WorkerDto) {
  editingId.value = worker?.id;
  editorOpen.value = true;
}
function saved(result: WorkerListDto) {
  workers.value = result.items;
  editorOpen.value = false;
}
</script>
<template>
  <DirectoryPage
    v-model:search="search"
    v-model:view-mode="viewMode"
    eyebrow="YOUR DIGITAL TEAM"
    title="我的数字人"
    description="选择一位数字人，开启会话，或继续之前的工作。"
    section-title="全部数字人"
    :summary="'共 ' + workers.length + ' 位数字人'"
    search-label="搜索数字人"
    search-placeholder="搜索数字人或岗位"
    refresh-label="刷新数字人列表"
    preference-key="workers"
    :loading="loading"
    :error="error"
    @refresh="loadWorkers"
  >
    <template #actions
      ><Button type="primary" @click="edit()"
        ><template #icon><PlusOutlined aria-hidden="true" /></template>新增数字人</Button
      ></template
    >
    <div v-if="loading" class="collection-empty"><Spin tip="正在加载数字人…" /></div>
    <Empty
      v-else-if="!filtered.length"
      :description="search ? '没有找到匹配的数字人' : '暂时没有数字人'"
      class="collection-empty"
    />
    <div v-else-if="viewMode === 'cards'" class="collection-grid">
      <DirectoryCard
        v-for="worker in filtered"
        :key="worker.id"
        :title="worker.name"
        :subtitle="worker.role"
        class="worker-card"
        role="article"
        tabindex="0"
        :aria-label="'数字人 ' + worker.name"
        :data-worker-id="worker.id"
        @click="open(worker)"
        @keydown.enter.self="open(worker)"
        @keydown.space.self.prevent="open(worker)"
      >
        <template #icon>{{ worker.name.slice(0, 1) }}</template>
        <template #status
          ><Badge
            :status="worker.ready ? 'success' : 'default'"
            :text="worker.status === 'disabled' ? '已停用' : worker.ready ? '可用' : '待配置'"
        /></template>
        <p class="collection-card-description" :title="worker.description">
          {{ worker.description }}
        </p>
        <Space wrap :size="[6, 6]" class="collection-card-capabilities">
          <Tag v-for="skill in worker.skills" :key="skill.id">{{ skill.name }}</Tag
          ><Tag v-if="!worker.skills.length">通用能力</Tag>
        </Space>
        <template #meta
          ><span
            >{{ worker.mode === 'demo' ? '本地演示' : worker.modelName }} ·
            {{ worker.skills.length }} 项技能</span
          ></template
        >
        <template #actions
          ><div @click.stop @keydown.stop>
            <WorkerActions
              card
              :name="worker.name"
              :disabled="deleting || previewing"
              @open="open(worker)"
              @edit="edit(worker)"
              @remove="previewDeletion(worker.id)"
            /></div
        ></template>
      </DirectoryCard>
    </div>
    <Table
      v-else
      class="collection-table"
      :data-source="filtered"
      :columns="columns"
      row-key="id"
      size="small"
      :scroll="{ x: 940 }"
      :pagination="{ pageSize: 10, hideOnSinglePage: true }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'identity'"
          ><strong>{{ record.name }}</strong>
          <div class="mcp-secondary">{{ record.role }}</div></template
        >
        <template v-else-if="column.key === 'skills'"
          ><Space wrap :size="[0, 4]"
            ><Tag v-for="skill in record.skills" :key="skill.id">{{ skill.name }}</Tag
            ><Tag v-if="!record.skills.length">通用能力</Tag></Space
          ></template
        >
        <template v-else-if="column.key === 'model'">{{
          record.mode === 'demo' ? '本地演示' : record.modelName
        }}</template>
        <template v-else-if="column.key === 'status'"
          ><Badge
            :status="record.ready ? 'success' : 'default'"
            :text="record.status === 'disabled' ? '已停用' : record.ready ? '可用' : '待配置'"
        /></template>
        <template v-else-if="column.key === 'actions'"
          ><WorkerActions
            :name="record.name"
            :disabled="deleting || previewing"
            @open="open(record as WorkerDto)"
            @edit="edit(record as WorkerDto)"
            @remove="previewDeletion(record.id)"
        /></template>
      </template>
    </Table>
    <template #note>每位数字人拥有独立的会话，历史消息会自动保存。</template>
  </DirectoryPage>
  <DeletionDialog
    v-if="deletion"
    :open="true"
    title="删除数字人"
    :name="deletion.name"
    :identifier="deletion.id"
    :loading="deleting || previewing"
    :error="deletionError"
    @confirm="removeWorker"
    @cancel="deletion = null"
    @refresh="previewDeletion(deletion.id)"
  >
    <p>
      将从目录移除这位数字人，解除 {{ deletion.skillBindings }} 项技能与
      {{ deletion.mcpBindings }} 个 MCP 绑定。
    </p>
    <p>
      保留 {{ deletion.sessions }} 个会话、{{ deletion.tasks }}
      个任务及其文件，可从执行记录进入历史会话。删除后无法发送新消息，ID 将保留。
    </p>
    <p v-if="deletion.pendingTasks">
      已提交的 {{ deletion.pendingTasks }} 个任务继续使用原配置执行。
    </p>
  </DeletionDialog>
  <WorkerEditor
    v-if="editorOpen"
    :worker-id="editingId"
    @close="editorOpen = false"
    @saved="saved"
  />
  <WorkerDialog
    v-if="selected"
    :key="selected.id"
    :worker="selected"
    :session-id="sessionId"
    :focus-task-id="typeof route.query.task === 'string' ? route.query.task : undefined"
    @close="close"
    @session="changeSession"
  />
</template>
