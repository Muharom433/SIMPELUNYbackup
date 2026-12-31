import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const supabaseTarget = env.VITE_SUPABASE_URL || 'https://nfoarhurrdelgkrxnwnn.supabase.co';

  return {
    plugins: [react()],
    server: {
      host: true,
      allowedHosts: true,
      proxy: {
        '/rest': {
          target: supabaseTarget,
          changeOrigin: true,
          secure: false,
        },
        '/auth': {
          target: supabaseTarget,
          changeOrigin: true,
          secure: false,
        },
        '/storage': {
          target: supabaseTarget,
          changeOrigin: true,
          secure: false,
        },
        '/realtime': {
          target: supabaseTarget,
          changeOrigin: true,
          secure: false,
          ws: true,
        },
        '/.netlify/functions/wa-proxy': {
          target: 'https://simpel-kuliah.netlify.app',
          changeOrigin: true,
          secure: false,
        },
        '/api/wa-proxy': {
          target: env.WA_API_URL || 'https://wa-api.vokasiuny.my.id',
          changeOrigin: true,
          secure: false,
          rewrite: (path) => {
            const url = new URL(path, 'http://localhost');
            return url.searchParams.get('path') || '/health';
          },
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq) => {
              if (env.WA_API_KEY) {
                proxyReq.setHeader('X-Api-Key', env.WA_API_KEY);
              }
            });
          },
        },
      },
    },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  esbuild: {
    drop: mode === 'production' ? ['console', 'debugger'] : [],
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor': ['react', 'react-dom', 'react-router-dom'],
          'supabase': ['@supabase/supabase-js'],
          'ui-vendors': ['react-select', 'react-datepicker', 'lucide-react'],
          'charts': ['recharts'],
          'forms': ['react-hook-form', 'zod'],
          'utils': ['date-fns', 'date-fns-tz', 'papaparse'],
        },
      },
    },
    chunkSizeWarningLimit: 1000,
    minify: 'esbuild',
  },
  };
});
