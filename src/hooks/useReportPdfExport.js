import { useState } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import { useToast } from '../components/Toast';
import { generateMultipleWorkersReportPDF } from '../utils/pdfExportUtils';
import { fetchCompanyHolidays } from './useCompanyHolidays';
import { buildWeekDays, buildWeekPrefix, fetchWorkerReportData, getBreakSettingsWarning } from './useWeeklyReportData';
import { errorReason } from '../utils/errorMessage';

/**
 * 作業員画面: 日報（選択中の日付を含む月〜日の週）の印刷用の表示と PDF 保存。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker
 * @param {string} params.selectedDate 'YYYY-MM-DD'
 * @param {object[]} params.projects
 * @param {boolean} params.canReadBreakSettings 休憩設定を読めるか（RLS）
 */
export function useReportPdfExport({ worker, selectedDate, projects, canReadBreakSettings }) {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const [isExportingPDF, setIsExportingPDF] = useState(false);
    const [isDownloadingPDF, setIsDownloadingPDF] = useState(false);

    // 日報PDF出力（選択中の日付を含む月〜日の週で出力）
    const handleExportReportPDF = async () => {
        if (!worker) return;
        setIsExportingPDF(true);
        try {
            const days = buildWeekDays(selectedDate, { alignToMonday: true });
            const weekPrefix = buildWeekPrefix(days[0]);

            const holidayData = await fetchCompanyHolidays();

            const workerData = await fetchWorkerReportData({
                workerName: worker.name,
                days,
                projects,
                foremanWorkerId: worker.id,
                canReadBreakSettings,
            });

            generateMultipleWorkersReportPDF([workerData], weekPrefix, holidayData || [], false);
            showToast('日報プレビューを表示しました', 'success');
            const breakWarning = getBreakSettingsWarning([workerData]);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(errorReason(e, 'PDF出力中にエラーが発生しました。'), 'error');
        } finally {
            setIsExportingPDF(false);
        }
    };

    // 日報PDF保存（印刷画面を通さずにPDFファイルをダウンロード。週の決め方は日報出力と同じ）
    const handleDownloadReportPDF = async () => {
        if (!worker) return;
        setIsDownloadingPDF(true);
        try {
            const days = buildWeekDays(selectedDate, { alignToMonday: true });
            const weekPrefix = buildWeekPrefix(days[0]);
            const [holidayData, workerData, { downloadWorkerReportPDF }] = await Promise.all([
                fetchCompanyHolidays(),
                fetchWorkerReportData({
                    workerName: worker.name,
                    days,
                    projects,
                    foremanWorkerId: worker.id,
                    canReadBreakSettings,
                }),
                // PDF 生成ライブラリは大きいので、使うときに読み込む
                import('../WorkerReportPDF'),
            ]);
            const result = await downloadWorkerReportPDF([workerData], weekPrefix, holidayData || [], {
                confirmShare: () => confirm({
                    title: '日報PDFができました',
                    message: '共有メニューを開きます。「"ファイル"に保存」を選ぶと保存できます。',
                    confirmText: '共有メニューを開く',
                    variant: 'primary',
                }),
            });
            // 管理者画面の PDF 保存と同じ流れ: 取りやめたら何も出さず、保存・共有したら休憩設定の警告を添える
            if (result === 'cancelled') return;
            if (result === 'downloaded') showToast('日報PDFを保存しました', 'success');
            const breakWarning = getBreakSettingsWarning([workerData]);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(errorReason(e, 'PDF保存中にエラーが発生しました。'), 'error');
        } finally {
            setIsDownloadingPDF(false);
        }
    };

    return { isExportingPDF, isDownloadingPDF, handleExportReportPDF, handleDownloadReportPDF };
}
