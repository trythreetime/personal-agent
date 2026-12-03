<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Alert, Button, Card, FormItem, Input, Modal, Space, Spin } from 'ant-design-vue';
import { ReloadOutlined, WarningOutlined } from '@ant-design/icons-vue';
import type {
  FactoryResetMode,
  FactoryResetPreview,
  FactoryResetResult,
} from '@digital-worker/contracts';
import { api, describeError } from '../lib/api';
import BackupRecovery from '../features/settings/BackupRecovery.vue';

const preview = ref<FactoryResetPreview | null>(null);
const loading = ref(true),
  resetting = ref(false),
  open = ref(false);
const confirmation = ref(''),
  error = ref(''),
  modalError = ref('');
const result = ref<FactoryResetResult | null>(null);
const recovery = ref<InstanceType<typeof BackupRecovery>>();
const mode = ref<FactoryResetMode>('backup');
const direct = computed(() => mode.value === 'direct');
const canConfirm = computed(
  () => confirmation.value === '恢复出厂设置' && preview.value?.canReset && !loading.value,
);
async function load() {
  loading.value = true;
  error.value = '';
  try {
    preview.value = await api<FactoryResetPreview>('/system/reset-preview');
  } catch (e) {
    preview.value = null;
    error.value = describeError(e);
  } finally {
    loading.value = false;
  }
}
async function confirm(selectedMode: FactoryResetMode) {
  mode.value = selectedMode;
  await load();
  if (!preview.value?.canReset) return;
  confirmation.value = '';
  modalError.value = '';
  open.value = true;
}
async function reset() {
  if (!canConfirm.value || resetting.value || !preview.value) return;
  resetting.value = true;
  modalError.value = '';
  try {
    const { sessions, tasks, uploads } = preview.value.current;
    result.value = await api<FactoryResetResult>('/system/factory-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmation: confirmation.value,
        mode: mode.value,
        expectedRevisions: preview.value.revisions,
        expectedStatistics: { sessions, tasks, uploads },
      }),
    });
    for (const key of ['workers', 'mcp', 'skills']) {
      try {
        localStorage.removeItem('personal-agent:view-mode:' + key);
      } catch {}
    }
    open.value = false;
    confirmation.value = '';
    await load();
    await recovery.value?.refresh();
  } catch (e) {
    modalError.value = describeError(e);
    confirmation.value = '';
    await load();
  } finally {
    resetting.value = false;
  }
}
onMounted(load);
</script>

<template>
  <section class="page-heading compact-page-heading">
    <div>
      <div class="eyebrow">WORKSPACE SETTINGS</div>
      <h1>系统设置</h1>
      <p>管理当前本机工作空间。</p>
    </div>
  </section>
  <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
  <Alert
    v-if="result"
    type="success"
    show-icon
    class="page-alert"
    message="已恢复出厂设置"
    :description="
      result.mode === 'backup'
        ? '内置配置已恢复，会话、任务和上传数据已清空。恢复备份编号：' + result.backupId
        : '内置配置已恢复，会话、任务和上传数据已清空。本次未生成备份，已有备份仍保留。'
    "
  />
  <Card :bordered="false" class="reset-settings-card">
    <div class="reset-heading">
      <span class="reset-icon"><WarningOutlined aria-hidden="true" /></span>
      <div>
        <h2>恢复出厂设置</h2>
        <p>将当前工作空间恢复为内置预设，可选择备份后重置或直接重置。</p>
      </div>
    </div>
    <div class="reset-scope">
      <div>
        <h3>恢复内置配置</h3>
        <p>数字人、技能、MCP 服务及其绑定恢复为安装预设，移除自定义配置和网页保存的 MCP 凭证。</p>
      </div>
      <div>
        <h3>清除工作数据</h3>
        <p>清除所有会话、任务、回复、执行记录、上传文件及任务工作目录。</p>
      </div>
      <div>
        <h3>保留的内容</h3>
        <p>保留当前权限策略、模型配置及凭证、服务端环境配置、仓库预设和已有备份。</p>
      </div>
    </div>
    <div v-if="loading" class="reset-summary"><Spin size="small" /> 正在读取当前数据…</div>
    <div v-else-if="preview" class="reset-summary" aria-label="当前重置范围">
      当前：{{ preview.current.workers }} 位数字人 · {{ preview.current.skills }} 项技能 ·
      {{ preview.current.mcp }} 个 MCP · {{ preview.current.sessions }} 个会话 ·
      {{ preview.current.tasks }} 个任务 · {{ preview.current.uploads }} 个上传文件
    </div>
    <Alert
      v-if="preview && !preview.canReset"
      type="warning"
      show-icon
      :message="preview.unavailableReason ?? '暂时无法重置'"
      class="page-alert"
    />
    <div class="reset-actions">
      <Space wrap
        ><Button
          type="primary"
          :disabled="loading || resetting || !preview?.canReset"
          @click="confirm('backup')"
          >备份后重置</Button
        ><Button
          danger
          :disabled="loading || resetting || !preview?.canReset"
          @click="confirm('direct')"
          >直接重置（不备份）</Button
        ><Button
          type="text"
          :loading="loading"
          :disabled="resetting"
          aria-label="刷新重置范围"
          @click="load"
          ><template #icon><ReloadOutlined aria-hidden="true" /></template>刷新范围</Button
        ></Space
      ><RouterLink v-if="result" to="/">返回数字人</RouterLink>
    </div>
    <p class="reset-mode-hint">
      备份后重置会保存本次数据；直接重置不生成本次备份，清除的数据无法通过本次操作恢复。
    </p>
  </Card>
  <Modal
    :open="open"
    :title="direct ? '确认直接重置' : '确认备份后重置'"
    :footer="null"
    :mask-closable="!resetting"
    :keyboard="!resetting"
    :closable="!resetting"
    :width="'min(520px, calc(100vw - 32px))'"
    centered
    destroy-on-close
    @cancel="open = false"
  >
    <Alert
      :type="direct ? 'error' : 'warning'"
      show-icon
      :message="direct ? '不备份，清空当前工作空间' : '备份后，清空当前工作空间'"
      :description="
        direct
          ? '本次不会生成恢复备份，清除的数据无法通过本次操作恢复。已有备份保留。'
          : '系统会先生成恢复备份，备份失败不会重置；之后可在本页选择备份恢复。'
      "
    />
    <p v-if="preview" class="reset-confirm-scope">
      将清除 {{ preview.current.sessions }} 个会话、{{ preview.current.tasks }} 个任务、{{
        preview.current.uploads
      }}
      个上传文件及全部任务工作目录；恢复 {{ preview.defaults.workers }} 位内置数字人、{{
        preview.defaults.skills
      }}
      项技能和 {{ preview.defaults.mcp }} 个 MCP 服务。
    </p>
    <Alert v-if="modalError" :message="modalError" type="error" show-icon class="page-alert" />
    <FormItem label="输入“恢复出厂设置”以确认" html-for="reset-confirmation"
      ><Input
        id="reset-confirmation"
        v-model:value="confirmation"
        autocomplete="off"
        :disabled="resetting"
        placeholder="恢复出厂设置"
        @press-enter="reset"
    /></FormItem>
    <div class="reset-confirm-actions">
      <Button :disabled="resetting" @click="open = false">取消</Button
      ><Button type="primary" danger :loading="resetting" :disabled="!canConfirm" @click="reset">{{
        direct ? '不备份，直接重置' : '备份并恢复出厂设置'
      }}</Button>
    </div>
  </Modal>
  <BackupRecovery
    ref="recovery"
    @restored="
      result = null;
      load();
    "
  />
</template>

<style scoped>
.reset-settings-card {
  max-width: 960px;
  border-radius: 12px;
}
.reset-heading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.reset-heading h2 {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 600;
}
.reset-heading p,
.reset-scope p {
  color: #7c899d;
  font-size: 13px;
  line-height: 1.8;
  margin: 0;
}
.reset-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  border-radius: 10px;
  color: #cb5159;
  background: #fff1f1;
  font-size: 20px;
}
.reset-scope {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
  margin: 24px 0;
}
.reset-scope h3 {
  font-size: 13px;
  font-weight: 600;
  margin: 0 0 8px;
}
.reset-summary {
  color: #8b98ad;
  font-size: 12px;
  line-height: 1.8;
  margin-bottom: 20px;
}
.reset-mode-hint {
  color: #7c899d;
  font-size: 12px;
  line-height: 1.8;
  margin: 12px 0 0;
}
.reset-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.reset-confirm-scope {
  margin: 16px 0;
  font-size: 13px;
  line-height: 1.8;
}
.reset-confirm-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 767px) {
  .reset-scope {
    grid-template-columns: 1fr;
    gap: 16px;
    margin: 20px 0;
  }
  .reset-settings-card :deep(.ant-card-body) {
    padding: 18px;
  }
}
</style>
