<script setup lang="ts">
import { Button, Popconfirm, Space } from 'ant-design-vue';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons-vue';
defineProps<{ name: string; disabled: boolean; card?: boolean }>();
defineEmits<{ edit: []; tools: []; remove: [] }>();
</script>
<template>
  <div v-if="card" class="collection-card-actions">
    <Button type="link" size="small" class="collection-card-primary" @click="$emit('tools')"
      >查看工具</Button
    >
    <Space :size="2">
      <Button
        type="text"
        size="small"
        :disabled="disabled"
        :aria-label="'编辑 ' + name"
        title="编辑"
        @click="$emit('edit')"
        ><template #icon><EditOutlined aria-hidden="true" /></template
      ></Button>
      <Popconfirm
        title="删除这个 MCP 服务？"
        description="将解除数字人绑定；已有任务保留原配置。"
        ok-text="删除"
        cancel-text="取消"
        @confirm="$emit('remove')"
      >
        <Button type="text" size="small" danger :disabled="disabled" aria-label="删除" title="删除"
          ><template #icon><DeleteOutlined aria-hidden="true" /></template
        ></Button>
      </Popconfirm>
    </Space>
  </div>
  <Space v-else :size="0">
    <Button
      type="link"
      size="small"
      :disabled="disabled"
      :aria-label="'编辑 ' + name"
      @click="$emit('edit')"
      >编辑</Button
    >
    <Button type="link" size="small" @click="$emit('tools')">工具</Button>
    <Popconfirm
      title="删除这个 MCP 服务？"
      description="将解除数字人绑定；已有任务保留原配置。"
      ok-text="删除"
      cancel-text="取消"
      @confirm="$emit('remove')"
    >
      <Button type="link" danger size="small" :disabled="disabled">删除</Button>
    </Popconfirm>
  </Space>
</template>
