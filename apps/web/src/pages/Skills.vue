<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  DescriptionsItem,
  Drawer,
  Empty,
  Form,
  FormItem,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  TabPane,
  Tag,
  Textarea,
} from 'ant-design-vue';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons-vue';
import {
  skillWriteSchema,
  type SkillListDto,
  type SkillSummaryDto,
  type SkillDetailDto,
  type WorkerDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../lib/api';

const data = ref<SkillListDto>({ revision: 0, items: [] });
const workers = ref<WorkerDto[]>([]);
const loading = ref(false),
  saving = ref(false),
  open = ref(false);
const error = ref(''),
  formError = ref(''),
  search = ref('');
const editing = ref<string | null>(null);
const revision = ref(0),
  document = ref(''),
  workerIds = ref<string[]>([]);
const resources = ref<Array<{ key: string; path: string; content: string }>>([]);
const activeResource = ref('');
const details = ref<SkillDetailDto | null>(null);
const columns = [
  { title: '技能', key: 'name', width: 200 },
  { title: '说明', dataIndex: 'description', key: 'description' },
  { title: '绑定数字人', key: 'workers', width: 180 },
  { title: '版本 / 资源', key: 'version', width: 160 },
  { title: '操作', key: 'actions', width: 120 },
];
const filtered = computed(() =>
  data.value.items.filter((item) =>
    (item.name + ' ' + item.id + ' ' + item.description)
      .toLowerCase()
      .includes(search.value.trim().toLowerCase()),
  ),
);
const workerOptions = computed(() =>
  workers.value.map((worker) => ({ value: worker.id, label: worker.name })),
);
function workerName(id: string) {
  return workers.value.find((worker) => worker.id === id)?.name ?? id;
}
async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [skills, directory] = await Promise.all([
      api<SkillListDto>('/skills'),
      api<{ items: WorkerDto[] }>('/workers'),
    ]);
    data.value = skills;
    workers.value = directory.items;
  } catch (e) {
    error.value = describeError(e);
  } finally {
    loading.value = false;
  }
}
async function edit(item?: SkillSummaryDto) {
  error.value = '';
  formError.value = '';
  try {
    const detail = item
      ? await api<SkillDetailDto>('/skills/' + encodeURIComponent(item.id))
      : null;
    editing.value = detail?.id ?? null;
    revision.value = detail?.revision ?? data.value.revision;
    document.value =
      detail?.document ??
      '---\nname: project-analysis\ndisplayName: 项目分析\ndescription: 根据仓库资料梳理能力、待办与验收标准。\n---\n\n# 项目分析\n\n读取已授权的项目资料，区分事实与推断。给出优先级、开发任务和可验证的验收标准，并附来源。\n';
    workerIds.value = [...(detail?.workerIds ?? [])];
    resources.value = Object.entries(detail?.resources ?? {}).map(([path, content]) => ({
      key: crypto.randomUUID(),
      path,
      content,
    }));
    activeResource.value = resources.value[0]?.key ?? '';
    open.value = true;
  } catch (e) {
    error.value = describeError(e);
  }
}
function addResource() {
  if (resources.value.length >= 64) return;
  const key = crypto.randomUUID();
  resources.value.push({ key, path: '', content: '' });
  activeResource.value = key;
}
function removeResource(key: string) {
  resources.value = resources.value.filter((item) => item.key !== key);
  if (activeResource.value === key) activeResource.value = resources.value[0]?.key ?? '';
}
async function inspect(item: SkillSummaryDto) {
  error.value = '';
  try {
    details.value = await api<SkillDetailDto>('/skills/' + encodeURIComponent(item.id));
  } catch (e) {
    error.value = describeError(e);
  }
}
async function save() {
  formError.value = '';
  const paths = resources.value.map((item) => item.path);
  if (new Set(paths).size !== paths.length) {
    formError.value = '引用资源路径不能重复';
    return;
  }
  const value = skillWriteSchema.safeParse({
    document: document.value,
    resources: Object.fromEntries(resources.value.map((item) => [item.path, item.content])),
    workerIds: workerIds.value,
    expectedRevision: revision.value,
  });
  if (!value.success) {
    formError.value =
      '请检查正文、资源数量与路径：仅支持 references/ 或 assets/ 下的文本文件，不允许路径穿越。';
    return;
  }
  saving.value = true;
  try {
    data.value = await api<SkillListDto>(
      editing.value ? '/skills/' + encodeURIComponent(editing.value) : '/skills',
      {
        method: editing.value ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value.data),
      },
    );
    open.value = false;
  } catch (e) {
    formError.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<template>
  <section class="page-heading compact-page-heading">
    <div>
      <div class="eyebrow">CAPABILITIES</div>
      <h1>Skill 管理</h1>
      <p>编辑技能与引用资料，配置数字人的工作方法。</p>
    </div>
    <Button type="primary" @click="edit()"
      ><template #icon><PlusOutlined aria-hidden="true" /></template>新增技能</Button
    >
  </section>
  <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
  <Card title="技能库" class="mcp-table-card" :body-style="{ padding: 0 }">
    <template #extra
      ><Space wrap
        ><Input
          v-model:value="search"
          aria-label="搜索技能"
          placeholder="搜索技能"
          allow-clear /><Button aria-label="刷新技能列表" :loading="loading" @click="load"
          ><template #icon><ReloadOutlined aria-hidden="true" /></template></Button></Space
    ></template>
    <Table
      :data-source="filtered"
      :columns="columns"
      row-key="id"
      :loading="loading"
      size="small"
      :scroll="{ x: 800 }"
      :pagination="{ pageSize: 10, hideOnSinglePage: true }"
    >
      <template #emptyText><Empty description="暂无技能，新增技能后即可绑定数字人。" /></template>
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'"
          ><strong>{{ record.name }}</strong>
          <div class="mcp-secondary">{{ record.id }}</div></template
        >
        <template v-else-if="column.key === 'workers'"
          ><Space wrap :size="[0, 4]"
            ><Tag v-for="id in record.workerIds" :key="id">{{ workerName(id) }}</Tag
            ><span v-if="!record.workerIds.length" class="mcp-secondary">未绑定数字人</span></Space
          ></template
        >
        <template v-else-if="column.key === 'version'"
          ><code :title="record.version">{{ record.version.slice(0, 12) }}</code>
          <div class="mcp-secondary">{{ record.resourcePaths.length }} 个引用资源</div></template
        >
        <template v-else-if="column.key === 'actions'"
          ><Space :size="0"
            ><Button
              type="link"
              size="small"
              :aria-label="'查看技能 ' + record.name"
              @click="inspect(record as SkillSummaryDto)"
              >详情</Button
            ><Button
              type="link"
              size="small"
              :aria-label="'编辑技能 ' + record.name"
              @click="edit(record as SkillSummaryDto)"
              >编辑</Button
            ></Space
          ></template
        >
      </template>
    </Table>
  </Card>
  <p class="mcp-page-note">
    保存后新任务立即使用新版本，已有任务保留技能快照。技能只能使用数字人已获授权的工具。
  </p>

  <Drawer
    root-class-name="skill-editor"
    :open="open"
    :title="editing ? '编辑技能' : '新增技能'"
    width="min(960px, 100vw)"
    :mask-closable="!saving"
    :keyboard="!saving"
    :closable="!saving"
    destroy-on-close
    @close="open = false"
  >
    <Form layout="vertical" @submit.prevent="save">
      <Alert v-if="formError" :message="formError" type="error" show-icon class="page-alert" />
      <FormItem
        label="绑定数字人"
        html-for="skill-workers"
        extra="留空只保存技能。数字人需要已获得 load_skill 和所需资源读取工具的授权。"
      >
        <Select
          id="skill-workers"
          :value="workerIds"
          @update:value="(value) => (workerIds = value as string[])"
          mode="multiple"
          :options="workerOptions"
          placeholder="选择数字人（可选）"
        />
      </FormItem>
      <div class="skill-editor-grid">
        <FormItem
          label="SKILL.md"
          html-for="skill-document"
          :extra="
            editing
              ? 'name 为技能 ID，创建后不可修改。支持 name、description、displayName 元数据。'
              : '以 YAML 元数据开头，包含 name、description，可选 displayName；其后填写技能正文。'
          "
          required
        >
          <Textarea
            id="skill-document"
            v-model:value="document"
            :rows="20"
            spellcheck="false"
            class="skill-source"
          />
        </FormItem>
        <section aria-label="引用资源编辑器" class="skill-resources">
          <Space class="skill-resource-heading"
            ><strong>引用资源（{{ resources.length }}/64）</strong
            ><Button size="small" :disabled="resources.length >= 64" @click="addResource"
              >添加引用资源</Button
            ></Space
          >
          <p class="mcp-secondary">
            正文与单个资源最多 2 MiB，总量最多 8 MiB。支持 md、txt、json、yaml、yml、csv。
          </p>
          <Empty
            v-if="!resources.length"
            description="按需添加文本资料，由 read_skill_resource 读取。"
            :image="Empty.PRESENTED_IMAGE_SIMPLE"
          />
          <Tabs v-else v-model:active-key="activeResource" size="small">
            <TabPane
              v-for="(resource, index) in resources"
              :key="resource.key"
              :tab="'资源 ' + (index + 1)"
            >
              <FormItem label="资源路径" :html-for="'skill-path-' + resource.key"
                ><Input
                  :id="'skill-path-' + resource.key"
                  v-model:value="resource.path"
                  placeholder="references/guide.md"
              /></FormItem>
              <FormItem label="资源内容" :html-for="'skill-content-' + resource.key"
                ><Textarea
                  :id="'skill-content-' + resource.key"
                  v-model:value="resource.content"
                  :rows="14"
                  class="skill-source"
                  spellcheck="false"
              /></FormItem>
              <Button danger size="small" @click="removeResource(resource.key)">移除此资源</Button>
            </TabPane>
          </Tabs>
        </section>
      </div>
    </Form>
    <template #footer
      ><div class="skill-editor-footer">
        <Button :disabled="saving" @click="open = false">取消</Button
        ><Button type="primary" :loading="saving" @click="save">保存技能</Button>
      </div></template
    >
  </Drawer>
  <Modal
    :open="Boolean(details)"
    title="技能详情"
    :footer="null"
    width="min(800px, 94vw)"
    @cancel="details = null"
  >
    <template v-if="details">
      <Descriptions :column="1" size="small" bordered
        ><DescriptionsItem label="名称">{{ details.name }}（{{ details.id }}）</DescriptionsItem
        ><DescriptionsItem label="描述">{{ details.description }}</DescriptionsItem
        ><DescriptionsItem label="版本"
          ><code class="skill-version">{{ details.version }}</code></DescriptionsItem
        ><DescriptionsItem label="绑定数字人">{{
          details.workerIds.map(workerName).join('、') || '未绑定'
        }}</DescriptionsItem></Descriptions
      >
      <Tabs
        ><TabPane key="document" tab="SKILL.md">
          <pre class="skill-preview">{{ details.document }}</pre></TabPane
        ><TabPane v-for="path in details.resourcePaths" :key="path" :tab="path">
          <pre class="skill-preview">{{ details.resources[path] }}</pre>
        </TabPane></Tabs
      >
    </template>
  </Modal>
</template>

<style scoped>
.skill-editor-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 20px;
}
.skill-resources {
  min-width: 0;
}
.skill-resource-heading {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.skill-source {
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: 13px;
}
.skill-editor-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.skill-preview {
  max-height: 50dvh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  background: #f7f9fc;
  padding: 12px;
}
.skill-version {
  overflow-wrap: anywhere;
}
@media (max-width: 767px) {
  .skill-editor-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
