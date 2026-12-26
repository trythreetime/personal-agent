<script setup lang="ts">
import { ref } from 'vue';
import {
  Alert,
  Button,
  Dropdown,
  Empty,
  Input,
  List,
  ListItem,
  Menu,
  MenuItem,
  Modal,
  Spin,
  TypographyText,
} from 'ant-design-vue';
import {
  DeleteOutlined,
  EditOutlined,
  MoreOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  SearchOutlined,
} from '@ant-design/icons-vue';
import { isTerminal, type SessionDto } from '@digital-worker/contracts';
import { api, dateTime, describeError, statusLabels } from '../../lib/api';
import DeletionDialog from '../../ui/DeletionDialog.vue';
defineProps<{
  sessions: SessionDto[];
  selectedId: string | null;
  total: number;
  loading: boolean;
  busy: boolean;
  error: string;
  readonly?: boolean;
}>();
const search = defineModel<string>('search', { required: true });
const emit = defineEmits<{
  select: [id: string | null];
  more: [];
  retry: [];
  changed: [session: SessionDto];
}>();
const target = ref<SessionDto>();
const action = ref<'rename' | 'delete' | 'pin'>();
const title = ref('');
const saving = ref(false);
const actionError = ref('');
function open(session: SessionDto, operation: typeof action.value) {
  if (saving.value) return;
  target.value = session;
  action.value = operation;
  actionError.value = '';
  title.value = session.title;
  if (operation === 'pin') void save();
}
async function save() {
  const session = target.value;
  if (!session || saving.value || (action.value === 'rename' && !title.value.trim())) return;
  saving.value = true;
  actionError.value = '';
  try {
    const updated = await api<SessionDto>('/sessions/' + session.id, {
      method: action.value === 'delete' ? 'DELETE' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workerId: session.workerId,
        expectedRevision: session.revision,
        ...(action.value === 'pin'
          ? { pinned: !session.pinned }
          : action.value === 'rename'
            ? { title: title.value.trim() }
            : {}),
      }),
    });
    target.value = undefined;
    emit('changed', updated);
  } catch (e) {
    actionError.value = describeError(e);
    emit('retry');
  } finally {
    saving.value = false;
  }
}
async function refreshTarget() {
  if (!target.value || saving.value) return;
  saving.value = true;
  try {
    const updated = await api<SessionDto>('/sessions/' + target.value.id);
    target.value = updated;
    actionError.value = updated.deleted
      ? '会话已删除'
      : !isTerminal(updated.lastStatus)
        ? '请等待任务结束后刷新'
        : '';
  } catch (e) {
    actionError.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <aside class="session-sidebar" aria-label="当前数字人的会话">
    <Button
      type="primary"
      ghost
      block
      aria-label="新建会话"
      :disabled="busy || loading || readonly"
      @click="emit('select', null)"
      ><template #icon><PlusOutlined aria-hidden="true" /></template>新建会话</Button
    >
    <Input
      v-model:value="search"
      allow-clear
      :maxlength="80"
      aria-label="搜索会话标题"
      placeholder="搜索会话标题"
      class="session-search"
    >
      <template #prefix><SearchOutlined aria-hidden="true" /></template>
    </Input>
    <div class="session-list-heading">
      <TypographyText type="secondary">{{ search.trim() ? '搜索结果' : '历史会话' }}</TypographyText
      ><TypographyText type="secondary">{{ total }}</TypographyText>
    </div>
    <Alert v-if="error" type="error" :message="error" show-icon
      ><template #action><Button size="small" @click="emit('retry')">重试</Button></template></Alert
    >
    <Alert
      v-if="action === 'pin' && actionError"
      type="error"
      closable
      :message="actionError"
      @close="actionError = ''"
    />
    <div class="session-list">
      <Spin v-if="loading && !sessions.length" class="session-spinner" />
      <Empty
        v-else-if="!sessions.length"
        :image="Empty.PRESENTED_IMAGE_SIMPLE"
        :description="search.trim() ? '没有匹配的会话' : '还没有会话，发送消息开始交流。'"
      />
      <List v-else :data-source="sessions" row-key="id" :split="false">
        <template #renderItem="{ item }"
          ><ListItem class="session-list-row">
            <Button
              type="text"
              block
              class="session-item"
              :class="{ selected: selectedId === item.id }"
              :data-session-id="item.id"
              :aria-current="selectedId === item.id ? 'true' : undefined"
              :disabled="busy"
              @click="emit('select', item.id)"
              ><span class="session-title" :title="item.title"
                ><PushpinFilled v-if="item.pinned" aria-label="已置顶" class="pin-marker" />{{
                  item.title
                }}</span
              ><span class="session-item-meta"
                ><time>{{ dateTime(item.updatedAt) }}</time>
                <span>{{
                  item.lastStatus === 'running' || item.lastStatus === 'queued'
                    ? statusLabels[item.lastStatus as keyof typeof statusLabels]
                    : item.taskCount + ' 轮对话'
                }}</span></span
              ></Button
            >
            <Dropdown
              v-if="!readonly"
              :trigger="['click']"
              placement="bottomRight"
              :disabled="busy || saving"
            >
              <Button
                class="session-options"
                type="text"
                size="small"
                :aria-label="'会话操作 ' + item.title"
                :disabled="busy || saving"
                ><template #icon><MoreOutlined /></template
              ></Button>
              <template #overlay>
                <Menu>
                  <MenuItem key="pin" @click="open(item, 'pin')"
                    ><PushpinOutlined />{{ item.pinned ? '取消置顶' : '置顶会话' }}</MenuItem
                  >
                  <MenuItem key="rename" @click="open(item, 'rename')"
                    ><EditOutlined />重命名</MenuItem
                  >
                  <MenuItem
                    key="delete"
                    danger
                    :disabled="!isTerminal(item.lastStatus)"
                    @click="open(item, 'delete')"
                    ><DeleteOutlined />删除会话</MenuItem
                  >
                </Menu>
              </template>
            </Dropdown>
          </ListItem>
        </template>
      </List>
      <Button
        v-if="sessions.length < total"
        type="link"
        block
        :loading="loading"
        @click="emit('more')"
        >加载更多会话</Button
      >
    </div>
    <div class="session-sidebar-footer">会话与当前数字人独立关联</div>
    <Modal
      :open="Boolean(target && action === 'rename')"
      title="重命名会话"
      centered
      :confirm-loading="saving"
      :mask-closable="!saving"
      :closable="!saving"
      :keyboard="!saving"
      :ok-button-props="{ disabled: !title.trim() }"
      ok-text="保存"
      @ok="save"
      @cancel="target = undefined"
    >
      <Input
        v-model:value="title"
        aria-label="会话标题"
        :maxlength="80"
        show-count
        :disabled="saving"
        @press-enter="save"
      />
      <Alert v-if="actionError" type="error" :message="actionError" class="page-alert" />
    </Modal>
    <DeletionDialog
      v-if="target && action === 'delete'"
      open
      title="删除会话"
      :name="target.title"
      :identifier="target.taskCount + ' 轮对话'"
      :loading="saving"
      :error="actionError"
      @refresh="refreshTarget"
      @cancel="target = undefined"
      @confirm="save"
    >
      <p>
        删除后会话将从列表移除，无法继续发送消息。执行记录、回复和附件会保留，可从执行记录只读查看。
      </p>
    </DeletionDialog>
  </aside>
</template>
