import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { VitePWA } from 'vite-plugin-pwa'

// vite-plugin-pwaはgenerateSWモードで、ビルド成果物の書き込み後（closeBundle）に
// 全HTMLエントリの</head>直前へデフォルトmanifest（/manifest.webmanifest）への
// <link rel="manifest">を直接書き込むため、transformIndexHtmlフックでは間に合わない。
// worker.html / inventory.html / schedule.html が独自に持つ専用manifestタグと重複してしまうので、
// closeBundle完了後にdistファイルを直接後処理して重複分を除去する。
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const stripDuplicateManifestLink = (pageName) => ({
    name: `strip-duplicate-manifest-${pageName}`,
    apply: 'build',
    closeBundle: {
        sequential: true,
        order: 'post',
        handler() {
            const filePath = resolve(__dirname, 'dist', `${pageName}.html`)
            try {
                const html = readFileSync(filePath, 'utf-8')
                const stripped = html.replace('<link rel="manifest" href="/manifest.webmanifest">', '')
                if (stripped !== html) writeFileSync(filePath, stripped, 'utf-8')
            } catch {
                // dist未生成時（devサーバー等）は何もしない
            }
        },
    },
})

// vite preview でも本番（Vercel）と同じ配信ヘッダを付け、CSP の違反を手元で確かめられるようにする（docs/roadmap.md P1-10）。
// 本番で CSP を Report-Only に戻したときも、preview では違反に気づけるよう実際に効かせる
const previewHeaders = (() => {
    try {
        const vercel = JSON.parse(readFileSync(resolve(__dirname, 'vercel.json'), 'utf-8'))
        const all = vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? []
        return Object.fromEntries(all
            .filter((h) => h.key !== 'Strict-Transport-Security') // http://localhost では意味がない
            .map((h) => [h.key === 'Content-Security-Policy-Report-Only' ? 'Content-Security-Policy' : h.key, h.value]))
    } catch {
        return {}
    }
})()

// https://vitejs.dev/config/
export default defineConfig({
    // エラーの記録に付ける版（src/lib/errorLog.js）。Vercel のビルドではコミットの番号
    define: {
        'import.meta.env.VITE_APP_VERSION': JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7)),
    },
    preview: {
        headers: previewHeaders,
    },
    plugins: [
        react(),
        nodePolyfills({
            include: ['stream', 'util'], // xlsx-js-style needs stream and util
            globals: {
                Buffer: true,
            },
        }),
        VitePWA({
            registerType: 'autoUpdate',
            includeAssets: [
                'favicon.png', 'apple-touch-icon.png', 'fonts/*',
                'icons/worker/*.png', 'icons/inventory/*.png',
                'manifest-worker.webmanifest', 'manifest-inventory.webmanifest', 'manifest-schedule.webmanifest',
            ],
            // index.html（管理者トップ）用のデフォルトマニフェスト。
            // worker.html / inventory.html / schedule.html は各HTMLの<link rel="manifest">で専用マニフェストを参照し、
            // ホーム画面追加時に個別のアイコン・名前を持たせている。
            manifest: {
                name: 'CostNavi',
                short_name: 'CostNavi',
                description: 'CostNavi 建設業向け工事原価管理・作業日報アプリ',
                start_url: '/',
                scope: '/',
                display: 'standalone',
                background_color: '#ffffff',
                theme_color: '#2563eb',
                lang: 'ja',
                icons: [
                    {
                        src: 'pwa-192x192.png',
                        sizes: '192x192',
                        type: 'image/png',
                    },
                    {
                        src: 'pwa-512x512.png',
                        sizes: '512x512',
                        type: 'image/png',
                    },
                    {
                        src: 'pwa-512x512.png',
                        sizes: '512x512',
                        type: 'image/png',
                        purpose: 'maskable',
                    },
                ],
            },
            workbox: {
                globPatterns: ['**/*.{js,css,html,woff,woff2,png,svg,ico,webmanifest}'],
                maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
                // Supabase API呼び出しはService Workerでキャッシュせず、
                // アプリ側のofflineCache.jsによるlocalStorageフォールバックに任せる
                navigateFallbackDenylist: [/^\/api\//],
                // 共有URL（/schedule.html?key=...）はkeyが付くとプリキャッシュに一致せず
                // navigateFallbackのindex.html（デフォルトmanifest, start_url "/"）が返ってしまい、
                // ホーム画面追加時に管理者トップがインストールされる。keyを無視して schedule.html を返す。
                ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^key$/],
                runtimeCaching: [
                    {
                        urlPattern: ({ url }) => url.pathname.startsWith('/fonts/'),
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'fonts-cache',
                            expiration: {
                                maxEntries: 10,
                                maxAgeSeconds: 60 * 60 * 24 * 365,
                            },
                        },
                    },
                ],
            },
        }),
        stripDuplicateManifestLink('worker'),
        stripDuplicateManifestLink('inventory'),
        stripDuplicateManifestLink('schedule'),
    ],
    build: {
        // 天気アイコン（src/img/wether/*.png、約180枚）は glob の eager import で読み込むため、
        // 既定の 4KB 未満インライン化だと base64 で管理画面の JS に約700KB 混ざる。ファイルとして出す（docs/roadmap.md P1-1）
        assetsInlineLimit: (filePath) => (/[\\/]img[\\/]wether[\\/]/.test(filePath) ? false : undefined),
        rollupOptions: {
            input: {
                main: 'index.html',
                worker: 'worker.html',
                inventory: 'inventory.html',
                schedule: 'schedule.html',
            },
            output: {
                // 4画面が共通で使うライブラリは別チャンクにし、版を上げてもキャッシュが効くようにする（docs/roadmap.md P1-1）。
                // PDF（@react-pdf/renderer）・Excel（xlsx-js-style）・見積エディタは動的 import で自然に分かれるので、ここでは指定しない
                // （manualChunks に入れると共通の依存まで引き寄せ、最初の読み込みに混ざることがあるため）。
                manualChunks(id) {
                    if (!id.includes('node_modules')) return undefined;
                    if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
                    if (/[\\/]node_modules[\\/]@supabase[\\/]/.test(id)) return 'vendor-supabase';
                    if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) return 'vendor-icons';
                    return undefined;
                },
            },
        },
    },
})
