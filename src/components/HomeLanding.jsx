import React, { useState, useEffect } from 'react';
import { HardHat, Calendar, Clipboard, FileText, Users, Building2, Database, Package, Settings, LogOut, Award, ChevronRight } from 'lucide-react';
import { useCompanyInfo } from '../hooks/useSystemSettings';
import WeatherPanel from './WeatherPanel';
import logoUrl from '../img/kimura-logo.svg';

// トップページのタイル定義。href のないタイルの key は AdminApp の activeTab と対応する。
// href を持つタイルは AdminApp のタブではなく別アプリなので、そのURLへ同じタブで遷移する
// （新しいタブにするとPWA起動時に別ウィンドウへ飛び、戻れなくなるため）。
const TILES = [
    { key: 'dashboard', label: '現場管理', Icon: HardHat },
    { key: 'assignment', label: '配置表', Icon: Calendar },
    { key: 'estimate', label: '見積', Icon: Clipboard },
    { key: 'daily_report', label: '日報管理', Icon: FileText },
    { key: 'workers', label: '従業員管理', Icon: Users },
    { key: 'subcontractors', label: '協力業者', Icon: Building2 },
    { key: 'paint_db', label: 'データベース', Icon: Database },
    { key: 'inventory', label: '在庫管理', Icon: Package, href: '/inventory.html' },
    { key: 'settings', label: '設定', Icon: Settings, muted: true },
];

const ICON_TONE = {
    default: 'bg-emerald-100 text-emerald-700 group-hover:bg-emerald-200',
    muted: 'bg-slate-100 text-slate-600 group-hover:bg-slate-200',
};

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

const formatNow = (d) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}（${WEEKDAYS[d.getDay()]}）${p(d.getHours())}：${p(d.getMinutes())}`;
};

/**
 * @param {object} props
 * @param {(key: string, options?: { subTab?: string }) => void} props.onNavigate - タブへ移る。subTab は設定タブの中のタブ
 * @param {{ expired:number, soon:number, total:number }} [props.certAlert] - 期限切れ・期限が近い資格の件数（utils/certificationExpiry）
 * @param {number} [props.certAlertDays] - 「期限が近い」の日数（表示用）
 */
const HomeLanding = ({ onNavigate, staffName, onSignOut, systemName = 'CostNavi', certAlert, certAlertDays }) => {
    const { companyInfo } = useCompanyInfo('company_name');
    const companyName = companyInfo?.company_name || '';
    const [now, setNow] = useState(() => new Date());

    // 分が変わるタイミングに合わせて時刻表示を更新する
    useEffect(() => {
        let timeoutId;
        let intervalId;
        const tick = () => setNow(new Date());
        timeoutId = setTimeout(() => {
            tick();
            intervalId = setInterval(tick, 60000);
        }, (60 - new Date().getSeconds()) * 1000);
        return () => { clearTimeout(timeoutId); clearInterval(intervalId); };
    }, []);

    const tileClass = 'group flex items-center gap-4 px-6 py-5 rounded-xl bg-white border-2 border-emerald-200 shadow-sm text-left transition hover:border-emerald-400 hover:shadow-md hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2';

    return (
        <div className="min-h-screen bg-gradient-to-b from-sky-50 to-slate-100 p-4 md:p-8 font-sans text-slate-900">
            <div className="max-w-5xl mx-auto">
                <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-10">
                    <div className="flex items-center gap-4">
                        <img src={logoUrl} alt="" className="w-[224px] h-[224px] md:w-64 md:h-64 object-contain shrink-0" />
                        <div>
                            <p className="text-lg md:text-xl font-bold text-slate-800 leading-tight">{companyName || ' '}</p>
                            <p className="text-xl md:text-2xl font-bold text-emerald-700 tracking-wide leading-tight">{systemName}</p>
                        </div>
                    </div>
                    <div className="flex flex-col items-start sm:items-end gap-2">
                        <p className="text-sm font-bold text-slate-500 tabular-nums">{formatNow(now)}</p>
                        <div className="flex items-center gap-2 bg-white/70 rounded-lg px-3 py-1.5 border border-slate-200">
                            {staffName && <span className="text-sm font-bold text-slate-600 whitespace-nowrap">{staffName} </span>}
                            <button
                                onClick={onSignOut}
                                aria-label="ログアウト"
                                title="ログアウト"
                                className="p-1.5 text-slate-400 hover:text-red-600 rounded-md transition"
                            >
                                <LogOut size={18} />
                            </button>
                        </div>
                    </div>
                </header>

                {certAlert?.total > 0 && (
                    <button
                        type="button"
                        onClick={() => onNavigate('settings', { subTab: 'certs' })}
                        className="w-full mb-6 flex items-center gap-3 px-5 py-4 rounded-xl bg-amber-50 border-2 border-amber-300 text-left transition hover:border-amber-400 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                    >
                        <span className="flex items-center justify-center w-10 h-10 rounded-lg bg-amber-200 text-amber-800 shrink-0">
                            <Award size={22} />
                        </span>
                        <span className="flex-1 min-w-0">
                            <span className="block text-base md:text-lg font-bold text-amber-900">資格の期限を確認してください</span>
                            <span className="block text-sm text-amber-800">
                                {certAlert.expired > 0 && <span className="font-bold text-red-700">期限切れ {certAlert.expired} 件</span>}
                                {certAlert.expired > 0 && certAlert.soon > 0 && '・'}
                                {certAlert.soon > 0 && <span className="font-bold">{certAlertDays ? `${certAlertDays} 日以内に期限 ` : '期限が近い '}{certAlert.soon} 件</span>}
                            </span>
                        </span>
                        <ChevronRight size={20} className="text-amber-700 shrink-0" />
                    </button>
                )}

                <nav aria-label="メインメニュー">
                    <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
                        {TILES.map(({ key, label, Icon, href, muted }) => {
                            const Tag = href ? 'a' : 'button';
                            const linkProps = href ? { href } : { onClick: () => onNavigate(key) };
                            return (
                                <li key={key}>
                                    <Tag {...linkProps} className={`${tileClass} relative w-full h-full`}>
                                        <span className={`flex items-center justify-center w-12 h-12 rounded-lg shrink-0 transition ${ICON_TONE[muted ? 'muted' : 'default']}`}>
                                            <Icon size={26} />
                                        </span>
                                        <span className="text-xl md:text-2xl font-bold text-slate-700">{label}</span>
                                        {key === 'settings' && certAlert?.total > 0 && (
                                            <span
                                                className="absolute -top-2 -right-2 min-w-[24px] h-6 px-1.5 flex items-center justify-center rounded-full bg-red-500 text-white text-xs font-bold leading-none"
                                                title={`期限切れ・期限が近い資格 ${certAlert.total} 件`}
                                            >
                                                {certAlert.total}
                                            </span>
                                        )}
                                    </Tag>
                                </li>
                            );
                        })}
                    </ul>
                </nav>

                <WeatherPanel />
            </div>
        </div>
    );
};

export default HomeLanding;
