<script setup lang="ts">
import { computed, onMounted, ref, onUnmounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
  Alert,
  Badge,
  Button,
  Card,
  DatePicker,
  Empty,
  Input,
  Modal,
  Pagination,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';
import type { ColumnsType } from 'ant-design-vue/es/table';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons-vue';
import type {
  TaskDto,
  TaskListItem,
  TaskPage,
  HistoryWorker,
  RunStatus,
} from '@digital-worker/contracts';
import { api, dateTime, describeError, statusLabels, statusColors } from '../lib/api';
const router = useRouter();
const items = ref<TaskListItem[]>([]);
const total = ref(0);
const current = ref(1);
const error = ref('');
const loading = ref(true);
const search = ref('');
const status = ref<RunStatus>();
const worker = ref<string>();
const start = ref<string>();
const end = ref<string>();
const workerOptions = ref<Array<{ label: string; value: string; name: string }>>([]);
const statusOptions = Object.entries(statusLabels).map(([value, label]) => ({ value, label }));
const filtered = computed(() =>
  Boolean(search.value.trim() || worker.value || status.value || start.value || end.value),
);
const invalidRange = computed(() => Boolean(start.value && end.value && start.value > end.value));
const retryTarget = ref<TaskListItem>();
const retryError = ref('');
const retrying = ref(false);
let retryKey = '';
const columns: ColumnsType<TaskListItem> = [
  { title: '任务文档 / 消息', key: 'task' },
  {
    title: '执行数字人',
    dataIndex: 'workerName',
    key: 'workerName',
    width: 140,
    responsive: ['md'],
  },
  { title: '状态', key: 'status', width: 104, responsive: ['md'] },
  { title: '创建时间', key: 'createdAt', width: 132, responsive: ['md'] },
  { title: '操作', key: 'action', width: 132, responsive: ['md'] },
];
let request: AbortController | undefined;
let timer: ReturnType<typeof setInterval>;
let debounce: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
const workerError = ref('');
let workerRequest = 0;
async function loadWorkers() {
  const id = ++workerRequest;
  try {
    const result = await api<{ items: HistoryWorker[] }>('/task-workers');
    if (id !== workerRequest) return;
    workerOptions.value = result.items.map((w) => ({
      name: w.name,
      label: w.name + ' · ' + w.id,
      value: w.id,
    }));
    workerError.value = '';
  } catch (e) {
    if (id === workerRequest) workerError.value = describeError(e);
  }
}
function boundary(day: string, nextDay = false) {
  const date = new Date(day + 'T00:00:00');
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
}
function preview(item: TaskListItem) {
  const keyword = search.value.trim().toLowerCase();
  const reply = item.run.output ?? item.run.error?.message ?? '';
  const text = item.upload ? item.input : reply;
  if (!keyword) return text.slice(0, 140);
  for (const source of [item.input, reply]) {
    const position = source.toLowerCase().indexOf(keyword);
    if (position < 0 || (source === item.input && !item.upload && position + keyword.length <= 32))
      continue;
    const start = Math.max(0, position - 12);
    return (start ? '…' : '') + source.slice(start, position + keyword.length + 100);
  }
  return text.slice(0, 140);
}
async function load(silent = false) {
  clearTimeout(debounce);
  request?.abort();
  if (invalidRange.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    error.value = '';
    return;
  }
  const controller = (request = new AbortController());
  if (!silent) loading.value = true;
  try {
    const params = new URLSearchParams({ limit: '10', offset: String((current.value - 1) * 10) });
    if (search.value.trim()) params.set('q', search.value.trim());
    if (status.value) params.set('status', status.value);
    if (worker.value) params.set('workerId', worker.value);
    if (start.value) params.set('from', boundary(start.value));
    if (end.value) params.set('to', boundary(end.value, true));
    const result = await api<TaskPage>('/tasks?' + params, { signal: controller.signal });
    if (controller.signal.aborted) return;
    items.value = result.items;
    total.value = result.total;
    error.value = '';
    if (current.value > 1 && !items.value.length) {
      current.value = Math.max(1, Math.ceil(total.value / 10));
      void load();
    }
  } catch (e) {
    if (!controller.signal.aborted) error.value = describeError(e);
  } finally {
    if (request === controller) {
      loading.value = false;
      request = undefined;
    }
  }
}
function reset() {
  search.value = '';
  worker.value = undefined;
  status.value = undefined;
  start.value = undefined;
  end.value = undefined;
}
watch([search, worker, status, start, end], () => {
  current.value = 1;
  request?.abort();
  request = undefined;
  loading.value = true;
  clearTimeout(debounce);
  debounce = setTimeout(() => void load(), 200);
});
function page(value: number) {
  current.value = value;
  void load();
}
function refresh() {
  void loadWorkers();
  void load();
}
function openRetry(item: TaskListItem) {
  retryTarget.value = item;
  retryError.value = '';
  retryKey = crypto.randomUUID();
}
async function retry() {
  const target = retryTarget.value;
  if (!target || retrying.value) return;
  retrying.value = true;
  retryError.value = '';
  try {
    const created = await api<TaskDto>('/tasks/' + target.id + '/retry', {
      method: 'POST',
      headers: { 'Idempotency-Key': retryKey },
    });
    if (disposed) return;
    retryTarget.value = undefined;
    await router.push('/tasks/' + created.id);
  } catch (e) {
    retryError.value = describeError(e);
  } finally {
    retrying.value = false;
  }
}
onMounted(() => {
  refresh();
  timer = setInterval(() => {
    if (!loading.value && !document.hidden) void load(true);
  }, 3000);
});
onUnmounted(() => {
  disposed = true;
  request?.abort();
  clearInterval(timer);
  clearTimeout(debounce);
});
</script>
<template>
  <section class="page-heading history-heading">
    <div>
      <div class="eyebrow">TASK HISTORY</div>
      <h1>每次执行，都有记录</h1>
      <p>查看数字人处理过的任务，回溯过程与结果。</p>
    </div>
    <Button type="primary" @click="$router.push('/')">选择数字人</Button>
  </section>
  <Alert
    v-if="error || workerError"
    type="error"
    show-icon
    :message="error || workerError"
    class="page-alert"
  />
  <Card class="history-card">
    <template #title
      ><span
        >{{ filtered ? '筛选结果' : '全部任务' }}
        <Badge :count="total" :show-zero="true" color="#8b9bb8" /></span
    ></template>
    <template #extra
      ><Button type="text" @click="refresh"
        ><template #icon><ReloadOutlined aria-hidden="true" /></template>刷新记录</Button
      ></template
    >
    <div class="history-filters" role="search" aria-label="筛选执行记录">
      <Input
        v-model:value="search"
        class="history-search"
        :maxlength="200"
        aria-label="搜索执行记录"
        placeholder="搜索消息、回复或文件名"
        allow-clear
      >
        <template #prefix><SearchOutlined aria-hidden="true" /></template>
      </Input>
      <Select
        v-model:value="worker"
        :options="workerOptions"
        aria-label="筛选数字人"
        placeholder="全部数字人"
        option-label-prop="name"
        option-filter-prop="label"
        allow-clear
        show-search
        @focus="loadWorkers"
      />
      <Select
        v-model:value="status"
        :options="statusOptions"
        aria-label="筛选状态"
        placeholder="全部状态"
        allow-clear
      />
      <div class="history-dates">
        <DatePicker
          v-model:value="start"
          value-format="YYYY-MM-DD"
          placeholder="开始日期"
          aria-label="开始日期"
        />
        <span>至</span>
        <DatePicker
          v-model:value="end"
          value-format="YYYY-MM-DD"
          placeholder="结束日期"
          aria-label="结束日期"
        />
      </div>
      <Button type="link" :disabled="!filtered" @click="reset">清空筛选</Button>
    </div>
    <Alert v-if="invalidRange" type="warning" show-icon message="结束日期不能早于开始日期" banner />
    <Table
      :columns="columns"
      :data-source="items"
      row-key="id"
      :pagination="false"
      :loading="loading"
      size="small"
      table-layout="fixed"
      :scroll="{ x: '100%' }"
    >
      <template #emptyText
        ><Empty :description="filtered ? '没有匹配的执行记录' : '还没有执行记录'">
          <Button v-if="filtered" @click="reset">清空筛选条件</Button>
          <Button v-else @click="$router.push('/')">开启会话</Button></Empty
        ></template
      >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'task'"
          ><RouterLink :to="'/tasks/' + record.id" class="task-link">{{
            record.upload?.name || record.input.slice(0, 32)
          }}</RouterLink>
          <Tag v-if="record.readOnly" class="history-readonly">只读</Tag>
          <div class="table-input" :title="record.input">{{ preview(record as TaskListItem) }}</div>
          <div class="history-mobile-meta">
            <span class="history-worker"
              ><span class="history-sr-only">执行数字人：</span>{{ record.workerName }}</span
            >
            <Tag :color="statusColors[(record as TaskDto).run.status]">{{
              statusLabels[(record as TaskDto).run.status]
            }}</Tag>
            <time :datetime="record.createdAt"
              ><span class="history-sr-only">创建时间：</span>{{ dateTime(record.createdAt) }}</time
            >
            <RouterLink :to="'/tasks/' + record.id">查看详情</RouterLink>
            <Button
              v-if="record.run.status === 'failed' && !record.readOnly"
              type="link"
              size="small"
              @click="openRetry(record as TaskListItem)"
              >重试</Button
            >
          </div></template
        >
        <Tag
          v-else-if="column.key === 'status'"
          :color="statusColors[(record as TaskDto).run.status]"
          >{{ statusLabels[(record as TaskDto).run.status] }}</Tag
        >
        <template v-else-if="column.key === 'createdAt'">{{ dateTime(record.createdAt) }}</template>
        <template v-else-if="column.key === 'action'">
          <RouterLink :to="'/tasks/' + record.id">查看详情</RouterLink>
          <Button
            v-if="record.run.status === 'failed' && !record.readOnly"
            type="link"
            size="small"
            @click="openRetry(record as TaskListItem)"
            >重试</Button
          >
        </template>
      </template>
    </Table>
    <Pagination
      v-if="total > 10"
      :current="current"
      :total="total"
      :page-size="10"
      :show-size-changer="false"
      :show-total="(value) => '共 ' + value + ' 条'"
      class="history-pagination"
      @change="page"
    />
  </Card>
  <Modal
    :open="Boolean(retryTarget)"
    title="重试失败任务"
    ok-text="确认重试"
    :confirm-loading="retrying"
    :keyboard="!retrying"
    :mask-closable="!retrying"
    :closable="!retrying"
    :cancel-button-props="{ disabled: retrying }"
    centered
    @ok="retry"
    @cancel="retryTarget = undefined"
  >
    <template v-if="retryTarget">
      <p class="retry-description">
        <strong>{{ retryTarget.workerName }}</strong> · {{ retryTarget.input.slice(0, 120)
        }}{{ retryTarget.input.length > 120 ? '…' : '' }}
      </p>
      <p>
        将在原会话末尾创建新任务，使用当前会话上下文、模型和权限，{{
          retryTarget.upload ? '沿用原附件「' + retryTarget.upload.name + '」' : '本次不带附件'
        }}。原失败记录保留。
      </p>
      <Alert v-if="retryError" :message="retryError" type="error" show-icon />
    </template>
  </Modal>
</template>

<style scoped>
.history-filters {
  display: grid;
  grid-template-columns:
    minmax(180px, 1.6fr) minmax(125px, 1fr) minmax(110px, 0.72fr) minmax(284px, 1.7fr)
    auto;
  padding: 12px;
  gap: 10px;
  border-bottom: 1px solid #edf1f7;
}
.history-filters > *,
.history-dates > * {
  min-width: 0;
}
.history-dates {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  color: #8190a9;
}
.history-filters > .ant-btn {
  padding-inline: 2px;
}
.retry-description {
  overflow-wrap: anywhere;
}
@media (max-width: 1150px) {
  .history-filters {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr);
  }
  .history-dates {
    grid-column: 1/3;
  }
}
@media (max-width: 767px) {
  .history-filters {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
    gap: 8px;
  }
  .history-filters .history-search {
    grid-column: 1/4;
  }
  .history-dates {
    grid-column: 1/4;
    grid-row: 3;
  }
  .history-filters > .ant-btn {
    grid-column: 3;
    grid-row: 2;
  }
}
.history-heading {
  gap: 12px;
  margin-bottom: 12px;
}
.history-heading .eyebrow {
  margin-bottom: 4px;
}
.history-heading h1 {
  font-size: 22px;
  line-height: 1.35;
}
.history-heading p {
  margin-top: 3px;
  line-height: 1.5;
}
.history-heading > .ant-btn {
  flex-shrink: 0;
}
.history-card :deep(.ant-card-head) {
  min-height: 44px;
  padding: 6px 12px;
}
.history-card :deep(.ant-card-head-title) {
  padding: 0;
  font-size: 15px;
}
.history-card :deep(.ant-card-extra) {
  padding: 0;
}
.history-card :deep(.ant-table.ant-table-small .ant-table-cell) {
  padding: 8px 12px;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.history-card :deep(.ant-tag) {
  margin-inline-end: 0;
}
.history-readonly {
  margin-inline-start: 6px;
}
.task-link {
  overflow-wrap: anywhere;
}
.table-input {
  max-width: 100%;
  margin-top: 2px;
  line-height: 1.5;
}
.history-pagination {
  flex-wrap: wrap;
  gap: 4px 0;
  margin: 0;
  padding: 10px 12px;
}
.history-mobile-meta {
  display: none;
}
.history-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@media (min-width: 768px) {
  .history-card :deep(.ant-table-content > table) {
    min-width: 744px;
  }
}
@media (max-width: 767px) {
  .history-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 3px 12px;
  }
  .history-heading > div {
    display: contents;
  }
  .history-heading .eyebrow,
  .history-heading h1 {
    grid-column: 1;
    margin-bottom: 0;
  }
  .history-heading h1 {
    font-size: 20px;
  }
  .history-heading p {
    grid-column: 1 / -1;
    margin-top: 0;
  }
  .history-heading > .ant-btn {
    grid-column: 2;
    grid-row: 1 / span 2;
  }
  .history-mobile-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin-top: 4px;
    font-size: 12px;
    color: #7d8ba2;
  }
  .history-worker {
    overflow-wrap: anywhere;
  }
  .history-mobile-meta time,
  .history-mobile-meta > a {
    white-space: nowrap;
  }
  .history-mobile-meta > a {
    margin-inline-start: auto;
    line-height: 24px;
  }
}
</style>
