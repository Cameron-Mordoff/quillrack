import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

mount(App, { target });

// Removed from normal builds, because the mode is a constant there.
if (import.meta.env.MODE === 'harness') {
  requestAnimationFrame(() =>
    setTimeout(() => {
      const ready = Date.now();
      void import('./lib/harness').then(({ runHarness }) => runHarness(ready));
    }),
  );
}
