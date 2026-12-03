<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { ApiOutlined } from '@ant-design/icons-vue';
defineProps<{ name: string; enabled: boolean; card?: boolean; disabled?: boolean }>();
defineEmits<{ edit: []; probe: []; toggle: []; remove: [] }>();
</script>
<template>
  <div :class="card ? 'collection-card-actions' : ''">
    <Button
      type="link"
      size="small"
      :class="card ? 'collection-card-primary' : ''"
      :aria-label="'编辑模型 ' + name"
      :disabled="disabled"
      @click="$emit('edit')"
      >编辑配置</Button
    ><Space :size="4"
      ><Button
        type="text"
        size="small"
        :aria-label="'测试模型 ' + name"
        :disabled="disabled"
        @click="$emit('probe')"
        ><template #icon><ApiOutlined aria-hidden="true" /></template>测试</Button
      ><Button
        type="text"
        size="small"
        :aria-label="(enabled ? '停用模型 ' : '启用模型 ') + name"
        :disabled="disabled"
        @click="$emit('toggle')"
        >{{ enabled ? '停用' : '启用' }}</Button
      ><Button
        type="text"
        size="small"
        danger
        :aria-label="'取消接入模型 ' + name"
        :disabled="disabled"
        @click="$emit('remove')"
        >取消接入</Button
      ></Space
    >
  </div>
</template>
