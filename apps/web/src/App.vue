<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import {
  ConfigProvider,
  Layout,
  LayoutSider,
  LayoutHeader,
  LayoutContent,
  Menu,
  MenuItem,
  Avatar,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  Tag,
} from 'ant-design-vue';
import {
  TeamOutlined,
  HistoryOutlined,
  ApiOutlined,
  BookOutlined,
  SettingOutlined,
  CloudServerOutlined,
  SafetyOutlined,
} from '@ant-design/icons-vue';
import { api } from './lib/api';
import { uiLocale, uiTheme } from './ui/theme';

const route = useRoute();
const mode = ref('');
const online = ref(false);
const collapsed = ref(false);
const currentSection = computed(() =>
  route.path === '/history'
    ? 'history'
    : route.path === '/mcp'
      ? 'mcp'
      : route.path === '/skills'
        ? 'skills'
        : route.path === '/models'
          ? 'models'
          : route.path === '/permissions'
            ? 'permissions'
            : route.path === '/settings'
              ? 'settings'
              : 'workers',
);
const selectedKeys = computed(() => [currentSection.value]);
const sectionTitle = computed(
  () =>
    ({
      workers: '数字人',
      history: '执行记录',
      mcp: 'MCP 管理',
      skills: 'Skill 管理',
      settings: '系统设置',
      models: '模型管理',
      permissions: '权限策略',
    })[currentSection.value],
);
onMounted(async () => {
  try {
    const health = await api<{ mode: string }>('/health');
    mode.value = health.mode;
    online.value = true;
  } catch {
    online.value = false;
  }
});
</script>
<template>
  <ConfigProvider :locale="uiLocale" :theme="uiTheme">
    <Layout class="app-shell">
      <LayoutSider
        v-model:collapsed="collapsed"
        :width="200"
        :collapsed-width="76"
        breakpoint="lg"
        :trigger="null"
        class="sidebar"
      >
        <RouterLink to="/" class="brand"
          ><Avatar :size="38" shape="square" class="brand-mark">W</Avatar
          ><span v-if="!collapsed">数字人<small>WORKSPACE</small></span></RouterLink
        >
        <div class="nav-label">{{ collapsed ? '空间' : '工作空间' }}</div>
        <nav aria-label="主导航">
          <Menu theme="dark" mode="inline" :selected-keys="selectedKeys">
            <MenuItem key="workers"
              ><template #icon><TeamOutlined aria-hidden="true" /></template
              ><RouterLink to="/">数字人</RouterLink></MenuItem
            >
            <MenuItem key="history"
              ><template #icon><HistoryOutlined aria-hidden="true" /></template
              ><RouterLink to="/history">执行记录</RouterLink></MenuItem
            >
            <MenuItem key="mcp"
              ><template #icon><ApiOutlined aria-hidden="true" /></template
              ><RouterLink to="/mcp">MCP 管理</RouterLink></MenuItem
            >
            <MenuItem key="skills"
              ><template #icon><BookOutlined aria-hidden="true" /></template
              ><RouterLink to="/skills">Skill 管理</RouterLink></MenuItem
            >
            <MenuItem key="models"
              ><template #icon><CloudServerOutlined aria-hidden="true" /></template
              ><RouterLink to="/models">模型管理</RouterLink></MenuItem
            >
            <MenuItem key="settings"
              ><template #icon><SettingOutlined aria-hidden="true" /></template
              ><RouterLink to="/settings">系统设置</RouterLink></MenuItem
            >
            <MenuItem key="permissions"
              ><template #icon><SafetyOutlined aria-hidden="true" /></template
              ><RouterLink to="/permissions">权限策略</RouterLink></MenuItem
            >
          </Menu>
        </nav>
        <div v-if="!collapsed" class="sidebar-bottom">
          <div class="local-card">
            <Badge :status="online ? 'success' : 'warning'" />
            <div>
              {{ online ? '本地服务已连接' : '服务未连接'
              }}<small>{{ mode === 'demo' ? '演示环境 · 无模型调用' : '本地工作空间' }}</small>
            </div>
          </div>
          <div class="sidebar-version">DIGITAL WORKER <span>v0.1</span></div>
        </div>
      </LayoutSider>
      <Layout class="main-shell">
        <LayoutHeader class="topbar">
          <Breadcrumb
            ><BreadcrumbItem>工作空间</BreadcrumbItem
            ><BreadcrumbItem>{{ sectionTitle }}</BreadcrumbItem></Breadcrumb
          >
          <nav class="mobile-navigation" aria-label="移动导航">
            <Menu mode="horizontal" :selected-keys="selectedKeys">
              <MenuItem key="workers"><RouterLink to="/">数字人</RouterLink></MenuItem>
              <MenuItem key="history"><RouterLink to="/history">执行记录</RouterLink></MenuItem>
              <MenuItem key="mcp"><RouterLink to="/mcp">MCP 管理</RouterLink></MenuItem>
              <MenuItem key="skills"><RouterLink to="/skills">Skill 管理</RouterLink></MenuItem>
              <MenuItem key="models"><RouterLink to="/models">模型</RouterLink></MenuItem>
              <MenuItem key="settings"><RouterLink to="/settings">设置</RouterLink></MenuItem>
              <MenuItem key="permissions"><RouterLink to="/permissions">权限</RouterLink></MenuItem>
            </Menu>
          </nav>
          <Tag class="local-badge">LOCAL</Tag>
        </LayoutHeader>
        <LayoutContent class="page-content"><RouterView /></LayoutContent>
      </Layout>
    </Layout>
  </ConfigProvider>
</template>
