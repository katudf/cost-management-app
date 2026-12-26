import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Save, Loader2 } from 'lucide-react';
import { useToast } from './Toast';
import { fetchSystemSettings } from '../hooks/useSystemSettings';
import { fetchDeparturesForWorker, fetchWorkerFirstSites, saveWorkerDeparture } from '../hooks/useWorkerDepartures';
import { buildWeekDays } from '../hooks/useWeeklyReportData';
import { formatTimeDisplay, getDepartureTarget, getDepartureStandard, isEarlyRuleActive } from '../utils/workTimeUtils';
import { isConflictError, describeSaveError } from '../utils/dailyReportSave';
import { errorReason } from '../utils/errorMessage';

const DOW = ['日', '月', '火', '水', '木', '金', '土'];

const isRowDirty = (row) => row.input !== (row.saved ? formatTimeDisplay(row.saved.departure_time) : '');

/**
 * 就労日報の出力画面で、1 人 1 週分の会社出発時間を直す（docs/specs/early-overtime-travel.md 決定 #24）。
 * 現場①（その日のいちばん早い開始の現場）が遠方で、適用開始日以降の日だけ入力できる。
 * 保存は DB 関数 save_worker_departure（承認申請の同期も DB が行う）。
 */
const WeekDepartureEditor = ({ workerName, weekStart, projects = [], onSaved, onDirtyChange }) => {
    const { showToast } = useToast();
    const [ruleStartDate, setRuleStartDate] = useState(null);
    const [rows, setRows] = useState([]); // { date, firstSite, saved, input }
    const [isLoading, setIsLoading] = useState(true);
    const [savingDate, setSavingDate] = useState(null);

    const load = useCallback(async () => {
        if (!workerName || !weekStart) return;
        setIsLoading(true);
        try {
            const days = buildWeekDays(weekStart);
            const [settings, departures, firstSites] = await Promise.all([
                fetchSystemSettings('early_rule_start_date').catch(() => null),
                fetchDeparturesForWorker(workerName, days[0], days[6]),
                fetchWorkerFirstSites(workerName, days[0], days[6]),
            ]);
            setRuleStartDate(settings?.early_rule_start_date || null);
            setRows(days.map(date => {
                const saved = departures.find(d => d.date === date) || null;
                return {
                    date,
                    firstSite: firstSites[date] || null,
                    saved,
                    input: saved ? formatTimeDisplay(saved.departure_time) : '',
                };
            }));
        } catch (e) {
            console.error('出発時間の読み込みエラー:', e);
            showToast('出発時間を読み込めませんでした: ' + errorReason(e), 'error');
        } finally {
            setIsLoading(false);
        }
    }, [workerName, weekStart, showToast]);

    useEffect(() => { load(); }, [load]);

    // 保存していない入力があるかを親に知らせる（書きかけのまま画面を閉じるときの確認用）
    const hasUnsaved = rows.some(isRowDirty);
    useEffect(() => {
        onDirtyChange?.(hasUnsaved);
        return () => onDirtyChange?.(false);
    }, [hasUnsaved, onDirtyChange]);

    const setInput = (date, value) => setRows(prev => prev.map(r => (r.date === date ? { ...r, input: value } : r)));

    const handleSave = async (row) => {
        // 出発先は、保存済みの行の現場か、その日の現場①
        const projectId = row.firstSite?.projectId ?? row.saved?.project_id ?? null;
        if (row.input && !projectId) {
            showToast('この日は時刻の入った日報が無いため、出発時間を入れられません', 'error');
            return;
        }
        if (row.input && row.firstSite && row.input >= row.firstSite.firstStart) {
            showToast(`出発時間は、現場①の作業開始（${row.firstSite.firstStart}）より前にしてください`, 'error');
            return;
        }
        setSavingDate(row.date);
        try {
            const result = await saveWorkerDeparture({
                workerName,
                date: row.date,
                projectId,
                departureTime: row.input || null,
                expectedUpdatedAt: row.saved?.updated_at ?? null,
            });
            setRows(prev => prev.map(r => (r.date === row.date
                ? { ...r, saved: result, input: result ? formatTimeDisplay(result.departure_time) : '' }
                : r)));
            showToast(`${row.date} の出発時間を保存しました`, 'success');
            // 損益画面の「移動（早出）」を取り直す（出発先の現場の新旧）
            const touched = [...new Set([row.saved?.project_id, result?.project_id].filter(id => id != null))];
            if (onSaved && touched.length > 0) onSaved(touched);
        } catch (e) {
            console.error('出発時間の保存エラー:', e);
            if (isConflictError(e)) {
                showToast('他の人が先にこの日の出発時間を直しました。読み込み直します。', 'error');
                load();
            } else {
                showToast(describeSaveError(e, { action: '出発時間の保存', fallback: '出発時間の保存に失敗しました。' }), 'error');
            }
        } finally {
            setSavingDate(null);
        }
    };

    if (!ruleStartDate && !isLoading) return null; // 適用開始日が未設定なら出発時間は使わない

    return (
        <div className="mb-6">
            <label className="block text-xs font-bold text-slate-500 mb-2 flex items-center gap-1">
                <Clock size={14} className="text-sky-600" /> 会社出発時間（早出の時のみ）
            </label>
            {isLoading ? (
                <div className="flex items-center gap-2 text-xs text-slate-400"><Loader2 size={14} className="animate-spin" /> 読み込み中...</div>
            ) : (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {rows.map(row => {
                        const project = projects.find(p => p.id === (row.saved?.project_id ?? row.firstSite?.projectId));
                        const target = project ? getDepartureTarget(project.travel_minutes, project.work_start_allowed_time) : null;
                        // 承認の基準（工事基本設定の実際の出発時間。なければ目安）
                        const standard = project ? getDepartureStandard(project.travel_minutes, project.work_start_allowed_time, project.actual_departure_time) : null;
                        const active = isEarlyRuleActive(row.date, ruleStartDate);
                        // 現場①が遠方の日か、すでに出発時間がある日だけ入力できる
                        const editable = active && (!!row.saved || (!!row.firstSite && !!target));
                        const dirty = isRowDirty(row);
                        const d = new Date(`${row.date}T00:00:00`);
                        return (
                            <div key={row.date} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                                <span className="w-16 shrink-0 font-bold text-slate-600">{d.getMonth() + 1}/{d.getDate()}({DOW[d.getDay()]})</span>
                                <span className="flex-1 min-w-0 truncate text-slate-500" title={project?.siteName || ''}>
                                    {project?.siteName || (row.firstSite ? '' : '－')}
                                    {standard && <span className="ml-1 text-sky-700">{standard !== target ? '出発' : '目安'} {standard}</span>}
                                </span>
                                {editable ? (
                                    <>
                                        <input
                                            type="time"
                                            value={row.input}
                                            onChange={(e) => setInput(row.date, e.target.value)}
                                            aria-label={`${row.date} の会社出発時間`}
                                            className="w-24 border border-slate-300 rounded px-1 py-0.5 font-bold text-slate-700"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => handleSave(row)}
                                            disabled={!dirty || savingDate === row.date}
                                            aria-label={`${row.date} の会社出発時間を保存`}
                                            title="保存"
                                            className="p-1 rounded text-blue-600 hover:bg-blue-50 disabled:text-slate-300 disabled:hover:bg-transparent"
                                        >
                                            {savingDate === row.date ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                                        </button>
                                    </>
                                ) : (
                                    <span className="w-[7.5rem] text-right text-slate-300">{active ? '遠方なし' : '適用前'}</span>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            <p className="text-[11px] text-slate-400 mt-1">保存すると、承認が必要な時間外も計算し直されます。出力はこの後に行ってください。</p>
        </div>
    );
};

export default WeekDepartureEditor;
