<script setup lang="ts">
import { Alert, Button, Modal, Space } from 'ant-design-vue';
defineProps<{
  open: boolean;
  title: string;
  name: string;
  identifier: string;
  loading: boolean;
  error: string;
  confirmLabel?: string;
}>();
defineEmits<{ confirm: []; cancel: []; refresh: [] }>();
</script>
<template>
  <Modal
    :open="open"
    :title="title"
    :footer="null"
    width="min(520px, calc(100vw - 32px))"
    centered
    destroy-on-close
    :mask-closable="!loading"
    :keyboard="!loading"
    :closable="!loading"
    @cancel="$emit('cancel')"
  >
    <div class="deletion-target">
      <strong>{{ name }}</strong
      ><span>{{ identifier }}</span>
    </div>
    <div class="deletion-scope"><slot /></div>
    <Alert v-if="error" type="error" show-icon :message="error" class="page-alert" />
    <div class="deletion-actions">
      <Button type="text" :disabled="loading" @click="$emit('refresh')">刷新范围</Button
      ><Space
        ><Button aria-label="取消" :disabled="loading" @click="$emit('cancel')">取消</Button
        ><Button
          type="primary"
          danger
          :loading="loading"
          :disabled="loading || Boolean(error)"
          @click="$emit('confirm')"
          >{{ confirmLabel ?? '确认删除' }}</Button
        ></Space
      >
    </div>
  </Modal>
</template>
<style scoped>
.deletion-target {
  margin: 12px 0 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-wrap: anywhere;
}
.deletion-target span {
  color: #8b98ad;
  font-size: 12px;
}
.deletion-scope {
  font-size: 13px;
  line-height: 1.8;
  margin-bottom: 20px;
}
.deletion-scope :deep(p) {
  margin: 0 0 10px;
}
.deletion-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
