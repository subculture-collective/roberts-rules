/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';


export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The packaged app allows fonts from its own origin only, so no font may become a data: URL.
  build: { assetsInlineLimit: (file) => file.endsWith('.woff2') ? false : undefined },
  // colors.test.ts reads the stylesheet; Vitest blanks CSS unless told otherwise.
  test: { css: { include: /src\/styles\.css/ } },
  server: {
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8080',
        ws: true,
      },
    },
  },
});
