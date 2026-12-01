<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons-vue';
defineProps<{ name: string; card?: boolean; disabled?: boolean }>();
defineEmits<{ open: []; edit: []; remove: [] }>();
</script>
<template>
  <div v-if="card" class="collection-card-actions">
    <Button
      type="link"
      size="small"
      class="collection-card-primary"
      :disabled="disabled"
      :aria-label="'打开' + name + '的会话'"
      @click="$emit('open')"
      >进入会话</Button
    >
    <Space :size="2"
      ><Button
        type="text"
        size="small"
        :disabled="disabled"
        :aria-label="'编辑数字人 ' + name"
        title="编辑"
        @click="$emit('edit')"
        ><template #icon><EditOutlined aria-hidden="true" /></template></Button
      ><Button
        type="text"
        danger
        size="small"
        :disabled="disabled"
        :aria-label="'删除数字人 ' + name"
        title="删除"
        @click="$emit('remove')"
        ><template #icon><DeleteOutlined aria-hidden="true" /></template></Button
    ></Space>
  </div>
  <Space v-else :size="0"
    ><Button
      type="link"
      size="small"
      :disabled="disabled"
      :aria-label="'打开' + name + '的会话'"
      @click="$emit('open')"
      >进入会话</Button
    ><Button
      type="link"
      size="small"
      :disabled="disabled"
      :aria-label="'编辑数字人 ' + name"
      @click="$emit('edit')"
      >编辑</Button
    ><Button
      type="link"
      danger
      size="small"
      :disabled="disabled"
      :aria-label="'删除数字人 ' + name"
      @click="$emit('remove')"
      >删除</Button
    ></Space
  >
</template>
