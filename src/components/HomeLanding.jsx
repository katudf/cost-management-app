import React, { useState, useEffect } from 'react';
import { HardHat, Calendar, Clipboard, FileText, Users, Building2, Database, Package, Settings, LogOut, Award, ChevronRight, CalendarCheck } from 'lucide-react';
import { useCompanyInfo } from '../hooks/useSystemSettings';
import WeatherPanel from './WeatherPanel';
import { CERT_EXPIRY_STATUS } from '../utils/certificationExpiry';
import { EMPLOYEES_SUB_TAB } from './tabs/EmployeesSection';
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

const paidLeaveRowClass = 'w-full flex items-center gap-3 px-5 py-4 text-left transition hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500';

const ICON_TONE = {
    default: 'bg-emerald-100 text-emerald-700 group-hover:bg-emerald-200',
    muted: 'bg-slate-100 text-slate-600 group-hover:bg-slate-200',
};

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

// 通知に最初から出す資格の件数。これより多いときは「すべて表示」で開く
const CERT_ALERT_PREVIEW = 5;

// 年 5 日に届かない人を最初から出す人数
const OBLIGATION_ALERT_PREVIEW = 5;

const formatExpiryDate = (ymd) => String(ymd ?? '').replace(/-/g, '/');

const formatDaysLeft = (daysLeft) => {
    if (daysLeft < 0) return `${-daysLeft} 日超過`;
    if (daysLeft === 0) return '今日まで';
    return `あと ${daysLeft} 日`;
};

const formatNow = (d) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}（${WEEKDAYS[d.getDay()]}）${p(d.getHours())}：${p(d.getMinutes())}`;
};

/**
 * @param {object} props
 * @param {(key: string, options?: { subTab?: string }) => void} props.onNavigate - タブへ移る。subTab は設定タブの中のタブ
 * @param {{ expired:number, soon:number, total:number, items?:Array<{workerId:number, workerName:string, certId:number,
 *   certName:string, expiryDate:string, daysLeft:number, status:'expired'|'soon'}> }} [props.certAlert]
 *   期限切れ・期限が近い資格の件数と一覧（utils/certificationExpiry の collectCertExpiryAlerts）
 * @param {number} [props.certAlertDays] - 「期限が近い」の日数（表示用）
 * @param {{ mine:number, proxy:number, alertMonths:number, obligations:Array<{workerId:number, workerName:string,
 *   deadline:string, takenDays:number, shortfallDays:number}> }} [props.paidLeaveAlert]
 *   有給の知らせ（自分が決める承認待ち・承認者なしの承認待ち・年 5 日に届かない人。docs/specs/paid-leave.md §4.5）
 * @param {() => void} [props.onOpenMyPaidLeave] - 「自分の休み」を開く
 * @param {React.ReactNode} [props.feed] - 「お知らせ」の欄（有給の欄の下、タイルの上。§15）
 */
const HomeLanding = ({ onNavigate, staffName, onSignOut, systemName = 'CostNavi', certAlert, certAlertDays, paidLeaveAlert, onOpenMyPaidLeave, feed }) => {
    const { companyInfo } = useCompanyInfo('company_name');
    const companyName = companyInfo?.company_name || '';
    const [now, setNow] = useState(() => new Date());
    const [showAllCerts, setShowAllCerts] = useState(false);
    const certItems = certAlert?.items ?? [];
    const visibleCertItems = showAllCerts ? certItems : certItems.slice(0, CERT_ALERT_PREVIEW);
    const hiddenCertCount = certItems.length - visibleCertItems.length;
    const [showAllObligations, setShowAllObligations] = useState(false);
    const obligationItems = paidLeaveAlert?.obligations ?? [];
    const visibleObligations = showAllObligations ? obligationItems : obligationItems.slice(0, OBLIGATION_ALERT_PREVIEW);
    const hasPaidLeaveAlert = (paidLeaveAlert?.mine ?? 0) > 0 || (paidLeaveAlert?.proxy ?? 0) > 0 || obligationItems.length > 0;
    const openPaidLeaveTab = () => onNavigate('workers', { subTab: EMPLOYEES_SUB_TAB.PAID_LEAVE });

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
                    <section aria-label="資格の期限" className="mb-6 rounded-xl bg-amber-50 border-2 border-amber-300 overflow-hidden">
                        <button
                            type="button"
                            onClick={() => onNavigate('settings', { subTab: 'certs' })}
                            className="w-full flex items-center gap-3 px-5 py-4 text-left transition hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500"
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
                            <span className="hidden sm:inline text-sm font-bold text-amber-800 shrink-0">資格管理へ</span>
                            <ChevronRight size={20} className="text-amber-700 shrink-0" />
                        </button>
                        {certItems.length > 0 && (
                            <div className="px-5 pb-4">
                                <ul className="divide-y divide-amber-200 rounded-lg bg-white/80 border border-amber-200">
                                    {visibleCertItems.map((item, index) => {
                                        const expired = item.status === CERT_EXPIRY_STATUS.EXPIRED;
                                        // id のない資格が同じ作業員に複数あっても key が重ならないよう、そのときは並び順を使う
                                        const key = item.certId != null ? `${item.workerId}-${item.certId}` : `${item.workerId}-i${index}`;
                                        return (
                                            <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                                                <span className={`px-2 py-0.5 rounded text-xs font-bold shrink-0 ${expired ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
                                                    {expired ? '期限切れ' : '期限間近'}
                                                </span>
                                                <span className="font-bold text-slate-800">{item.workerName}</span>
                                                <span className="text-slate-700 min-w-0 break-words">{item.certName}</span>
                                                <span className="ml-auto flex items-center gap-2 tabular-nums text-slate-600">
                                                    <span>有効期限 {formatExpiryDate(item.expiryDate)}</span>
                                                    <span className={`font-bold ${expired ? 'text-red-700' : 'text-amber-800'}`}>（{formatDaysLeft(item.daysLeft)}）</span>
                                                </span>
                                            </li>
                                        );
                                    })}
                                </ul>
                                {certItems.length > CERT_ALERT_PREVIEW && (
                                    <button
                                        type="button"
                                        onClick={() => setShowAllCerts(v => !v)}
                                        aria-expanded={showAllCerts}
                                        className="mt-2 text-sm font-bold text-amber-800 hover:text-amber-900 underline underline-offset-2"
                                    >
                                        {showAllCerts ? '閉じる' : `すべて表示（ほか ${hiddenCertCount} 件）`}
                                    </button>
                                )}
                            </div>
                        )}
                    </section>
                )}

                {hasPaidLeaveAlert && (
                    <section aria-label="有給" className="mb-6 rounded-xl bg-sky-50 border-2 border-sky-300 overflow-hidden divide-y divide-sky-200">
                        {paidLeaveAlert.mine > 0 && (
                            <button type="button" onClick={onOpenMyPaidLeave} className={paidLeaveRowClass}>
                                <span className="flex items-center justify-center w-10 h-10 rounded-lg bg-sky-200 text-sky-800 shrink-0"><CalendarCheck size={22} /></span>
                                <span className="flex-1 min-w-0 text-base md:text-lg font-bold text-sky-900">あなたが決める有給の承認待ちが {paidLeaveAlert.mine} 件あります</span>
                                <span className="hidden sm:inline text-sm font-bold text-sky-800 shrink-0">自分の休みへ</span>
                                <ChevronRight size={20} className="text-sky-700 shrink-0" />
                            </button>
                        )}
                        {paidLeaveAlert.proxy > 0 && (
                            <button type="button" onClick={openPaidLeaveTab} className={paidLeaveRowClass}>
                                <span className="flex items-center justify-center w-10 h-10 rounded-lg bg-sky-200 text-sky-800 shrink-0"><CalendarCheck size={22} /></span>
                                <span className="flex-1 min-w-0">
                                    <span className="block text-base md:text-lg font-bold text-sky-900">承認者のいない有給の承認待ちが {paidLeaveAlert.proxy} 件あります</span>
                                    <span className="block text-sm text-sky-800">事務・管理者が代わりに決めます</span>
                                </span>
                                <span className="hidden sm:inline text-sm font-bold text-sky-800 shrink-0">有給の申請へ</span>
                                <ChevronRight size={20} className="text-sky-700 shrink-0" />
                            </button>
                        )}
                        {obligationItems.length > 0 && (
                            <div>
                                <button type="button" onClick={openPaidLeaveTab} className={paidLeaveRowClass}>
                                    <span className="flex items-center justify-center w-10 h-10 rounded-lg bg-sky-200 text-sky-800 shrink-0"><CalendarCheck size={22} /></span>
                                    <span className="flex-1 min-w-0">
                                        <span className="block text-base md:text-lg font-bold text-sky-900">年 5 日の有給に届いていない人が {obligationItems.length} 件あります</span>
                                        <span className="block text-sm text-sky-800">取得の期限まで {paidLeaveAlert.alertMonths} か月を切った人</span>
                                    </span>
                                    <span className="hidden sm:inline text-sm font-bold text-sky-800 shrink-0">有給へ</span>
                                    <ChevronRight size={20} className="text-sky-700 shrink-0" />
                                </button>
                                <div className="px-5 pb-4">
                                    <ul className="divide-y divide-sky-200 rounded-lg bg-white/80 border border-sky-200">
                                        {visibleObligations.map(item => (
                                            <li key={`${item.workerId}-${item.deadline}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                                                <span className="font-bold text-slate-800">{item.workerName}</span>
                                                <span className="text-slate-600">取得 {item.takenDays} 日・あと {item.shortfallDays} 日</span>
                                                <span className="ml-auto tabular-nums font-bold text-sky-800">
                                                    期限 {formatExpiryDate(item.deadline)}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                    {obligationItems.length > OBLIGATION_ALERT_PREVIEW && (
                                        <button
                                            type="button"
                                            onClick={() => setShowAllObligations(v => !v)}
                                            aria-expanded={showAllObligations}
                                            className="mt-2 text-sm font-bold text-sky-800 hover:text-sky-900 underline underline-offset-2"
                                        >
                                            {showAllObligations ? '閉じる' : `すべて表示（ほか ${obligationItems.length - visibleObligations.length} 件）`}
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                    </section>
                )}

                {feed}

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
                                        {key === 'workers' && (paidLeaveAlert?.proxy ?? 0) > 0 && (
                                            <span
                                                className="absolute -top-2 -right-2 min-w-[24px] h-6 px-1.5 flex items-center justify-center rounded-full bg-red-500 text-white text-xs font-bold leading-none"
                                                title={`承認者のいない有給の承認待ち ${paidLeaveAlert.proxy} 件`}
                                            >
                                                {paidLeaveAlert.proxy}
                                            </span>
                                        )}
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
