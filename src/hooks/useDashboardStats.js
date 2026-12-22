import { useState, useMemo } from 'react';
import { calculateProjectsSummary, calcPredictedProfitLoss, calcSubcontractorCost, effectiveProgress, isCompletedWithoutCosts, isUnreportedItem } from '../utils/projectUtils';
import { calculateNinku, calculateNinkuExact, roundNinku, getSeasonConfig } from '../utils/workTimeUtils';

export function useDashboardStats({ projects, activeProject, hourlyWage }) {
    const [searchQuery, setSearchQuery] = useState('');

    const allProjectsSummary = useMemo(() => {
        return calculateProjectsSummary(projects, hourlyWage);
    }, [projects, hourlyWage]);

    const workerSummaryData = useMemo(() => {
        const allRecords = projects.flatMap(p =>
            p.records.map(r => ({ ...r, siteName: p.siteName }))
        );

        const summary = {};
        allRecords.forEach(r => {
            if (!r.worker) return;
            if (!summary[r.worker]) {
                summary[r.worker] = { totalHours: 0, projects: new Set() };
            }
            summary[r.worker].totalHours += Number(r.hours) || 0;
            if (r.siteName) {
                summary[r.worker].projects.add(r.siteName);
            }
        });

        return Object.entries(summary).map(([name, data]) => ({
            name,
            totalHours: data.totalHours,
            projects: Array.from(data.projects).sort()
        })).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    }, [projects]);

    const summaryData = useMemo(() => {
        if (!activeProject || !activeProject.masterData) return { items: [], travel: null, totalActual: 0, totalTarget: 0, totalActualNinku: 0, totalTargetNinku: 0, laborCost: 0, totalPredictedProfitLoss: 0, subcontractorCost: 0 };
        const items = activeProject.masterData.map(m => {
            const taskRecords = activeProject.records.filter(r => r.taskId === m.id);
            const actual = taskRecords.reduce((sum, r) => sum + Number(r.hours), 0);
            // 人工はレコードごとの日付で季節判定して計算し、合算する（実労働時間の合計を季節共通の定数で割らない）
            // 丸める前の値で足し、表示用の値だけ最後に丸める（1件ずつ丸めると合計がずれる）
            const actualNinkuExact = taskRecords.reduce((sum, r) => sum + calculateNinkuExact(Number(r.hours) || 0, r.date), 0);
            const actualNinku = roundNinku(actualNinkuExact);
            const progress = effectiveProgress(activeProject.status, activeProject.progressData[m.id]);
            if (isUnreportedItem(activeProject.status, actual)) {
                // 完了した現場の日報の無い工種。比べる実績が無いので、工数差異・損益・状況は出さない
                return { ...m, actual, actualNinku, actualNinkuExact, progress, variance: null, predictedProfitLoss: null, status: 'unreported' };
            }
            const consumptionRate = m.target > 0 ? (actual / m.target) * 100 : 0;
            const variance = progress - consumptionRate;

            const predictedProfitLoss = calcPredictedProfitLoss(m.target, actual, progress, hourlyWage);

            return { ...m, actual, actualNinku, actualNinkuExact, progress, variance, predictedProfitLoss, status: variance < -5 ? 'danger' : variance < 0 ? 'warning' : 'ok' };
        });

        // 遠方の現場への移動（早出）。工種には割り振らず、最後の行として出す（進捗率には入れない）
        const departures = activeProject.departures || [];
        const travelHours = Math.round(departures.reduce((sum, d) => sum + (Number(d.travel_hours) || 0), 0) * 100) / 100;
        const travelNinkuExact = departures.reduce((sum, d) => sum + calculateNinkuExact(Number(d.travel_hours) || 0, d.date), 0);
        const travelCost = travelHours * (Number(hourlyWage) || 0);
        const travel = travelHours > 0
            ? { actual: travelHours, actualNinku: roundNinku(travelNinkuExact), cost: travelCost }
            : null;

        const totalActual = Math.round((items.reduce((sum, i) => sum + i.actual, 0) + travelHours) * 100) / 100;
        const totalTarget = items.reduce((sum, i) => sum + i.target, 0);
        const totalActualNinku = roundNinku(items.reduce((sum, i) => sum + i.actualNinkuExact, 0) + travelNinkuExact);
        // 目標(target)は見積/計画上の合計時間であり日付を持たないため、季節デフォルト(getSeasonConfig(null))で換算する
        const totalTargetNinku = calculateNinku(totalTarget, null);
        const totalPredictedProfitLoss = items.reduce((sum, i) => sum + (i.predictedProfitLoss ?? 0), 0);
        const subcontractorCost = calcSubcontractorCost(activeProject.subcontractors, activeProject.subcontractContracts);

        // 明細を読み込めていない間と、完了した現場で損益に入れるものが何も無いときは「未集計」（null）にする
        const isDetailMissing = activeProject._isLoaded === false;
        const isUnknown = isDetailMissing
            || isCompletedWithoutCosts(activeProject.status, items, subcontractorCost, travelHours);

        return {
            items,
            isDetailMissing,
            travel,
            totalActual,
            totalTarget,
            totalActualNinku,
            totalTargetNinku,
            // 労務費（移動を含む実績 × 人工単価）。粗利の原価に使う
            laborCost: totalActual * (Number(hourlyWage) || 0),
            totalPredictedProfitLoss: isUnknown ? null : totalPredictedProfitLoss - subcontractorCost - travelCost,
            subcontractorCost
        };
    }, [activeProject, hourlyWage]);

    const displayProjects = useMemo(() => {
        let list = [...allProjectsSummary]; // すべてのステータスを表示
        
        // 現場向けの共通項目（社内業務や有給など）はホームの工事一覧から除外する
        const excludedNames = ["【会社】社内業務・雑務", "【会社】有給", "有給", "【有給】"];
        list = list.filter(p => {
            const name = p.siteName || '';
            return !excludedNames.includes(name);
        });

        // 検索フィルタリング
        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase();
            list = list.filter(p => 
                (p.siteName || '').toLowerCase().includes(query)
            );
        }

        // order順（昇順）でソート。同値またはnullの場合は id順（新しい順）
        list.sort((a, b) => {
            const orderA = a.order ?? 999999;
            const orderB = b.order ?? 999999;
            if (orderA !== orderB) {
                return orderA - orderB;
            }
            return b.id - a.id;
        });
        
        return list;
    }, [allProjectsSummary, searchQuery]);

    return {
        searchQuery,
        setSearchQuery,
        allProjectsSummary,
        workerSummaryData,
        summaryData,
        displayProjects
    };
}

