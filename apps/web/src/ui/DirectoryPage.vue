<script setup lang="ts">
import { Alert, Button, Input, Space } from 'ant-design-vue';
import { ReloadOutlined } from '@ant-design/icons-vue';
import ViewModeSwitch from './ViewModeSwitch.vue';

defineProps<{
  eyebrow: string;
  title: string;
  description: string;
  sectionTitle: string;
  summary: string;
  searchLabel: string;
  searchPlaceholder: string;
  refreshLabel: string;
  preferenceKey: string;
  loading: boolean;
  error: string;
}>();
const search = defineModel<string>('search', { required: true });
const viewMode = defineModel<'cards' | 'table'>('viewMode', { required: true });
defineEmits<{ refresh: [] }>();
</script>

<template>
  <section class="page-heading compact-page-heading directory-page-heading">
    <div class="directory-page-intro">
      <div class="eyebrow">{{ eyebrow }}</div>
      <h1>{{ title }}</h1>
      <p>{{ description }}</p>
    </div>
    <slot name="actions" />
  </section>
  <Alert v-if="error" :message="error" type="error" show-icon class="page-alert" />
  <section class="collection-directory">
    <div class="collection-toolbar">
      <div class="collection-title">
        <h2>{{ sectionTitle }}</h2>
        <p>{{ summary }}</p>
      </div>
      <Space wrap class="collection-toolbar-actions">
        <Input
          v-model:value="search"
          :aria-label="searchLabel"
          :placeholder="searchPlaceholder"
          allow-clear
          class="collection-search"
        />
        <Button type="text" :aria-label="refreshLabel" :loading="loading" @click="$emit('refresh')"
          ><template #icon><ReloadOutlined aria-hidden="true" /></template
        ></Button>
        <ViewModeSwitch v-model="viewMode" :preference-key="preferenceKey" />
      </Space>
    </div>
    <slot />
  </section>
  <p class="collection-note"><slot name="note" /></p>
</template>
