<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons-vue';

defineProps<{ name: string; card?: boolean }>();
defineEmits<{ models: []; edit: []; remove: [] }>();
</script>
<template>
  <div v-if="card" class="collection-card-actions">
    <Button
      type="link"
      size="small"
      class="collection-card-primary"
      :aria-label="'管理模型 ' + name"
      @click="$emit('models')"
      >管理模型</Button
    >
    <Space :size="2">
      <Button
        type="text"
        size="small"
        :aria-label="'编辑提供商 ' + name"
        title="编辑连接"
        @click="$emit('edit')"
        ><template #icon><EditOutlined aria-hidden="true" /></template
      ></Button>
      <Button
        type="text"
        size="small"
        danger
        :aria-label="'删除提供商 ' + name"
        title="删除"
        @click="$emit('remove')"
        ><template #icon><DeleteOutlined aria-hidden="true" /></template
      ></Button>
    </Space>
  </div>
  <Space v-else :size="0">
    <Button type="link" size="small" :aria-label="'管理模型 ' + name" @click="$emit('models')"
      >管理模型</Button
    >
    <Button type="link" size="small" :aria-label="'编辑提供商 ' + name" @click="$emit('edit')"
      >编辑连接</Button
    >
    <Button
      type="link"
      size="small"
      danger
      :aria-label="'删除提供商 ' + name"
      @click="$emit('remove')"
      >删除</Button
    >
  </Space>
</template>
