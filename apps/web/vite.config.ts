import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The repository keeps one .env at its root; only VITE_* variables reach the browser.
  envDir: '../..',
  server: { port: 5173, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
    // e2e/ holds the Playwright browser tests (`npm run e2e`), not Vitest tests.
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
});
