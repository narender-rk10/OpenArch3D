import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const shim = (name: string) => fileURLToPath(new URL(`./src/next/${name}.tsx`, import.meta.url));

/**
 * Pascal downloads its Draco and Basis decoders from public CDNs.
 * Code from elsewhere has no place on a page with a signed-in session, so the copies that ship with
 * three.js are served from here instead.
 */
function ownDecoders(): Plugin {
  const OUTSIDE: [string, string][] = [
    ['https://cdn.jsdelivr.net/gh/pmndrs/drei-assets@master/basis/', '/editor/basis/'],
    ['https://www.gstatic.com/draco/versioned/decoders/1.5.5/', '/editor/draco/'],
  ];
  return {
    name: 'own-decoders',
    enforce: 'pre',
    transform(code) {
      if (!OUTSIDE.some(([from]) => code.includes(from))) return null;
      return { code: OUTSIDE.reduce((text, [from, to]) => text.split(from).join(to), code), map: null };
    },
    closeBundle() {
      const three = fileURLToPath(new URL('./node_modules/three/examples/jsm/libs/', import.meta.url));
      const out = fileURLToPath(new URL('./dist/', import.meta.url));
      cpSync(`${three}basis`, `${out}basis`, { recursive: true });
      cpSync(`${three}draco/gltf`, `${out}draco`, { recursive: true });
    },
  };
}

// Pascal's packages expect Next.js for two components only, so this page gives them small stand-ins.
export default defineConfig({
  base: '/editor/',
  plugins: [ownDecoders(), react(), tailwind()],
  resolve: {
    conditions: ['workspace-source'],
    alias: { 'next/image': shim('image'), 'next/link': shim('link') },
    dedupe: ['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/drei', 'zustand'],
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'process.env.NEXT_PUBLIC_ASSETS_CDN_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_APP_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_VERCEL_ENV': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_VERCEL_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(''),
  },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 8000 },
});
