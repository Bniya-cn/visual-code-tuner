import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import HomeView from './views/HomeView.vue';
import PricingView from './views/PricingView.vue';
import './styles.css';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomeView },
    { path: '/pricing', component: PricingView }
  ]
});

createApp(App).use(router).mount('#app');

if (import.meta.env.DEV) void import('../../launch');
