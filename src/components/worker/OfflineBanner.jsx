import React from 'react';
import { WifiOff } from 'lucide-react';

// 電波が無いときに画面上部（ヘッダーの下）に出す帯。docs/roadmap.md P1-2 / F-3
// 入力は自動保存で端末に残り、送信が通信エラーになったときも下書きとして残る（offlineCache.js）
const OfflineBanner = () => (
    <div
        role="status"
        aria-live="polite"
        data-testid="offline-banner"
        className="bg-orange-500 text-white text-sm font-bold px-3 py-2 flex items-center justify-center gap-2 text-center"
    >
        <WifiOff size={16} aria-hidden="true" className="shrink-0" />
        <span>電波がありません。入力は端末に保存されます。電波が戻ってから「実績を送信」を押してください。</span>
    </div>
);

export default OfflineBanner;
