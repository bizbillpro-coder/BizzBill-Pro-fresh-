import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

/**
 * Tailwind CSS v4 emits OKLCH color tokens. Some older Android WebView/PDF
 * print engines cannot parse OKLCH and may drop affected declarations.
 * Convert emitted OKLCH values to equivalent sRGB at build time so the APK
 * and its print surfaces use broadly supported CSS colors.
 */
function oklchToRgbCss(match: string, lightnessRaw: string, chromaRaw: string, hueRaw: string, alphaRaw?: string): string {
  const lightness = Number(lightnessRaw.replace('%', '')) / (lightnessRaw.endsWith('%') ? 100 : 1);
  const chroma = Number(chromaRaw);
  const hue = (Number(hueRaw.replace(/deg$/i, '')) * Math.PI) / 180;
  if (![lightness, chroma, hue].every(Number.isFinite)) return match;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l1 = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m1 = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s1 = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = l1 ** 3;
  const m = m1 ** 3;
  const ss = s1 ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * ss,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * ss,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * ss,
  ];
  const channel = (value: number) => {
    const clamped = Math.max(0, Math.min(1, value));
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
  };
  const channels = linear.map(channel);
  if (alphaRaw) {
    const alpha = alphaRaw.endsWith('%') ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
    return `rgba(${channels.join(', ')}, ${Math.max(0, Math.min(1, alpha))})`;
  }
  return `rgb(${channels.join(', ')})`;
}

function legacyWebViewColorFallback(): Plugin {
  return {
    name: 'bizbill-oklch-to-srgb-fallback',
    apply: 'build' as const,
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'asset' || !output.fileName?.endsWith('.css') || output.source == null) continue;
        const css = typeof output.source === 'string' ? output.source : new TextDecoder().decode(output.source);
        output.source = css.replace(
          /oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:deg)?)\s*(?:\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)/gi,
          oklchToRgbCss,
        );
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      legacyWebViewColorFallback(),
      VitePWA({
        // Service workers can prevent Capacitor from injecting native plugin bridges.
        // Keep PWA support on the web, but disable it for Android APK builds.
        disable: process.env.CAPACITOR_BUILD === '1',
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: {
          id: '/',
          name: 'BizBill Pro — Enterprise POS & GST Billing',
          short_name: 'BizBill Pro',
          description: 'Offline-ready retail POS, GST billing, electronic weighing scale integration, inventory & business management.',
          theme_color: '#0F172A',
          background_color: '#0F172A',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 15,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
