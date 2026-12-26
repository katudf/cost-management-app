import React, { useEffect, useRef, useState } from 'react';
import { Clock, MapPin, ExternalLink, AlertTriangle } from 'lucide-react';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import { fetchSystemSettings } from '../../hooks/useSystemSettings';
import { recalcProjectEarlyOvertime } from '../../hooks/useWorkerDepartures';
import { getDepartureTarget } from '../../utils/workTimeUtils';
import { errorReason } from '../../utils/errorMessage';

// 事務の基準: 現場までの距離が 20km 以上なら遠方の早出
const FAR_SITE_KM = 20;

/**
 * 工事基本設定の「早出の条件」（docs/specs/early-overtime-travel.md §5.1）。
 * - 現場の住所と、会社 → 現場の経路を Google マップで開くリンク（URL を開くだけ。API は使わない）
 * - 距離・片道の移動時間（遠方）・早朝作業の開始可能時刻（現場環境。08:00 より前から作業できる現場だけ）
 * - 条件を変えたら、適用開始日以降の日報を計算し直すか確認する
 */
const EarlyOvertimeConditions = ({ project, updateLayer, saveProjectField }) => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const [companyAddress, setCompanyAddress] = useState('');
    const [ruleStartDate, setRuleStartDate] = useState(null);
    const [recalcFrom, setRecalcFrom] = useState(project.startDate || '');
    // 欄に入ったときの値。出るときに値が変わっていなければ保存も確認もしない
    const focusValueRef = useRef(null);
    const rememberFocusValue = (e) => { focusValueRef.current = e.target.value; };

    useEffect(() => {
        let cancelled = false;
        fetchSystemSettings('company_address, early_rule_start_date')
            .then(data => {
                if (cancelled || !data) return;
                setCompanyAddress(data.company_address || '');
                setRuleStartDate(data.early_rule_start_date || null);
            })
            .catch(e => {
                console.error('システム設定（会社住所・早出の適用開始日）の取得エラー:', e);
                if (!cancelled) showToast('会社の住所と早出の適用開始日を読み込めませんでした。画面を読み込み直してください。', 'error');
            });
        return () => { cancelled = true; };
    }, [showToast]);

    // 現場を切り替えたら、計算し直す開始日の初期値を工期の開始日に戻す
    useEffect(() => {
        setRecalcFrom(project.startDate || '');
    }, [project.id, project.startDate]);

    const setLocal = (field, value) => updateLayer(() => ({ [field]: value }));

    // 条件（移動時間・早朝作業の開始可能時刻）を保存し、既存の日報があれば計算し直すか確認する
    const saveCondition = async (field, value) => {
        const saved = await saveProjectField(project.id, field, value, '早出の条件の保存');
        if (!saved || !ruleStartDate) return;
        try {
            const preview = await recalcProjectEarlyOvertime(project.id, recalcFrom || null, true);
            if (!preview || (preview.records === 0 && preview.departures === 0)) return;
            const ok = await confirm({
                title: '日報を計算し直しますか？',
                message: [
                    `${preview.from} 以降のこの現場の日報（${preview.records} 件`,
                    preview.departures > 0 ? `・出発時間 ${preview.departures} 件` : '',
                    '）を、新しい早出の条件で計算し直します。',
                    `承認待ちの申請は ${preview.approvals_changed} 件が変わります（不要になったものは取り下げます）。`,
                    preview.approvals_kept > 0 ? `承認済みの申請 ${preview.approvals_kept} 件は変えません。` : '',
                    '開始日は「計算し直す開始日」で変えられます。',
                ].join(''),
                confirmText: '計算し直す',
                variant: 'primary',
            });
            if (!ok) return;
            const result = await recalcProjectEarlyOvertime(project.id, recalcFrom || null, false);
            showToast(`日報 ${result.records} 件を計算し直しました`, 'success');
        } catch (e) {
            console.error('早出の計算し直しエラー:', e);
            showToast('日報の計算し直しに失敗しました: ' + errorReason(e), 'error');
        }
    };

    const distance = project.site_distance_km;
    const travel = project.travel_minutes;
    const allowed = project.work_start_allowed_time;
    const target = getDepartureTarget(travel, allowed);
    const actualDeparture = project.actual_departure_time || null;
    const nearButFar = travel && distance !== null && distance !== '' && Number(distance) < FAR_SITE_KM;
    const mapsUrl = project.site_address
        ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(companyAddress || '')}&destination=${encodeURIComponent(project.site_address)}&travelmode=driving`
        : null;

    const inputClass = 'w-full bg-white p-2 rounded-lg border-2 border-blue-200 font-bold outline-none focus:border-blue-500';

    return (
        <div className="mt-6 pt-4 border-t-2 border-blue-100">
            <h3 className="text-xs font-bold text-sky-700 mb-1 uppercase flex items-center gap-1.5">
                <Clock size={14} /> 早出の条件
            </h3>
            <p className="text-[11px] text-slate-500 mb-3">
                移動時間を入れた現場は「遠方」として、作業員画面に会社出発時間の欄が出ます。
                現場環境の都合で 08:00 より前から作業する現場は「早朝作業の開始可能時刻」を入れると、その時刻から 08:00 までの早出が承認不要になります。
                「実際の出発時間」は目安で始まります。目安と違う時刻に出発する現場は変えると、その時刻以降の出発が承認不要になります。
                {ruleStartDate
                    ? `（${ruleStartDate} 以降の日報に適用）`
                    : '（適用開始日が未設定のため、今は 08:00 より前がすべて承認不要の早出です）'}
            </p>

            <label className="text-xs font-bold text-blue-600 block mb-1">現場の住所</label>
            <div className="flex items-center gap-2 mb-4">
                <input
                    type="text"
                    value={project.site_address || ''}
                    onChange={(e) => setLocal('site_address', e.target.value)}
                    onBlur={(e) => saveProjectField(project.id, 'site_address', e.target.value.trim() || null, '現場の住所の保存')}
                    placeholder="例）〇〇県〇〇市〇〇町1-2-3"
                    className={inputClass}
                />
                <a
                    href={mapsUrl || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-disabled={!mapsUrl}
                    onClick={(e) => { if (!mapsUrl) e.preventDefault(); }}
                    className={`shrink-0 flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-bold border transition ${
                        mapsUrl ? 'text-blue-700 bg-white border-blue-200 hover:bg-blue-50' : 'text-slate-300 bg-slate-50 border-slate-200 cursor-not-allowed'
                    }`}
                    title={companyAddress ? '会社の住所から現場までの経路を Google マップで開く' : '会社の住所が未設定です（設定 → 自社情報）'}
                >
                    <MapPin size={14} /> Google マップで経路を見る <ExternalLink size={12} />
                </a>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                    <label className="text-xs font-bold text-blue-600 block mb-1">距離（km）</label>
                    <input
                        type="number" min="0" step="0.1"
                        value={distance ?? ''}
                        onChange={(e) => setLocal('site_distance_km', e.target.value === '' ? null : e.target.value)}
                        onBlur={(e) => saveProjectField(project.id, 'site_distance_km', e.target.value === '' ? null : Number(e.target.value), '距離の保存')}
                        className={inputClass}
                    />
                </div>
                <div>
                    <label className="text-xs font-bold text-blue-600 block mb-1">片道の移動時間（分）</label>
                    <input
                        type="number" min="0" step="1"
                        value={travel ?? ''}
                        onChange={(e) => setLocal('travel_minutes', e.target.value === '' ? null : e.target.value)}
                        onFocus={rememberFocusValue}
                        onBlur={(e) => {
                            if (e.target.value === focusValueRef.current) return;
                            const v = e.target.value === '' ? null : Math.round(Number(e.target.value));
                            saveCondition('travel_minutes', v && v > 0 ? v : null);
                        }}
                        placeholder="遠方でなければ空欄"
                        className={inputClass}
                    />
                </div>
                <div>
                    <label className="text-xs font-bold text-blue-600 block mb-1">早朝作業の開始可能時刻</label>
                    <input
                        type="time"
                        max="07:59"
                        value={allowed || ''}
                        onChange={(e) => setLocal('work_start_allowed_time', e.target.value || null)}
                        onFocus={rememberFocusValue}
                        onBlur={(e) => {
                            if (e.target.value === focusValueRef.current) return;
                            const v = e.target.value || null;
                            if (v && v >= '08:00') {
                                // 08:00 以降の開始は通常の現場なので、空欄として扱う
                                showToast('08:00 から作業を始める現場は、この欄を空欄にします', 'info');
                                setLocal('work_start_allowed_time', null);
                                if (focusValueRef.current) saveCondition('work_start_allowed_time', null);
                                return;
                            }
                            saveCondition('work_start_allowed_time', v);
                        }}
                        className={inputClass}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">08:00 より前から作業できる現場だけ入力します。08:00 開始の現場は空欄のままにしてください。</p>
                </div>
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-4 text-sm">
                <div className="font-bold text-slate-700 pb-2">
                    出発の目安: {target ? <span className="text-sky-700">{target}（会社出発）</span> : <span className="text-slate-400">－（遠方でない現場）</span>}
                </div>
                <div>
                    <label htmlFor={`actual-departure-${project.id}`} className="text-xs font-bold text-blue-600 block mb-1">実際の出発時間（会社出発）</label>
                    <div className="flex items-center gap-2">
                        <input
                            id={`actual-departure-${project.id}`}
                            type="time"
                            step="900"
                            max="07:59"
                            disabled={!target}
                            value={target ? (actualDeparture || target) : ''}
                            onChange={(e) => setLocal('actual_departure_time', e.target.value || null)}
                            onFocus={rememberFocusValue}
                            onBlur={(e) => {
                                if (e.target.value === focusValueRef.current) return;
                                const v = e.target.value || null;
                                if (v && v >= '08:00') {
                                    // 打ち間違いで保存済みの値を消さないよう、欄に入る前の値に戻して何も保存しない
                                    showToast('実際の出発時間は 08:00 より前にします。元の時刻に戻しました', 'info');
                                    const before = focusValueRef.current;
                                    setLocal('actual_departure_time', before && before !== target ? before : null);
                                    return;
                                }
                                // 空欄か目安と同じなら、目安どおり（NULL）として保存する。移動時間を変えたら目安に付いていく
                                const saveValue = !v || v === target ? null : v;
                                setLocal('actual_departure_time', saveValue);
                                saveCondition('actual_departure_time', saveValue);
                            }}
                            className={`${inputClass} w-32 disabled:bg-slate-50 disabled:text-slate-300 disabled:border-slate-200`}
                        />
                        {target && actualDeparture && actualDeparture !== target && (
                            <button
                                type="button"
                                onClick={() => {
                                    setLocal('actual_departure_time', null);
                                    saveCondition('actual_departure_time', null);
                                }}
                                className="shrink-0 px-3 py-2 rounded-lg text-xs font-bold text-sky-700 bg-white border border-sky-200 hover:bg-sky-50"
                            >
                                目安に戻す
                            </button>
                        )}
                    </div>
                </div>
                {ruleStartDate && (
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                        計算し直す開始日
                        <input
                            type="date"
                            value={recalcFrom || ''}
                            min={ruleStartDate}
                            onChange={(e) => setRecalcFrom(e.target.value)}
                            className="bg-white p-1 rounded border border-slate-300 text-xs"
                        />
                    </label>
                )}
            </div>
            {nearButFar && (
                <p className="mt-2 text-xs font-bold text-amber-700 flex items-center gap-1">
                    <AlertTriangle size={14} /> 距離が {FAR_SITE_KM}km 未満です。遠方の早出として扱います。
                </p>
            )}
        </div>
    );
};

export default EarlyOvertimeConditions;
