<script setup lang="ts">
import { Card } from 'ant-design-vue';
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <Card size="small" :bordered="false" class="collection-card">
    <div class="collection-card-heading">
      <div class="collection-card-identity">
        <span class="collection-card-icon"><slot name="icon" /></span>
        <div class="collection-card-titles">
          <h3 :title="title">{{ title }}</h3>
          <div v-if="subtitle" class="collection-card-subtitle" :title="subtitle">
            {{ subtitle }}
          </div>
        </div>
      </div>
      <div v-if="$slots.status" class="collection-card-status"><slot name="status" /></div>
    </div>
    <div class="collection-card-content"><slot /></div>
    <div v-if="$slots.meta" class="collection-card-meta"><slot name="meta" /></div>
    <div class="collection-card-footer"><slot name="actions" /></div>
  </Card>
</template>
