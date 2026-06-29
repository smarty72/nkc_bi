import { createApp } from 'vue';
import BiPocPage from './pages/BiPocPage.vue';
import './style.css';

const root = document.getElementById('app');

try {
  if (!root) throw new Error('App-root #app niet gevonden.');
  createApp(BiPocPage).mount(root);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  document.body.innerHTML = `
    <main style="font-family: system-ui, sans-serif; padding: 32px; color: #00302e; background: #f2f7ed; min-height: 100vh;">
      <section style="max-width: 760px; background: #fdfffa; border: 1px solid rgba(0,48,46,.14); border-radius: 24px; padding: 24px;">
        <h1 style="margin: 0 0 12px; font-size: 30px;">NKC BI Tool kon niet laden</h1>
        <p style="margin: 0; line-height: 1.5;">${message}</p>
      </section>
    </main>
  `;
  throw err;
}
