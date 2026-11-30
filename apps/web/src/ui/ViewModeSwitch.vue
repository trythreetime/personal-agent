<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { RadioButton, RadioGroup } from 'ant-design-vue';
import { AppstoreOutlined, TableOutlined } from '@ant-design/icons-vue';

const props = defineProps<{ preferenceKey: string }>();
const mode = defineModel<'cards' | 'table'>({ default: 'cards' });
const storageKey = () => 'personal-agent:view-mode:' + props.preferenceKey;
onMounted(() => {
  try {
    const saved = localStorage.getItem(storageKey());
    if (saved === 'cards' || saved === 'table') mode.value = saved;
  } catch {
    /* The view remains usable when browser storage is unavailable. */
  }
});
watch(mode, (value) => {
  try {
    localStorage.setItem(storageKey(), value);
  } catch {
    /* Preference saving is optional. */
  }
});
</script>

<template>
  <RadioGroup
    v-model:value="mode"
    :name="'view-mode-' + preferenceKey"
    size="small"
    button-style="solid"
    aria-label="展示方式"
    class="view-mode-switch"
  >
    <RadioButton value="cards"><AppstoreOutlined aria-hidden="true" /> 卡片</RadioButton>
    <RadioButton value="table"><TableOutlined aria-hidden="true" /> 表格</RadioButton>
  </RadioGroup>
</template>

<style scoped>
.view-mode-switch {
  flex-shrink: 0;
  white-space: nowrap;
}
</style>
