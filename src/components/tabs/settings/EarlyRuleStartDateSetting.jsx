import React, { useEffect, useState } from 'react';
import { Clock, Save } from 'lucide-react';
import SaveStatus from '../../SaveStatus';
import { fetchSystemSettings, updateSystemSettings } from '../../../hooks/useSystemSettings';
import { useToast } from '../../Toast';
import { useUnsavedGuard } from '../../../hooks/useUnsavedGuard';
import { useConfirm } from '../../ConfirmProvider';
import { STAFF_ROLE } from '../../../utils/constants';
import { errorReason } from '../../../utils/errorMessage';

/**
 * 早出の新しいルールの適用開始日（system_settings.early_rule_start_date）。
 * 書き込めるのは admin / system_admin だけ（system_settings の RLS と同じ）。事務（office）には読み取り専用で出す。
 * docs/specs/early-overtime-travel.md 決定 #17・#23
 */
const EarlyRuleStartDateSetting = ({ role }) => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const canEdit = role === STAFF_ROLE.ADMIN || role === STAFF_ROLE.SYSTEM_ADMIN;
    const [saved, setSaved] = useState(null);
    const [value, setValue] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [savedAt, setSavedAt] = useState(null);
    const isDirty = canEdit && (value || null) !== saved;
    useUnsavedGuard({ label: '早出の適用開始日', isDirty, isSaving, onDiscard: () => setValue(saved || '') });

    useEffect(() => {
        let cancelled = false;
        fetchSystemSettings('early_rule_start_date')
            .then(data => {
                if (cancelled || !data) return;
                setSaved(data.early_rule_start_date || null);
                setValue(data.early_rule_start_date || '');
            })
            .catch(e => console.error('早出の適用開始日の取得エラー:', e));
        return () => { cancelled = true; };
    }, []);

    const handleSave = async () => {
        const next = value || null;
        const ok = await confirm({
            title: next ? '早出の新しいルールを適用しますか？' : '適用開始日を消しますか？',
            message: next
                ? `${next} 以降の日報から、早出の条件（工事基本設定の移動時間・早朝作業の開始可能時刻）で承認の要否を判定します。施工中の現場の条件を入力し終えてから設定してください。すでに保存した日報は、現場ごとに「計算し直す」まで今の値のままです。`
                : '適用開始日を消すと、08:00 より前の時間はすべて承認不要の早出に戻ります（新しく保存する日報から）。',
            confirmText: '保存する',
            variant: 'primary',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            await updateSystemSettings({ early_rule_start_date: next });
            setSaved(next);
            setSavedAt(new Date());
            showToast('早出の適用開始日を保存しました', 'success');
        } catch (e) {
            console.error('早出の適用開始日の保存エラー:', e);
            showToast('早出の適用開始日の保存に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="mb-8 pt-8 border-t border-slate-100">
            <label className="block text-sm font-bold text-slate-700 mb-2 flex items-center gap-1.5">
                <Clock size={16} className="text-sky-600" /> 早出の新しいルールの適用開始日
            </label>
            <div className="flex items-center gap-3">
                <input
                    type="date"
                    value={value}
                    disabled={!canEdit || isSaving}
                    onChange={(e) => setValue(e.target.value)}
                    className="px-4 py-3 rounded-lg border-2 border-slate-200 font-bold outline-none focus:border-blue-500 transition disabled:bg-slate-50 disabled:text-slate-500"
                />
                {canEdit && (
                    <button
                        onClick={handleSave}
                        disabled={isSaving || !isDirty}
                        className="px-4 py-3 rounded-lg bg-blue-600 text-white text-sm font-bold flex items-center gap-1.5 hover:bg-blue-700 transition disabled:opacity-40"
                    >
                        <Save size={16} /> 保存
                    </button>
                )}
                <SaveStatus isSaving={isSaving} isDirty={isDirty} savedAt={savedAt} />
            </div>
            <p className="text-xs text-slate-500 mt-2 italic px-1">
                {saved ? `${saved} 以降の日報に適用中。` : '未設定（08:00 より前はすべて承認不要の早出）。'}
                {canEdit
                    ? ' 事務から工事基本設定の入力が終わった連絡を受けてから設定してください。'
                    : ' 設定できるのは業務管理者・システム管理者だけです。'}
            </p>
        </div>
    );
};

export default EarlyRuleStartDateSetting;
