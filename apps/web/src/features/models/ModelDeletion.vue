<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type {
  ModelDeletionPreview,
  ModelDeletionRequest,
  ModelProviderDetailDto,
  ModelProviderListDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';
import DeletionDialog from '../../ui/DeletionDialog.vue';

const props = defineProps<{ providerId: string; modelId?: string; name: string }>();
const emit = defineEmits<{
  close: [];
  modelRemoved: [value: ModelProviderDetailDto];
  providerRemoved: [value: ModelProviderListDto];
}>();
const path = computed(
  () =>
    '/model-providers/' +
    encodeURIComponent(props.providerId) +
    (props.modelId ? '/models/' + encodeURIComponent(props.modelId) : ''),
);
const preview = ref<ModelDeletionPreview>();
const busy = ref(true);
const error = ref('');
const blocked = computed(() => {
  if (!preview.value) return '';
  if (props.modelId && preview.value.workers.length) return '请先为以下数字人更换模型。';
  if (!props.modelId && preview.value.modelCount) return '请先取消接入该提供商下的全部模型。';
  return '';
});
async function load() {
  busy.value = true;
  error.value = '';
  try {
    preview.value = await api<ModelDeletionPreview>(path.value + '/deletion');
  } catch (e) {
    preview.value = undefined;
    error.value = describeError(e);
  } finally {
    busy.value = false;
  }
}
async function confirm() {
  if (!preview.value || busy.value || blocked.value || error.value) return;
  busy.value = true;
  const request: ModelDeletionRequest = {
    expectedRevision: preview.value.revision,
    expectedWorkerRevision: preview.value.workerRevision,
  };
  const init = {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  };
  try {
    if (props.modelId) emit('modelRemoved', await api<ModelProviderDetailDto>(path.value, init));
    else emit('providerRemoved', await api<ModelProviderListDto>(path.value, init));
  } catch (e) {
    error.value = describeError(e);
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>
<template>
  <DeletionDialog
    open
    :title="modelId ? '取消接入模型' : '删除提供商'"
    :name="preview?.name ?? name"
    :identifier="modelId ?? providerId"
    :loading="busy"
    :error="error || blocked"
    :confirm-label="modelId ? '确认取消接入' : '确认删除'"
    @confirm="confirm"
    @cancel="emit('close')"
    @refresh="load"
  >
    <template v-if="preview">
      <p>提供商当前接入 {{ preview.modelCount }} 个模型。</p>
      <p>
        保留 {{ preview.tasks }} 个历史和已提交任务及其会话、执行记录与附件。
        <template v-if="preview.pendingTasks">
          其中 {{ preview.pendingTasks }} 个活动或排队任务使用提交时的模型参数与凭证。
        </template>
      </p>
      <p v-if="preview.workers.length">
        关联数字人：
        {{
          preview.workers
            .map((worker) => worker.name + (worker.status === 'disabled' ? '（已停用）' : ''))
            .join('、')
        }}
      </p>
      <p v-if="modelId && !blocked">取消接入后，此模型将从目录与数字人选项移除。</p>
    </template>
  </DeletionDialog>
</template>
