<script setup lang="ts">
import { onMounted, ref, computed } from 'vue';
import {
  Alert,
  Button,
  Card,
  Empty,
  FormItem,
  Input,
  Modal,
  Space,
  Spin,
  Tag,
} from 'ant-design-vue';
import { ReloadOutlined, RollbackOutlined } from '@ant-design/icons-vue';
import type {
  BackupSummary,
  BackupRestorePreview,
  BackupRestoreResult,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';
const emit = defineEmits<{ restored: [] }>();
const items = ref<BackupSummary[]>([]),
  preview = ref<BackupRestorePreview | null>(null);
const loading = ref(false),
  inspecting = ref(false),
  restoring = ref(false);
const error = ref(''),
  modalError = ref(''),
  confirmation = ref('');
const result = ref<BackupRestoreResult | null>(null);
const canConfirm = computed(
  () =>
    confirmation.value === '恢复备份' &&
    preview.value?.canRestore &&
    !inspecting.value &&
    !modalError.value,
);
function date(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('zh-CN', { hour12: false });
}
async function load() {
  loading.value = true;
  error.value = '';
  try {
    items.value = (await api<{ items: BackupSummary[] }>('/system/backups')).items;
  } catch (e) {
    error.value = describeError(e);
  } finally {
    loading.value = false;
  }
}
async function inspect(id: string) {
  inspecting.value = true;
  modalError.value = '';
  confirmation.value = '';
  try {
    preview.value = await api<BackupRestorePreview>(
      '/system/backups/' + encodeURIComponent(id) + '/preview',
    );
  } catch (e) {
    if (preview.value) modalError.value = describeError(e);
    else error.value = describeError(e);
  } finally {
    inspecting.value = false;
  }
}
async function restore() {
  if (!canConfirm.value || restoring.value || !preview.value) return;
  restoring.value = true;
  modalError.value = '';
  try {
    const { sessions, tasks, uploads } = preview.value.current;
    result.value = await api<BackupRestoreResult>('/system/restore-backup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        backupId: preview.value.backup.id,
        backupVersion: preview.value.backupVersion,
        confirmation: confirmation.value,
        expectedRevisions: preview.value.revisions,
        expectedStatistics: { sessions, tasks, uploads },
      }),
    });
    preview.value = null;
    confirmation.value = '';
    emit('restored');
    await load();
  } catch (e) {
    modalError.value = describeError(e);
    confirmation.value = '';
  } finally {
    restoring.value = false;
  }
}
onMounted(load);
defineExpose({ refresh: load });
</script>
<template>
  <Card :bordered="false" class="backup-settings-card">
    <div class="backup-heading">
      <div>
        <h2><RollbackOutlined aria-hidden="true" /> 从备份恢复</h2>
        <p>选择平台生成的完整备份，恢复配置、会话和文件。恢复前会自动备份当前数据。</p>
      </div>
      <Button
        type="text"
        aria-label="刷新备份列表"
        :loading="loading"
        :disabled="restoring"
        @click="load"
        ><template #icon><ReloadOutlined aria-hidden="true" /></template>刷新</Button
      >
    </div>
    <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
    <Alert
      v-if="result"
      type="success"
      show-icon
      message="已从备份恢复"
      :description="'当前数据已保存为恢复前备份：' + result.safetyBackupId"
      class="page-alert"
    />
    <div v-if="loading" class="backup-empty"><Spin size="small" /> 正在检查备份…</div>
    <Empty
      v-else-if="!items.length"
      description="暂无平台备份"
      :image="Empty.PRESENTED_IMAGE_SIMPLE"
    />
    <ul v-else class="backup-list">
      <li v-for="item in items" :key="item.id" :data-backup-id="item.id">
        <div class="backup-info">
          <strong>{{ date(item.createdAt) }}</strong
          ><code>{{ item.id }}</code>
          <p v-if="item.counts">
            {{ item.counts.workers }} 位数字人 · {{ item.counts.skills }} 项技能 ·
            {{ item.counts.mcp }} 个 MCP · {{ item.counts.sessions }} 个会话 ·
            {{ item.counts.tasks }} 个任务 · {{ item.counts.uploads }} 个上传文件
          </p>
          <p v-else><Tag color="default">不可恢复</Tag>{{ item.unavailableReason }}</p>
        </div>
        <Button
          :disabled="!item.available || restoring || inspecting"
          :aria-label="'恢复备份 ' + item.id"
          @click="inspect(item.id)"
          >恢复此备份</Button
        >
      </li>
    </ul>
    <p class="backup-footnote">
      已有备份、当前权限策略、模型配置及凭证和服务端环境配置会保留。外部备份请先将完整备份目录放回本机数据目录的
      backups 文件夹。
    </p>
  </Card>
  <Modal
    v-if="preview"
    :open="true"
    title="确认恢复备份"
    :footer="null"
    centered
    destroy-on-close
    width="min(560px, calc(100vw - 32px))"
    :mask-closable="!restoring && !inspecting"
    :keyboard="!restoring && !inspecting"
    :closable="!restoring && !inspecting"
    @cancel="preview = null"
  >
    <Alert
      type="warning"
      show-icon
      message="当前数据将被备份内容替换"
      description="恢复前会自动保存当前状态；当前数据与所选备份不会合并，原备份会保留。"
    />
    <div class="backup-restore-scope">
      <strong>所选备份：{{ date(preview.backup.createdAt) }}</strong
      ><code>{{ preview.backup.id }}</code>
      <p>
        替换当前 {{ preview.current.sessions }} 个会话、{{ preview.current.tasks }} 个任务和
        {{ preview.current.uploads }} 个上传文件。
      </p>
      <p v-if="preview.backup.counts">
        恢复 {{ preview.backup.counts.workers }} 位数字人、{{
          preview.backup.counts.skills
        }}
        项技能、{{ preview.backup.counts.mcp }} 个 MCP，以及
        {{ preview.backup.counts.sessions }} 个会话、{{ preview.backup.counts.tasks }} 个任务和
        {{ preview.backup.counts.uploads }} 个上传文件。
      </p>
    </div>
    <Alert
      v-if="modalError || !preview.canRestore"
      type="error"
      show-icon
      :message="modalError || preview.unavailableReason || '暂时无法恢复'"
      class="page-alert"
    />
    <FormItem label="输入“恢复备份”以确认" html-for="backup-confirmation"
      ><Input
        id="backup-confirmation"
        v-model:value="confirmation"
        autocomplete="off"
        :disabled="restoring || inspecting"
        placeholder="恢复备份"
        @press-enter="restore"
    /></FormItem>
    <div class="backup-confirm-actions">
      <Button
        type="text"
        :disabled="restoring"
        :loading="inspecting"
        @click="inspect(preview.backup.id)"
        >刷新恢复范围</Button
      ><Space
        ><Button :disabled="restoring || inspecting" @click="preview = null">取消</Button
        ><Button type="primary" danger :disabled="!canConfirm" :loading="restoring" @click="restore"
          >备份当前数据并恢复</Button
        ></Space
      >
    </div>
  </Modal>
</template>
<style scoped>
.backup-settings-card {
  max-width: 960px;
  margin-top: 20px;
  border-radius: 12px;
}
.backup-heading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 20px;
}
.backup-heading h2 {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 600;
}
.backup-heading p,
.backup-info p,
.backup-footnote {
  color: #7c899d;
  font-size: 13px;
  line-height: 1.8;
  margin: 0;
}
.backup-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.backup-list li {
  display: flex;
  align-items: center;
  gap: 16px;
  justify-content: space-between;
  padding: 16px 0;
  border-top: 1px solid #eef1f6;
}
.backup-info {
  min-width: 0;
}
.backup-info strong {
  font-size: 14px;
}
.backup-info code,
.backup-restore-scope code {
  display: block;
  overflow-wrap: anywhere;
  color: #8b98ad;
  font-size: 11px;
  margin: 4px 0;
}
.backup-list li > .ant-btn {
  flex-shrink: 0;
}
.backup-footnote {
  margin-top: 12px;
  font-size: 12px;
}
.backup-restore-scope {
  font-size: 13px;
  line-height: 1.8;
  margin: 16px 0;
}
.backup-restore-scope p {
  margin: 10px 0;
}
.backup-confirm-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.backup-empty {
  padding: 20px 0;
  color: #8b98ad;
  font-size: 13px;
}
@media (max-width: 767px) {
  .backup-list li {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }
  .backup-settings-card :deep(.ant-card-body) {
    padding: 18px;
  }
}
</style>
