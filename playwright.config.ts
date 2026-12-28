import { defineConfig } from '@playwright/test';

// Las pruebas comprueban los textos en español, sin depender del idioma de Windows.
process.env.ARCONTE_LANGUAGE ??= 'es';

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  reporter: 'list',
});
