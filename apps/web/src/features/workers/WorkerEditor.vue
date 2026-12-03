<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  Alert,
  Button,
  Drawer,
  Form,
  FormItem,
  Input,
  Select,
  Space,
  Spin,
  Switch,
  Textarea,
  type SelectProps,
} from 'ant-design-vue';
import {
  workerWriteSchema,
  policyTools,
  type WorkerWrite,
  type WorkerConfigDto,
  type WorkerOptionsDto,
  type WorkerListDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';

const props = defineProps<{ workerId?: string }>();
const emit = defineEmits<{ close: []; saved: [value: WorkerListDto] }>();
const loading = ref(true),
  saving = ref(false),
  error = ref('');
const options = ref<WorkerOptionsDto | null>(null);
const form = reactive<WorkerWrite>({
  id: '',
  name: '',
  role: '',
  description: '',
  instructions: '',
  modelId: '',
  permissionPolicyId: '',
  status: 'active',
  skillIds: [],
  mcpServerIds: [],
  expectedRevision: 0,
});
const selectedPolicy = computed(() =>
  options.value?.policies.find((item) => item.id === form.permissionPolicyId),
);
const grantedTools = computed(() =>
  policyTools.filter((tool) => selectedPolicy.value?.toolIds.includes(tool.id)),
);
const removedModel = computed(
  () =>
    form.modelId && options.value && !options.value.models.some((item) => item.id === form.modelId),
);
const modelOptions = computed(() => {
  type Choice = {
    value: string;
    label: string;
    title: string;
    model: string;
    alias: string;
    state: string;
    searchText: string;
  };
  const groups = new Map<string, { label: string; key: string; options: Choice[] }>();
  for (const model of options.value?.models ?? []) {
    const key = model.providerId ?? (model.mode === 'demo' ? 'local-demo' : 'other');
    const provider = model.providerName ?? (model.mode === 'demo' ? '本地演示' : '其他模型');
    const state =
      model.unavailableReason === 'provider_disabled'
        ? '提供商已停用'
        : model.unavailableReason === 'model_disabled'
          ? '模型已停用'
          : model.unavailableReason === 'credentials_missing'
            ? '未配置凭证'
            : '';
    const label = provider + ' / ' + model.model + (state ? ' · ' + state : '');
    if (!groups.has(key)) groups.set(key, { key, label: provider, options: [] });
    groups.get(key)!.options.push({
      value: model.id,
      label,
      title: label,
      model: model.model,
      alias:
        model.displayName !== model.model && model.displayName !== provider
          ? model.displayName
          : '',
      state,
      searchText: [provider, model.model, model.displayName].join(' '),
    });
  }
  return [...groups.values()];
});
const filterModelOption: Exclude<SelectProps['filterOption'], boolean | undefined> = (
  input,
  option,
) =>
  String(option?.searchText ?? '')
    .toLowerCase()
    .includes(input.toLowerCase());

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [choices, current] = await Promise.all([
      api<WorkerOptionsDto>('/worker-options'),
      props.workerId
        ? api<WorkerConfigDto>('/workers/' + encodeURIComponent(props.workerId) + '/config')
        : Promise.resolve(null),
    ]);
    if (current && choices.revision !== current.revision) throw new Error('revision');
    options.value = choices;
    if (current) {
      const { revision, ...config } = current;
      Object.assign(form, config, { expectedRevision: revision });
    } else {
      form.expectedRevision = choices.revision;
      form.modelId =
        (
          choices.models.find((item) => item.mode === 'demo' && item.ready) ??
          choices.models.find((item) => item.ready) ??
          choices.models.find((item) => item.enabled)
        )?.id ?? '';
      form.permissionPolicyId = choices.policies[0]?.id ?? '';
    }
  } catch (e) {
    options.value = null;
    error.value =
      e instanceof Error && e.message === 'revision'
        ? '配置刚刚发生变化，请重新加载。'
        : describeError(e);
  } finally {
    loading.value = false;
  }
}
async function save() {
  const parsed = workerWriteSchema.safeParse(form);
  if (!parsed.success) {
    error.value =
      '请完整填写基本信息、职责指令、模型与工具权限。ID 仅支持字母、数字、下划线和连字符。';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const result = await api<WorkerListDto>(
      '/workers' + (props.workerId ? '/' + encodeURIComponent(props.workerId) : ''),
      {
        method: props.workerId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      },
    );
    emit('saved', result);
  } catch (e) {
    error.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<template>
  <Drawer
    :open="true"
    :title="workerId ? '编辑数字人' : '新增数字人'"
    root-class-name="worker-editor"
    width="min(640px, 100vw)"
    :mask-closable="!saving"
    :closable="!saving"
    :keyboard="!saving"
    @close="emit('close')"
  >
    <Alert v-if="error" type="error" :message="error" show-icon class="page-alert" />
    <div v-if="loading" class="collection-empty"><Spin tip="正在加载配置…" /></div>
    <Button v-else-if="!options" @click="load">重新加载</Button>
    <Form v-else layout="vertical" :model="form" :disabled="saving" autocomplete="off">
      <div class="worker-editor-fields">
        <FormItem label="名称" html-for="worker-name" required
          ><Input
            id="worker-name"
            v-model:value="form.name"
            :maxlength="80"
            placeholder="例如：仓库分析师"
        /></FormItem>
        <FormItem label="岗位" html-for="worker-role" required
          ><Input
            id="worker-role"
            v-model:value="form.role"
            :maxlength="120"
            placeholder="例如：代码与项目分析"
        /></FormItem>
      </div>
      <FormItem
        label="数字人 ID"
        html-for="worker-id"
        required
        extra="创建后不可修改，用于关联会话与执行记录。"
        ><Input
          id="worker-id"
          v-model:value="form.id"
          :disabled="Boolean(workerId)"
          :maxlength="80"
          placeholder="例如：repository-analyst"
      /></FormItem>
      <FormItem label="用途说明" html-for="worker-description" required
        ><Textarea
          id="worker-description"
          v-model:value="form.description"
          :maxlength="1000"
          :auto-size="{ minRows: 2, maxRows: 4 }"
          placeholder="说明这位数字人能帮助完成什么工作"
      /></FormItem>
      <FormItem label="职责指令" html-for="worker-instructions" required
        ><Textarea
          id="worker-instructions"
          v-model:value="form.instructions"
          :maxlength="12000"
          :auto-size="{ minRows: 5, maxRows: 12 }"
          placeholder="定义工作目标、处理方式、回答要求与边界"
      /></FormItem>
      <FormItem label="模型" html-for="worker-model" required
        ><Select
          id="worker-model"
          v-model:value="form.modelId"
          show-search
          placeholder="搜索提供商或具体模型"
          popup-class-name="worker-model-dropdown"
          :dropdown-style="{ maxWidth: 'calc(100vw - 48px)', minWidth: 0 }"
          :filter-option="filterModelOption"
          :options="modelOptions"
        >
          <template #option="option">
            <span v-if="option.options">{{ option.label }}</span>
            <div v-else class="worker-model-choice">
              <span class="worker-model-id">{{ option.model }}</span>
              <span v-if="option.alias || option.state" class="worker-model-caption">{{
                [option.alias, option.state].filter(Boolean).join(' · ')
              }}</span>
            </div>
          </template>
        </Select>
        <Alert
          v-if="removedModel"
          type="warning"
          show-icon
          message="原模型已取消接入，请选择其他模型后保存。"
        />
        <p v-else class="worker-editor-hint">
          按提供商选择具体模型；停用或未配置凭证的模型无法执行新任务。
        </p>
      </FormItem>
      <FormItem label="工具权限" html-for="worker-policy" required
        ><Select
          id="worker-policy"
          v-model:value="form.permissionPolicyId"
          :options="options.policies.map((item) => ({ value: item.id, label: item.name }))"
        />
        <div v-if="selectedPolicy" class="worker-editor-hint" aria-label="策略权限说明">
          <div v-for="tool in grantedTools" :key="tool.id">{{ tool.description }}</div>
          <div v-if="!grantedTools.length">保存后该数字人没有内置读取工具。</div>
        </div>
      </FormItem>
      <FormItem label="技能" html-for="worker-skills"
        ><Select
          id="worker-skills"
          v-model:value="form.skillIds"
          mode="multiple"
          placeholder="选择工作方法"
          :options="options.skills.map((item) => ({ value: item.id, label: item.name }))"
      /></FormItem>
      <FormItem
        label="MCP 服务"
        html-for="worker-mcp"
        extra="绑定后可使用该服务在 MCP 管理中选定的工具。停用或异常的服务暂不提供工具。"
        ><Select
          id="worker-mcp"
          v-model:value="form.mcpServerIds"
          mode="multiple"
          placeholder="选择外部工具服务"
          :options="
            options.mcpServers.map((item) => ({
              value: item.id,
              label:
                item.name +
                ' · ' +
                item.toolNames.length +
                ' 个工具' +
                (item.state === 'disabled'
                  ? ' · 已停用'
                  : item.state === 'error'
                    ? ' · 连接异常'
                    : ''),
            }))
          "
      /></FormItem>
      <FormItem label="启用数字人" html-for="worker-enabled"
        ><Space
          ><Switch
            id="worker-enabled"
            aria-label="启用数字人"
            :checked="form.status === 'active'"
            @change="(checked) => (form.status = checked ? 'active' : 'disabled')"
          /><span class="worker-editor-hint">停用后仍可查看历史会话。</span></Space
        ></FormItem
      >
    </Form>
    <template #footer
      ><div class="worker-editor-footer">
        <span>保存后新任务使用新配置，已有任务保留原配置。</span
        ><Space
          ><Button :disabled="saving" @click="emit('close')">取消</Button
          ><Button type="primary" :loading="saving" :disabled="loading || !options" @click="save"
            >保存数字人</Button
          ></Space
        >
      </div></template
    >
  </Drawer>
</template>

<style scoped>
.worker-model-choice {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.6;
}
.worker-model-id {
  white-space: normal;
  overflow-wrap: anywhere;
}
.worker-model-caption {
  white-space: normal;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: #8b98ad;
}
</style>
