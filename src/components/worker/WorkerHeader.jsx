import React from 'react';
import { AlertCircle, CalendarCheck, CalendarDays, Download, FileText, HardHat, KeyRound, LogOut } from 'lucide-react';
import { undeliveredReportsLabel } from '../../utils/workerSubmitStatus';
import HeaderMenu from './HeaderMenu';

const BUTTON = 'relative flex flex-col items-center justify-center gap-0.5 bg-blue-700 hover:bg-blue-800 min-w-[56px] h-12 px-1.5 rounded-lg text-[10px] font-bold leading-none transition';

/**
 * 作業員画面の青いヘッダー（docs/roadmap.md P2-4 / F-5）。
 * よく使う「配置表」「休み」だけを出し、残りはメニューに入れる。電波が無いことは下の OfflineBanner が知らせる。
 * @param {object} props
 * @param {string} props.workerName 入力する作業員の名前
 * @param {number} props.undeliveredCount 会社に届いていない日報の件数
 * @param {{ total: number, label: string } | null} props.leaveNotice 休みの知らせ（無ければ null）
 * @param {(() => void) | null} props.onOpenLeave 休みを開く。使えないとき（電波が無い）は null
 * @param {(() => void) | null} props.onChangePassword パスワード変更。作業員本人のログイン以外は null
 */
export default function WorkerHeader({
    workerName, undeliveredCount, leaveNotice, onOpenLeave, onOpenAssignmentChart,
    onExportReport, isExportingReport, onDownloadPdf, isDownloadingPdf, onChangePassword, onLogout,
}) {
    const leaveLabel = leaveNotice ? `休み（有給・振休）: ${leaveNotice.label}` : '休み（有給・振休）';
    const menuItems = [
        { key: 'report', label: '日報を表示・印刷', hint: '選んでいる日の週（月〜日）', icon: FileText, onSelect: onExportReport, busy: isExportingReport },
        { key: 'pdf', label: '日報をPDFで保存', hint: '選んでいる日の週（月〜日）', icon: Download, onSelect: onDownloadPdf, busy: isDownloadingPdf },
        onChangePassword && { key: 'password', label: 'パスワード変更', icon: KeyRound, onSelect: onChangePassword },
        { key: 'logout', label: 'ログアウト', icon: LogOut, onSelect: onLogout, danger: true },
    ].filter(Boolean);

    return (
        <header className="bg-blue-600 text-white px-3 py-2 sm:px-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
                <HardHat size={20} className="shrink-0 hidden sm:block" aria-hidden="true" />
                <span className="font-bold text-base sm:text-lg leading-tight truncate">{workerName}</span>
                {undeliveredCount > 0 && (
                    <span
                        className="flex items-center gap-1 bg-orange-500 px-2 py-1 rounded-lg text-xs font-bold shrink-0"
                        role="img"
                        title={undeliveredReportsLabel(undeliveredCount)}
                        aria-label={undeliveredReportsLabel(undeliveredCount)}
                    >
                        <AlertCircle size={14} aria-hidden="true" /> {undeliveredCount}
                    </span>
                )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
                <button type="button" onClick={onOpenAssignmentChart} className={BUTTON}>
                    <CalendarDays size={20} aria-hidden="true" />
                    <span>配置表</span>
                </button>
                {onOpenLeave && (
                    <button type="button" onClick={onOpenLeave} aria-label={leaveLabel} title={leaveLabel} className={BUTTON}>
                        <CalendarCheck size={20} aria-hidden="true" />
                        <span>休み</span>
                        {leaveNotice && (
                            <span aria-hidden="true"
                                className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none ring-2 ring-blue-600">
                                {leaveNotice.total}
                            </span>
                        )}
                    </button>
                )}
                <HeaderMenu buttonClass={BUTTON} items={menuItems} />
            </div>
        </header>
    );
}
