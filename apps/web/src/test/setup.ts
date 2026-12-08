import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Every test starts with an empty page and an empty session.
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});
