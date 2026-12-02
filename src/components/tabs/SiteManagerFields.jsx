import React from 'react';
import { WORKER_TYPE } from '../../utils/constants';
import { getSiteManagerSlots } from '../../utils/siteManagers';

/**
 * 工事基本設定の「現場管理者」4 枠。
 * 1 番目の人が管理者の残業の承認者。1〜4 番目の人の残業は 1 番目の人が、それ以外の人の残業は担当職長が承認する。
 * 設計: docs/specs/site-manager-overtime-approval.md
 */
const SiteManagerFields = ({ project, workers, onChange }) => {
    const slots = getSiteManagerSlots(project);
    const foremanId = project?.foreman_worker_id != null ? Number(project.foreman_worker_id) : null;
    const activeWorkers = (workers || []).filter(w => !w.resignation_date);
    const managerTypeWorkers = activeWorkers.filter(w => w.worker_type === WORKER_TYPE.MANAGER);
    const otherWorkers = activeWorkers.filter(w => w.worker_type !== WORKER_TYPE.MANAGER);

    const handleSlotChange = (index, value) => {
        const next = [...slots];
        next[index] = value === '' ? null : Number(value);
        onChange(project.id, next);
    };

    // 職長と、ほかの枠で選んだ人は選べない（DB の制約と同じ）
    const isTakenElsewhere = (workerId, index) =>
        workerId === foremanId || slots.some((id, i) => i !== index && id === workerId);

    const renderOptions = (list, index) => list.map(w => {
        const taken = isTakenElsewhere(Number(w.id), index);
        return (
            <option key={w.id} value={w.id} disabled={taken}>
                {w.name}{Number(w.id) === foremanId ? '（担当職長）' : ''}
            </option>
        );
    });

    return (
        <div className="mb-4">
            <label className="text-xs font-bold text-blue-600 block mb-1 uppercase">現場管理者</label>
            <p className="text-[11px] text-slate-500 font-medium mb-2">
                設定すると、ここに入れた人の残業は 1 番目の人が承認します。それ以外の人の残業は担当職長が承認します。空欄のままなら、今までどおり担当職長が全員の残業を承認します。
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {slots.map((value, index) => {
                    // 退職した人が設定済みのときも、選び直すまでその枠には今の値を出す
                    const current = value !== null ? (workers || []).find(w => Number(w.id) === value) : null;
                    const currentMissing = value !== null && (!current || current.resignation_date);
                    // 上の枠が空いている枠は選べない（保存のときに上へ詰めるため）
                    const disabled = index > 0 && slots[index - 1] === null && value === null;
                    return (
                        <div key={index} className="flex items-center gap-2">
                            <span className={`shrink-0 text-xs font-bold w-28 ${index === 0 ? 'text-blue-700' : 'text-slate-500'}`}>
                                {index === 0 ? '1（残業の承認者）' : String(index + 1)}
                            </span>
                            <select
                                value={value ?? ''}
                                disabled={disabled}
                                onChange={(e) => handleSlotChange(index, e.target.value)}
                                aria-label={`現場管理者 ${index + 1} 番目`}
                                className="flex-1 min-w-0 bg-white p-2 rounded-lg border-2 border-blue-200 font-bold outline-none focus:border-blue-500 disabled:bg-slate-100 disabled:text-slate-400"
                            >
                                <option value="">（未設定）</option>
                                {currentMissing && (
                                    <option value={value}>{current?.name || `作業員 ID ${value}`}（退職）</option>
                                )}
                                {managerTypeWorkers.length > 0 && (
                                    <optgroup label="管理">{renderOptions(managerTypeWorkers, index)}</optgroup>
                                )}
                                {otherWorkers.length > 0 && (
                                    <optgroup label="その他">{renderOptions(otherWorkers, index)}</optgroup>
                                )}
                            </select>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default SiteManagerFields;
