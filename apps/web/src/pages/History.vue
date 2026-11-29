<script setup lang="ts">
import { onMounted, ref, onUnmounted } from 'vue';
import { Alert, Badge, Button, Card, Empty, Pagination, Table, Tag } from 'ant-design-vue';
import type { ColumnsType } from 'ant-design-vue/es/table';
import { ReloadOutlined } from '@ant-design/icons-vue';
import type { TaskDto } from '@digital-worker/contracts';
import { api, dateTime, describeError, statusLabels, statusColors } from '../lib/api';
const items = ref<TaskDto[]>([]);
const total = ref(0);
const current = ref(1);
const error = ref('');
const loading = ref(true);
const columns: ColumnsType<TaskDto> = [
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
  { title: '', key: 'action', width: 88, responsive: ['md'] },
];
async function load() {
  try {
    const result = await api<{ items: TaskDto[]; total: number }>(
      '/tasks?limit=10&offset=' + (current.value - 1) * 10,
    );
    items.value = result.items;
    total.value = result.total;
    error.value = '';
  } catch (e) {
    error.value = describeError(e);
  } finally {
    loading.value = false;
  }
}
function page(value: number) {
  current.value = value;
  void load();
}
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  void load();
  timer = setInterval(() => {
    void load();
  }, 3000);
});
onUnmounted(() => clearInterval(timer));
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
  <Alert v-if="error" type="error" show-icon :message="error" class="page-alert" />
  <Card class="history-card">
    <template #title
      ><span>全部任务 <Badge :count="total" :show-zero="true" color="#8b9bb8" /></span
    ></template>
    <template #extra
      ><Button type="text" @click="load"
        ><template #icon><ReloadOutlined aria-hidden="true" /></template>刷新记录</Button
      ></template
    >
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
        ><Empty description="还没有执行记录"
          ><Button @click="$router.push('/')">开启会话</Button></Empty
        ></template
      >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'task'"
          ><RouterLink :to="'/tasks/' + record.id" class="task-link">{{
            record.upload?.name || record.input.slice(0, 32)
          }}</RouterLink>
          <div class="table-input" :title="record.input">{{ record.input }}</div>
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
          </div></template
        >
        <Tag
          v-else-if="column.key === 'status'"
          :color="statusColors[(record as TaskDto).run.status]"
          >{{ statusLabels[(record as TaskDto).run.status] }}</Tag
        >
        <template v-else-if="column.key === 'createdAt'">{{ dateTime(record.createdAt) }}</template>
        <RouterLink v-else-if="column.key === 'action'" :to="'/tasks/' + record.id"
          >查看详情</RouterLink
        >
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
</template>

<style scoped>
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
