import React, { useState, useEffect, Suspense } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider } from './hooks/useAuth';
import { ToastProvider } from './components/Toast';
import { ConfirmProvider } from './components/ConfirmProvider';
import { UnsavedGuardProvider } from './hooks/useUnsavedGuard';
import { lazyWithReload } from './utils/chunkLoad';

// 4つの画面は別々のチャンクにし、開いた画面の分だけを読み込む（docs/roadmap.md P1-1）
const AdminApp = lazyWithReload(() => import('./AdminApp'));
const WorkerApp = lazyWithReload(() => import('./WorkerApp'));
const ScheduleViewApp = lazyWithReload(() => import('./ScheduleViewApp'));
const InventoryApp = lazyWithReload(() => import('./InventoryApp'));

const AppLoading = () => (
    <div className="min-h-screen flex items-center justify-center text-slate-500 text-sm" role="status" aria-live="polite">
        読み込み中…
    </div>
);

// 通知（Toast）の位置は画面ごとに決める。作業員画面は親指で隠れない上部に出す（P1-3）
const Shell = ({ toastPosition = 'bottom-right', children }) => (
    <ToastProvider position={toastPosition}>
        <ConfirmProvider>
            <UnsavedGuardProvider>
                <ErrorBoundary>
                    <AuthProvider>
                        <Suspense fallback={<AppLoading />}>{children}</Suspense>
                    </AuthProvider>
                </ErrorBoundary>
            </UnsavedGuardProvider>
        </ConfirmProvider>
    </ToastProvider>
);

const App = () => {
    const [mode, setMode] = useState(null);

    useEffect(() => {
        const queryParams = new URLSearchParams(window.location.search);
        const queryMode = queryParams.get('mode');
        // worker.html / inventory.html / schedule.html から開いた場合はホーム画面アイコン用に専用モード固定
        // （PWAとしてインストールした際に正しいアイコン・マニフェストのエントリから起動するため）
        const path = window.location.pathname;

        if (queryMode === 'worker' || path.endsWith('/worker.html')) {
            setMode('worker');
        } else if (queryMode === 'schedule' || path.endsWith('/schedule.html')) {
            // 旧形式の共有URL（/?mode=schedule&key=…）は専用エントリへ移す。
            // index.html のままだとホーム画面追加時に管理者用マニフェスト（start_url: /）が使われてしまう
            if (!path.endsWith('/schedule.html')) {
                queryParams.delete('mode');
                const qs = queryParams.toString();
                window.location.replace(`/schedule.html${qs ? `?${qs}` : ''}`);
                return;
            }
            setMode('schedule');
        } else if (queryMode === 'inventory' || path.endsWith('/inventory.html')) {
            setMode('inventory');
        } else {
            setMode('admin');
        }
    }, []);

    if (mode === null) {
        return null; // 判定中のチラつき防止
    }

    if (mode === 'worker') {
        return <Shell toastPosition="top"><WorkerApp /></Shell>;
    }

    if (mode === 'schedule') {
        return <Shell><ScheduleViewApp /></Shell>;
    }

    if (mode === 'inventory') {
        return <Shell toastPosition="top"><InventoryApp /></Shell>;
    }

    return <Shell><AdminApp /></Shell>;
};

export default App;

