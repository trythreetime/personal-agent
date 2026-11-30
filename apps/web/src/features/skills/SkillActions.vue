<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { EditOutlined } from '@ant-design/icons-vue';
defineProps<{ name: string; card?: boolean }>();
defineEmits<{ inspect: []; edit: [] }>();
</script>
<template>
  <div v-if="card" class="collection-card-actions">
    <Button
      type="link"
      size="small"
      class="collection-card-primary"
      :aria-label="'查看技能 ' + name"
      @click="$emit('inspect')"
      >查看技能</Button
    >
    <Button
      type="text"
      size="small"
      :aria-label="'编辑技能 ' + name"
      title="编辑"
      @click="$emit('edit')"
      ><template #icon><EditOutlined aria-hidden="true" /></template
    ></Button>
  </div>
  <Space v-else :size="0">
    <Button type="link" size="small" :aria-label="'查看技能 ' + name" @click="$emit('inspect')"
      >详情</Button
    >
    <Button type="link" size="small" :aria-label="'编辑技能 ' + name" @click="$emit('edit')"
      >编辑</Button
    >
  </Space>
</template>
