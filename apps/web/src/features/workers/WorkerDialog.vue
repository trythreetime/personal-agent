<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import {
  Alert,
  Avatar,
  Button,
  Drawer,
  Grid,
  Space,
  Spin,
  Tag,
  Textarea,
  TypographyTitle,
  Upload,
} from 'ant-design-vue';
import type { UploadProps } from 'ant-design-vue';
import {
  CloseOutlined,
  FileTextOutlined,
  InfoCircleOutlined,
  MenuOutlined,
  PaperClipOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons-vue';
import type {
  SessionDto,
  TaskDto,
  TaskPage,
  UploadDto,
  WorkerDto,
} from '@digital-worker/contracts';
import { isTerminal } from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';
import { useRun } from '../tasks/useRun';
import ConversationTurn from './ConversationTurn.vue';
import { useSessionDirectory } from './useSessionDirectory';
import SessionSidebar from './SessionSidebar.vue';
import WorkerDetails from './WorkerDetails.vue';

const props = defineProps<{ worker: WorkerDto; sessionId?: string; focusTaskId?: string }>();
const emit = defineEmits<{ close: []; session: [id: string | null] }>();
const conversation = ref<HTMLElement | null>(null);
const composer = ref<{ focus: () => void } | null>(null);
const closeButton = ref<{ focus: () => void } | null>(null);
const screens = Grid.useBreakpoint();
const mobile = computed(() => !screens.value.md);
const { sessions, sessionTotal, listLoading, listError, search, refreshSessions, startPolling } =
  useSessionDirectory(props.worker.id);
const selected = ref<SessionDto>();
const newerCount = ref(0);
const focused = ref<string>();
const selectedId = ref<string | null>(props.sessionId ?? null);
const turns = ref<TaskDto[]>([]);
const canSend = computed(
  () =>
    props.worker.ready &&
    !selected.value?.deleted &&
    !newerCount.value &&
    (!selectedId.value || turns.value.length > 0),
);
const taskTotal = ref(0);
const loading = ref(false);
const submitting = ref(false);
const detailsOpen = ref(false);
const sidebarOpen = ref(false);
const input = ref('');
const file = ref<File | null>(null);
const formError = ref('');
const { task, events, text, connection, error, load, cancel, stop } = useRun();
const active = computed(() => Boolean(task.value && !isTerminal(task.value.run.status)));
const visibleTurns = computed(() =>
  turns.value.map((turn) => (turn.id === task.value?.id ? task.value : turn)),
);
watch(sessions, async (items, _, onCleanup) => {
  const id = selectedId.value;
  if (!id || listLoading.value || selected.value?.deleted) return;
  let current = items.find((session) => session.id === id);
  // A filtered or paginated list may omit the selected session. Keep its
  // actual title and read-only state even if another tab removes it.
  if (!current) {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    try {
      current = await api<SessionDto>('/sessions/' + encodeURIComponent(id), {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        selectedId.value !== id ||
        current.workerId !== props.worker.id
      )
        return;
    } catch (e) {
      if (!controller.signal.aborted && selectedId.value === id) listError.value = describeError(e);
      return;
    }
  }
  if (!selected.value || current.revision >= selected.value.revision) selected.value = current;
});
async function onSessionChanged(session: SessionDto) {
  if (session.id === selectedId.value) {
    if (session.deleted) await chooseSession(null);
    else selected.value = session;
  }
  await refreshSessions();
}
const contextualFile = computed(
  () => [...turns.value].reverse().find((turn) => turn.upload)?.upload ?? null,
);
let upload: UploadDto | null = null;
let key = crypto.randomUUID();
let generation = 0;
let disposed = false;
function focusInput() {
  if (disposed || detailsOpen.value) return;
  if (active.value || loading.value || !canSend.value) closeButton.value?.focus();
  else composer.value?.focus();
}
function clearRun() {
  stop();
  task.value = null;
  events.value = [];
  text.value = '';
  error.value = '';
}
async function chooseSession(id: string | null, notify = true) {
  if (submitting.value) return;
  const current = ++generation;
  selectedId.value = id;
  selected.value = undefined;
  focused.value = notify ? undefined : props.focusTaskId;
  newerCount.value = 0;
  sidebarOpen.value = false;
  clearRun();
  turns.value = [];
  taskTotal.value = 0;
  formError.value = '';
  input.value = '';
  file.value = null;
  upload = null;
  key = crypto.randomUUID();
  if (notify) emit('session', id);
  if (!id) {
    loading.value = false;
    await nextTick();
    focusInput();
    return;
  }
  loading.value = true;
  try {
    const session = await api<SessionDto>(`/sessions/${encodeURIComponent(id)}`);
    if (current !== generation) return;
    if (session.workerId !== props.worker.id) {
      formError.value = '该会话不属于当前数字人';
      return;
    }
    selected.value = session;
    const params = new URLSearchParams({ workerId: props.worker.id, sessionId: id, limit: '20' });
    if (focused.value) params.set('focusTaskId', focused.value);
    const result = await api<TaskPage>('/tasks?' + params);
    if (current !== generation) return;
    turns.value = result.items.reverse();
    newerCount.value = result.offset;
    taskTotal.value = result.total;
    const latest = turns.value.at(-1);
    if (latest && !newerCount.value) await load(latest.id);
    if (current !== generation) return;
    await scrollToConversation();
  } catch (e) {
    if (current === generation) formError.value = describeError(e);
  } finally {
    if (current === generation) {
      loading.value = false;
      await nextTick();
      focusInput();
    }
  }
}
async function moreMessages(earlier: boolean) {
  if (!selectedId.value || loading.value) return;
  const id = selectedId.value;
  const current = generation;
  const oldHeight = conversation.value?.scrollHeight ?? 0;
  loading.value = true;
  try {
    const limit = earlier ? 20 : Math.min(20, newerCount.value);
    const offset = earlier ? newerCount.value + turns.value.length : newerCount.value - limit;
    const result = await api<TaskPage>(
      `/tasks?workerId=${encodeURIComponent(props.worker.id)}&sessionId=${encodeURIComponent(id)}&limit=${limit}&offset=${offset}`,
    );
    if (current !== generation) return;
    if (result.total !== taskTotal.value) {
      formError.value = '会话有新消息，请重新打开会话。';
      return;
    }
    const batch = result.items.reverse();
    if (earlier) turns.value = [...batch, ...turns.value];
    else {
      turns.value.push(...batch);
      newerCount.value = offset;
      if (!offset && turns.value.length) await load(turns.value.at(-1)!.id);
    }
    await nextTick();
    if (earlier && conversation.value && current === generation)
      conversation.value.scrollTop += conversation.value.scrollHeight - oldHeight;
  } catch (e) {
    if (current === generation) formError.value = describeError(e);
  } finally {
    if (current === generation) loading.value = false;
  }
}
async function scrollToConversation() {
  await nextTick();
  if (focused.value) {
    conversation.value
      ?.querySelector(`[data-task-id="${CSS.escape(focused.value)}"]`)
      ?.scrollIntoView({ block: 'start' });
  } else if (conversation.value) conversation.value.scrollTop = conversation.value.scrollHeight;
}
watch(text, async () => {
  const element = conversation.value;
  if (focused.value && focused.value !== task.value?.id) return;
  if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 160) {
    await nextTick();
    element.scrollTop = element.scrollHeight;
  }
});
watch(
  () => task.value?.run.status,
  (status) => {
    if (status && isTerminal(status)) {
      if (task.value)
        turns.value = turns.value.map((turn) => (turn.id === task.value!.id ? task.value! : turn));
      void refreshSessions();
    }
  },
);
watch(
  () => [props.sessionId, props.focusTaskId] as const,
  ([id, focus]) => {
    if ((id ?? null) !== selectedId.value || focus !== focused.value)
      void chooseSession(id ?? null, false);
  },
);
watch(input, () => {
  key = crypto.randomUUID();
});
function chooseFile(value?: File) {
  if (!value) return;
  if (!/\.(md|txt)$/i.test(value.name) || !value.size || value.size > 2_097_152) {
    formError.value = '请选择不超过 2 MiB 的非空 Markdown 或 TXT 文件';
    return;
  }
  file.value = value;
  upload = null;
  key = crypto.randomUUID();
  formError.value = '';
}
const beforeUpload: UploadProps['beforeUpload'] = (value) => {
  chooseFile(value);
  return false;
};
function removeFile() {
  file.value = null;
  upload = null;
  key = crypto.randomUUID();
}
function sample() {
  chooseFile(
    new File(
      [
        '# 读书清单工具需求\n\n记录书名、作者和阅读状态，支持添加、编辑、删除与筛选，刷新后保留记录。\n\n首版通过网页操作，不需要账号或多人协作。',
      ],
      '示例需求.md',
      { type: 'text/markdown' },
    ),
  );
  input.value = '请分析这份文档，梳理核心功能、开发任务、验收标准和待确认问题。';
}
async function send() {
  if (!input.value.trim() || submitting.value || active.value || loading.value || !canSend.value)
    return;
  submitting.value = true;
  formError.value = '';
  try {
    if (file.value && !upload) {
      const body = new FormData();
      body.append('file', file.value);
      upload = await api<UploadDto>('/uploads', { method: 'POST', body });
    }
    const value = await api<TaskDto>('/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({
        workerId: props.worker.id,
        input: input.value,
        ...(selectedId.value ? { sessionId: selectedId.value } : {}),
        ...(upload ? { uploadId: upload.id } : {}),
      }),
    });
    if (disposed) return;
    focused.value = undefined;
    if (!selectedId.value) search.value = '';
    selectedId.value = value.sessionId;
    emit('session', value.sessionId);
    turns.value.push(value);
    taskTotal.value++;
    input.value = '';
    file.value = null;
    upload = null;
    key = crypto.randomUUID();
    await load(value.id);
    await refreshSessions();
    await scrollToConversation();
  } catch (e) {
    formError.value = describeError(e);
  } finally {
    submitting.value = false;
    await nextTick();
    focusInput();
  }
}
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  }
}
onMounted(async () => {
  await refreshSessions();
  if (disposed) return;
  await chooseSession(props.sessionId ?? sessions.value[0]?.id ?? null, !props.sessionId);
  if (disposed) return;
  startPolling();
});
onBeforeUnmount(() => {
  disposed = true;
  generation++;
});
</script>

<template>
  <Drawer
    :open="true"
    :closable="false"
    :keyboard="!sidebarOpen && !detailsOpen"
    :push="false"
    placement="right"
    destroy-on-close
    :width="mobile ? '100%' : 'min(1180px, 94vw)'"
    root-class-name="worker-drawer"
    @close="emit('close')"
  >
    <section
      class="worker-drawer-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="worker-dialog-title"
    >
      <header class="worker-dialog-header">
        <div class="dialog-identity">
          <Avatar :size="36" shape="square" class="directory-avatar">{{
            worker.name.slice(0, 1)
          }}</Avatar>
          <div>
            <TypographyTitle :level="5" id="worker-dialog-title">{{ worker.name }}</TypographyTitle>
            <div class="identity-subtitle">
              {{ worker.role }} · {{ worker.mode === 'demo' ? '本地演示' : worker.modelName }}
            </div>
          </div>
        </div>
        <Space :size="8"
          ><Button type="text" aria-haspopup="dialog" @click="detailsOpen = true"
            ><template #icon><InfoCircleOutlined aria-hidden="true" /></template>数字人详情</Button
          ><Button
            ref="closeButton"
            type="text"
            shape="circle"
            aria-label="关闭对话"
            @click="emit('close')"
            ><template #icon><CloseOutlined aria-hidden="true" /></template></Button
        ></Space>
      </header>
      <div class="worker-drawer-body" :class="{ 'is-mobile': mobile }">
        <SessionSidebar
          v-if="!mobile"
          v-model:search="search"
          @changed="onSessionChanged"
          :sessions="sessions"
          :selected-id="selectedId"
          :total="sessionTotal"
          :loading="listLoading"
          :busy="submitting || loading"
          :error="listError"
          :readonly="worker.archived"
          @select="chooseSession"
          @more="refreshSessions(true)"
          @retry="refreshSessions()"
        />
        <Drawer
          v-if="mobile"
          :open="sidebarOpen"
          placement="left"
          :width="270"
          :get-container="false"
          :root-style="{ position: 'absolute' }"
          root-class-name="sessions-drawer"
          :body-style="{ padding: 0 }"
          :push="false"
          title="会话列表"
          @close="sidebarOpen = false"
        >
          <div class="session-drawer-panel" role="dialog" aria-modal="true" aria-label="会话列表">
            <SessionSidebar
              v-model:search="search"
              @changed="onSessionChanged"
              :sessions="sessions"
              :selected-id="selectedId"
              :total="sessionTotal"
              :loading="listLoading"
              :busy="submitting || loading"
              :error="listError"
              :readonly="worker.archived"
              @select="chooseSession"
              @more="refreshSessions(true)"
              @retry="refreshSessions()"
            />
          </div>
        </Drawer>
        <section class="chat-workspace" aria-label="会话内容">
          <header class="chat-heading">
            <Button v-if="mobile" type="text" aria-label="打开会话列表" @click="sidebarOpen = true"
              ><template #icon><MenuOutlined aria-hidden="true" /></template
            ></Button>
            <div>
              <h3>{{ selected?.title || (selectedId ? '会话' : '新会话') }}</h3>
              <span>{{
                selected?.deleted
                  ? '已删除 · 只读'
                  : active
                    ? '正在回复'
                    : selectedId
                      ? '内容自动保存'
                      : '开始与数字人交流'
              }}</span>
            </div>
            <Tag v-if="worker.mode === 'demo'">演示模式</Tag>
          </header>
          <Alert
            v-if="worker.mode === 'demo'"
            type="info"
            banner
            message="本地固定流程演示，不调用真实模型。"
            class="chat-demo-notice"
          />
          <div ref="conversation" class="conversation-scroll" aria-label="对话消息">
            <Button
              v-if="turns.length + newerCount < taskTotal"
              type="link"
              block
              :loading="loading"
              @click="moreMessages(true)"
              >加载更早的消息</Button
            >
            <div v-if="loading && !turns.length" class="conversation-loading">
              <Spin tip="正在读取会话…" />
            </div>
            <div v-else-if="!turns.length" class="chat-welcome">
              <Avatar :size="64" shape="square" class="directory-avatar">{{
                worker.name.slice(0, 1)
              }}</Avatar
              ><TypographyTitle :level="4">你好，我是{{ worker.name }}</TypographyTitle>
              <p>{{ worker.description }}</p>
              <Space wrap :size="[4, 8]"
                ><Tag v-for="skill in worker.skills" :key="skill.id" color="blue">{{
                  skill.name
                }}</Tag></Space
              ><Space direction="vertical">
                <Button @click="sample">从一份示例需求开始</Button>
                <Button
                  v-if="worker.tools.includes('mcp_reference__read_note')"
                  type="link"
                  @click="
                    input = '查询示例资料：请说明示例项目代号、平台能力，并注明资料来源和版本。';
                    focusInput();
                  "
                  >查询 MCP 示例资料</Button
                >
              </Space>
            </div>
            <ConversationTurn
              v-for="turn in visibleTurns"
              :key="turn.id"
              :task="turn"
              :class="{ 'focused-turn': turn.id === focused }"
              :worker-name="worker.name"
              :text="turn.id === task?.id ? text : undefined"
              :events="turn.id === task?.id ? events : undefined"
            />
            <Button
              v-if="newerCount"
              type="link"
              block
              :loading="loading"
              @click="moreMessages(false)"
              >加载更新的消息</Button
            >
          </div>
          <Alert
            v-if="error || formError"
            type="error"
            show-icon
            :message="formError || error"
            class="chat-error"
          />
          <Alert
            v-if="!worker.ready"
            type="warning"
            show-icon
            :message="worker.unavailableReason || '数字人暂不可用'"
            class="chat-error"
          />
          <Alert
            v-if="selected?.deleted"
            type="info"
            show-icon
            message="会话已删除，仅可查看历史。"
            class="chat-error"
          />
          <div v-if="newerCount" class="history-jump">
            <span>还有 {{ newerCount }} 条更新的消息</span>
            <Button type="primary" :disabled="loading" @click="chooseSession(selectedId)"
              >返回最新消息</Button
            >
          </div>
          <form v-else class="chat-composer" @submit.prevent="send">
            <Tag v-if="file" color="blue" class="composer-attachment"
              ><FileTextOutlined aria-hidden="true" /> {{ file.name
              }}<Button
                type="text"
                size="small"
                aria-label="移除附件"
                :disabled="submitting"
                @click="removeFile"
                ><template #icon><CloseOutlined aria-hidden="true" /></template></Button
            ></Tag>
            <div v-else-if="contextualFile" class="contextual-file">
              <FileTextOutlined aria-hidden="true" /> 本会话文档：{{ contextualFile.name }}
            </div>
            <label for="chat-message" class="visually-hidden">消息内容</label>
            <Textarea
              id="chat-message"
              ref="composer"
              v-model:value="input"
              :bordered="false"
              :auto-size="{ minRows: 1, maxRows: 5 }"
              placeholder="输入消息，或上传一份文档开始交流…"
              :maxlength="10000"
              :disabled="submitting || active || !canSend || loading"
              @keydown="keyboard"
            />
            <div class="composer-toolbar">
              <Space :size="4">
                <Upload
                  data-testid="document-upload"
                  accept=".md,.txt"
                  :before-upload="beforeUpload"
                  :show-upload-list="false"
                  :max-count="1"
                  :disabled="submitting || active || loading || !canSend"
                  ><Button type="text" :disabled="submitting || active || loading || !canSend"
                    ><template #icon><PaperClipOutlined aria-hidden="true" /></template
                    >上传文档</Button
                  ></Upload
                >
                <Button
                  v-if="!selectedId"
                  type="text"
                  :disabled="submitting || active"
                  @click="sample"
                  >使用示例</Button
                > </Space
              ><Button v-if="active" @click="cancel"
                ><template #icon><StopOutlined aria-hidden="true" /></template>停止生成</Button
              ><Button
                v-else
                type="primary"
                html-type="submit"
                :loading="submitting"
                :disabled="!input.trim() || submitting || loading || !canSend"
                ><template #icon><SendOutlined aria-hidden="true" /></template
                >{{ submitting ? '发送中…' : '发送消息' }}</Button
              >
            </div>
            <div class="composer-footnote">
              {{
                connection === 'reconnecting'
                  ? '连接恢复中，已保存内容会自动补读'
                  : 'Enter 发送 · Shift + Enter 换行'
              }}
            </div>
          </form>
        </section>
      </div>
    </section>
  </Drawer>
  <WorkerDetails :worker="worker" :open="detailsOpen" @close="detailsOpen = false" />
</template>
