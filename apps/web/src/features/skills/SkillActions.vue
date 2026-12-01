<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { EditOutlined, DeleteOutlined } from '@ant-design/icons-vue';
defineProps<{ name: string; card?: boolean; disabled?: boolean }>();
defineEmits<{ inspect: []; edit: []; remove: [] }>();
</script>
<template>
  <div v-if="card" class="collection-card-actions">
    <Button
      type="link"
      size="small"
      class="collection-card-primary"
      :aria-label="'查看技能 ' + name"
      :disabled="disabled"
      @click="$emit('inspect')"
      >查看技能</Button
    >
    <Space :size="2"
      ><Button
        type="text"
        size="small"
        :aria-label="'编辑技能 ' + name"
        :disabled="disabled"
        title="编辑"
        @click="$emit('edit')"
        ><template #icon><EditOutlined aria-hidden="true" /></template></Button
      ><Button
        type="text"
        danger
        size="small"
        :disabled="disabled"
        :aria-label="'删除技能 ' + name"
        title="删除"
        @click="$emit('remove')"
        ><template #icon><DeleteOutlined aria-hidden="true" /></template></Button
    ></Space>
  </div>
  <Space v-else :size="0">
    <Button
      type="link"
      size="small"
      :disabled="disabled"
      :aria-label="'查看技能 ' + name"
      @click="$emit('inspect')"
      >详情</Button
    >
    <Button
      type="link"
      size="small"
      :disabled="disabled"
      :aria-label="'编辑技能 ' + name"
      @click="$emit('edit')"
      >编辑</Button
    >
    <Button
      type="link"
      danger
      size="small"
      :disabled="disabled"
      :aria-label="'删除技能 ' + name"
      @click="$emit('remove')"
      >删除</Button
    >
  </Space>
</template>
