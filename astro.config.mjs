// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  site: 'https://awonak.github.io',
  base: '/alchemist-guild',
  output: 'static',
  vite: {
    plugins: [tailwindcss()],
  },
});