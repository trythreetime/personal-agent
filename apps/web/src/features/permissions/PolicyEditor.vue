<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  DescriptionsItem,
  Form,
  FormItem,
  Input,
  Modal,
  Tag,
} from 'ant-design-vue';
import {
  permissionPolicyWriteSchema,
  policyTools,
  type ManagedPermissionPolicy,
  type PermissionPolicyDetailDto,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';

const props = defineProps<{
  mode: 'create' | 'view' | 'copy' | 'edit';
  revision: number;
  policy?: PermissionPolicyDetailDto;
}>();
const emit = defineEmits<{
  close: [];
  saved: [];
  configure: [mode: 'copy' | 'edit', id: string];
}>();
const title = { create: '新增策略', view: '策略详情', copy: '复制策略', edit: '编辑策略' };
const readonly = computed(() => props.mode === 'view');
const editing = props.mode === 'edit';
const copying = props.mode === 'copy';
const expectedRevision = props.policy?.revision ?? props.revision;
const sourceName = props.policy?.name ?? '';
const form = reactive({
  id: copying ? '' : (props.policy?.id ?? ''),
  name: copying ? sourceName.slice(0, 77) + ' 副本' : sourceName,
  allowedToolIds: [
    ...(props.policy?.allowedToolIds ?? []),
  ] as ManagedPermissionPolicy['allowedToolIds'],
});
const error = ref('');
const saving = ref(false);

function toggle(id: ManagedPermissionPolicy['allowedToolIds'][number], checked: boolean) {
  form.allowedToolIds = checked
    ? [...form.allowedToolIds, id]
    : form.allowedToolIds.filter((tool) => tool !== id);
}

async function save() {
  if (readonly.value || saving.value) return;
  const input = permissionPolicyWriteSchema.safeParse({
    ...form,
    readTaskFile: form.allowedToolIds.includes('read_file'),
    readSkillResources: form.allowedToolIds.includes('read_skill_resource'),
    expectedRevision,
  });
  if (!input.success) {
    error.value = '请填写策略名称及有效 ID。ID 仅支持字母、数字、下划线和连字符。';
    return;
  }
  error.value = '';
  saving.value = true;
  try {
    await api('/permission-policies' + (editing ? '/' + encodeURIComponent(form.id) : ''), {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input.data),
    });
    emit('saved');
  } catch (e) {
    error.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    open
    :title="title[mode]"
    centered
    width="min(540px, calc(100vw - 32px))"
    :mask-closable="!saving"
    :closable="!saving"
    :keyboard="!saving"
    @cancel="emit('close')"
  >
    <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
    <template v-if="readonly && policy">
      <Alert
        v-if="policy.builtIn"
        type="info"
        show-icon
        class="page-alert"
        message="这是内置策略。可复制后编辑自定义副本。"
      />
      <Descriptions size="small" :column="1">
        <DescriptionsItem label="策略名称">{{ policy.name }}</DescriptionsItem>
        <DescriptionsItem label="策略 ID">{{ policy.id }}</DescriptionsItem>
        <DescriptionsItem v-for="tool in policyTools" :key="tool.id" :label="tool.label">
          <Tag v-if="policy.allowedToolIds.includes(tool.id)" color="green">已授权</Tag>
          <Tag v-else>未授权</Tag>
        </DescriptionsItem>
        <DescriptionsItem label="关联数字人">
          {{ policy.workers.map((worker) => worker.name).join('、') || '未绑定' }}
        </DescriptionsItem>
      </Descriptions>
    </template>
    <Form
      v-else
      id="permission-policy-form"
      layout="vertical"
      :model="form"
      :disabled="saving"
      @finish="save"
    >
      <FormItem label="策略名称" html-for="policy-name" required>
        <Input id="policy-name" v-model:value="form.name" />
      </FormItem>
      <FormItem label="策略 ID" html-for="policy-id" required>
        <Input
          id="policy-id"
          v-model:value="form.id"
          :readonly="editing"
          placeholder="例如 document-readonly"
        />
      </FormItem>
      <fieldset class="policy-capabilities">
        <legend>内置工具</legend>
        <div v-for="tool in policyTools" :key="tool.id" class="policy-capability">
          <Checkbox
            :checked="form.allowedToolIds.includes(tool.id)"
            :disabled="saving"
            @change="toggle(tool.id, $event.target.checked)"
            >{{ tool.label }}</Checkbox
          >
          <p>{{ tool.description }}</p>
        </div>
      </fieldset>
      <p v-if="policy?.workers.length && !copying">
        关联数字人：{{ policy.workers.map((worker) => worker.name).join('、') }}
      </p>
      <p v-if="editing && policy?.workers.length" class="policy-hint">
        已绑定数字人保留已分配的工具；为其应用新增工具时，请重新保存该数字人的配置。
      </p>
    </Form>
    <template #footer>
      <Button
        v-if="readonly && policy"
        type="primary"
        @click="emit('configure', policy.builtIn ? 'copy' : 'edit', policy.id)"
        >{{ policy.builtIn ? '复制后编辑' : '编辑策略' }}</Button
      >
      <template v-else>
        <Button :disabled="saving" aria-label="取消" @click="emit('close')">取消</Button>
        <Button type="primary" html-type="submit" form="permission-policy-form" :loading="saving"
          >保存策略</Button
        >
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.policy-capabilities {
  border: 0;
  padding: 0;
  margin: 0 0 16px;
  min-width: 0;
}
.policy-capabilities legend {
  margin-bottom: 8px;
  font-size: 14px;
}
.policy-capability p {
  margin: 4px 0 10px 24px;
}
.policy-capability p,
.policy-hint {
  color: #65758d;
  font-size: 13px;
}
</style>
