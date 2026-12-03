import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import 'ant-design-vue/dist/reset.css';
import './style.css';
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./pages/Workers.vue') },
    { path: '/tasks/:id', component: () => import('./pages/Workers.vue') },
    { path: '/mcp', component: () => import('./pages/Mcp.vue') },
    { path: '/skills', component: () => import('./pages/Skills.vue') },
    { path: '/history', component: () => import('./pages/History.vue') },
    { path: '/models', component: () => import('./pages/Models.vue') },
    { path: '/permissions', component: () => import('./pages/Permissions.vue') },
    { path: '/settings', component: () => import('./pages/Settings.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
createApp(App).use(router).mount('#app');
