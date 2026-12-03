<script setup lang="ts">
import { Button, Space } from 'ant-design-vue';
import { CopyOutlined, DeleteOutlined, EyeOutlined } from '@ant-design/icons-vue';
import type { PermissionPolicyDto } from '@digital-worker/contracts';

defineProps<{ policy: PermissionPolicyDto; card?: boolean }>();
defineEmits<{ view: []; copy: []; edit: []; remove: [] }>();
</script>

<template>
  <div v-if="card" class="collection-card-actions">
    <Button
      v-if="policy.builtIn"
      type="link"
      size="small"
      class="collection-card-primary"
      :aria-label="'复制后编辑 ' + policy.name"
      @click="$emit('copy')"
      >复制后编辑</Button
    >
    <Button
      v-else
      type="link"
      size="small"
      class="collection-card-primary"
      :aria-label="'编辑策略 ' + policy.name"
      @click="$emit('edit')"
      >编辑策略</Button
    >
    <Space :size="2">
      <Button
        type="text"
        size="small"
        :aria-label="'查看策略 ' + policy.name"
        title="查看"
        @click="$emit('view')"
        ><template #icon><EyeOutlined aria-hidden="true" /></template
      ></Button>
      <Button
        v-if="!policy.builtIn"
        type="text"
        size="small"
        :aria-label="'复制策略 ' + policy.name"
        title="复制"
        @click="$emit('copy')"
        ><template #icon><CopyOutlined aria-hidden="true" /></template
      ></Button>
      <Button
        v-if="!policy.builtIn"
        type="text"
        size="small"
        danger
        :aria-label="'删除策略 ' + policy.name"
        title="删除"
        @click="$emit('remove')"
        ><template #icon><DeleteOutlined aria-hidden="true" /></template
      ></Button>
    </Space>
  </div>
  <Space v-else :size="0">
    <Button type="link" size="small" :aria-label="'查看策略 ' + policy.name" @click="$emit('view')"
      >详情</Button
    >
    <Button
      v-if="policy.builtIn"
      type="link"
      size="small"
      :aria-label="'复制后编辑 ' + policy.name"
      @click="$emit('copy')"
      >复制后编辑</Button
    >
    <Button
      v-else
      type="link"
      size="small"
      :aria-label="'复制策略 ' + policy.name"
      @click="$emit('copy')"
      >复制</Button
    >
    <Button
      v-if="!policy.builtIn"
      type="link"
      size="small"
      :aria-label="'编辑策略 ' + policy.name"
      @click="$emit('edit')"
      >编辑</Button
    >
    <Button
      v-if="!policy.builtIn"
      type="link"
      size="small"
      danger
      :aria-label="'删除策略 ' + policy.name"
      @click="$emit('remove')"
      >删除</Button
    >
  </Space>
</template>
