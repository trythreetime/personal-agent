<script setup lang="ts">
import { ref } from 'vue';
import {
  Alert,
  Button,
  Checkbox,
  Form,
  FormItem,
  Input,
  InputPassword,
  Modal,
  RadioButton,
  RadioGroup,
  Select,
  Space,
  Switch,
} from 'ant-design-vue';
import {
  modelProviderWriteSchema,
  type ModelProviderDetailDto,
  type ModelProviderInput,
} from '@digital-worker/contracts';
import { api, describeError } from '../../lib/api';
const props = defineProps<{ value?: ModelProviderDetailDto; revision: number }>();
const emit = defineEmits<{ close: []; saved: [value: ModelProviderDetailDto] }>();
const form = ref<ModelProviderInput>(
  props.value
    ? {
        id: props.value.id,
        name: props.value.name,
        provider: props.value.provider,
        protocol: props.value.protocol,
        baseURL: props.value.baseURL,
        enabled: props.value.enabled,
        credentialMode: props.value.credentialMode,
        envKeyRef: props.value.envKeyRef,
      }
    : {
        id: 'provider-' + crypto.randomUUID().slice(0, 8),
        name: '',
        provider: 'openai-compatible',
        protocol: 'chat_completions',
        baseURL: '',
        enabled: true,
        credentialMode: 'managed',
      },
);
const saving = ref(false),
  error = ref('');
function changeMode() {
  form.value.apiKey = undefined;
  form.value.clearApiKey = undefined;
  form.value.envKeyRef =
    form.value.credentialMode === 'environment' ? 'env:MODEL_API_KEY' : undefined;
}
async function save() {
  const input = modelProviderWriteSchema.safeParse({
    ...form.value,
    apiKey: form.value.apiKey?.trim() || undefined,
    expectedRevision: props.value?.revision ?? props.revision,
  });
  if (!input.success) {
    error.value = '请填写提供商名称、有效的 HTTP(S) 接口地址与凭证方式。';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const value = await api<ModelProviderDetailDto>(
      '/model-providers' + (props.value ? '/' + encodeURIComponent(props.value.id) : ''),
      {
        method: props.value ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input.data),
      },
    );
    form.value.apiKey = undefined;
    emit('saved', value);
  } catch (e) {
    error.value = describeError(e);
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <Modal
    :open="true"
    :title="value ? '编辑提供商' : '新增提供商'"
    :footer="null"
    :width="560"
    wrap-class-name="provider-editor"
    :mask-closable="!saving"
    :closable="!saving"
    :keyboard="!saving"
    @cancel="emit('close')"
  >
    <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
    <Form layout="vertical" :model="form" :disabled="saving" @finish="save">
      <FormItem label="提供商名称" required
        ><Input
          v-model:value="form.name"
          aria-label="提供商名称"
          placeholder="例如：DeepSeek、OpenAI 工作账号"
      /></FormItem>
      <div class="provider-fields">
        <FormItem label="接口类型" html-for="provider-interface"
          ><Select
            v-model:value="form.provider"
            id="provider-interface"
            :options="[
              { value: 'openai-compatible', label: 'OpenAI 兼容接口' },
              { value: 'openai', label: 'OpenAI' },
            ]"
        /></FormItem>
        <FormItem label="默认协议" html-for="provider-protocol"
          ><Select
            v-model:value="form.protocol"
            id="provider-protocol"
            :options="[
              { value: 'chat_completions', label: 'Chat Completions' },
              { value: 'responses', label: 'Responses' },
            ]"
        /></FormItem>
      </div>
      <FormItem label="接口地址" required
        ><Input
          v-model:value="form.baseURL"
          aria-label="提供商接口地址"
          placeholder="https://api.example.com/v1"
      /></FormItem>
      <FormItem label="凭证方式"
        ><RadioGroup v-model:value="form.credentialMode" @change="changeMode"
          ><RadioButton value="managed">平台保存</RadioButton
          ><RadioButton value="environment">环境变量</RadioButton></RadioGroup
        ></FormItem
      >
      <template v-if="form.credentialMode === 'managed'">
        <FormItem label="API Key"
          ><InputPassword
            v-model:value="form.apiKey"
            aria-label="提供商 API Key"
            autocomplete="new-password"
            :placeholder="value?.hasManagedKey ? '已保存，留空保留原凭证' : '填写 API Key'"
        /></FormItem>
        <Checkbox v-if="value?.hasManagedKey" v-model:checked="form.clearApiKey"
          >清除当前提供商凭证</Checkbox
        >
      </template>
      <FormItem v-else label="服务端环境变量引用" required
        ><Input
          v-model:value="form.envKeyRef"
          aria-label="提供商环境变量引用"
          placeholder="env:DEEPSEEK_API_KEY"
      /></FormItem>
      <p class="provider-note">此连接下的模型共享接口和凭证，已保存密钥不会回显。</p>
      <FormItem label="启用提供商"
        ><Switch v-model:checked="form.enabled" aria-label="启用提供商"
      /></FormItem>
      <Space
        ><Button type="primary" html-type="submit" :loading="saving">保存提供商</Button
        ><Button aria-label="取消" :disabled="saving" @click="emit('close')">取消</Button></Space
      >
    </Form>
  </Modal>
</template>
<style scoped>
.provider-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.provider-note {
  color: #8b98ad;
  font-size: 12px;
  line-height: 1.8;
  margin: 8px 0 16px;
}
@media (max-width: 600px) {
  .provider-fields {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
