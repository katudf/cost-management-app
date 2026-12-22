import { describe, it, expect } from 'vitest';
import { formatProfitLoss, calculateProjectsSummary, summarizeForemanProgress } from './projectUtils';

describe('formatProfitLoss', () => {
  // ProjectCompactView/ProjectListViewに同じフォーマット関数がべた書きされていたための一本化（§9.21）。
  it('正の値には+と¥を付けて3桁区切りにする', () => {
    expect(formatProfitLoss(12345)).toBe('+¥12,345');
  });

  it('負の値には-を付け、絶対値を表示する', () => {
    expect(formatProfitLoss(-6789)).toBe('-¥6,789');
  });

  it('0は+¥0になる', () => {
    expect(formatProfitLoss(0)).toBe('+¥0');
  });

  it('小数は四捨五入する', () => {
    expect(formatProfitLoss(1234.6)).toBe('+¥1,235');
    expect(formatProfitLoss(-1234.6)).toBe('-¥1,235');
  });

  it('null/undefined は「未集計」（明細を読み込んでいない現場）', () => {
    expect(formatProfitLoss(null)).toBe('未集計');
    expect(formatProfitLoss(undefined)).toBe('未集計');
  });

  it('非数値は0として扱う', () => {
    expect(formatProfitLoss('abc')).toBe('+¥0');
  });
});

describe('calculateProjectsSummary', () => {
  it('明細を読み込んでいない現場（_isLoaded: false）は予測損益を null にする', () => {
    const [p] = calculateProjectsSummary([{ id: 1, status: '完了', masterData: [], records: [], progressData: {}, subcontractors: [], _isLoaded: false }], 3000);
    expect(p.predictedProfitLoss).toBeNull();
  });

  it('読み込み済みの現場は数値で返す', () => {
    const [p] = calculateProjectsSummary([{
      id: 1, status: '施工中', _isLoaded: true, subcontractors: [],
      masterData: [{ id: 10, target: 10 }], records: [{ taskId: 10, hours: 5 }], progressData: { 10: 50 },
    }], 1000);
    expect(p.predictedProfitLoss).toBe(0);
  });

  // 完了した現場は明細を読まず、DB の集計（get_project_cost_summaries）で損益を出す（docs/roadmap.md P2-1）
  const detail = {
    id: 1, status: '完了', _isLoaded: true,
    masterData: [{ id: 10, target: 100 }, { id: 11, target: 50 }],
    records: [{ taskId: 10, hours: 40.5 }, { taskId: 10, hours: 30 }, { taskId: 11, hours: 60 }, { taskId: 99, hours: 5 }],
    progressData: { 10: 100, 11: 80 },  // 完了なので 11 も 100% とみなす
    departures: [{ travel_hours: 1.5 }],
    subcontractors: [{ worker_count: 2, unit_price: 20000 }],
    subcontractContracts: [{ type: '請負', contract_amount: 50000 }],
  };
  const costSummary = {
    items: [{ target: 100, actual: 70.5, progress: 100 }, { target: 50, actual: 60, progress: 80 }],
    subcontractorCost: 90000, travelHours: 1.5,
  };
  const unloaded = { id: 1, status: '完了', _isLoaded: false, masterData: [], records: [], progressData: {}, subcontractors: [] };

  it('DB の集計から出した値は、明細を読み込んだときと同じになる', () => {
    const [a] = calculateProjectsSummary([detail], 3500);
    const [b] = calculateProjectsSummary([{ ...unloaded, costSummary }], 3500);
    for (const key of ['totalActual', 'totalTarget', 'overallProgress', 'predictedProfitLoss']) {
      expect(b[key], key).toBeCloseTo(a[key], 6);
    }
    expect(b.predictedProfitLoss).toBeCloseTo((29.5 + (50 - 60)) * 3500 - 90000 - 5250, 6);
  });

  it('完了した現場は進捗が 0% のままでも 100% とみなし、目標 − 実績 で損益を出す', () => {
    const done = { ...detail, progressData: {}, departures: [], subcontractors: [], subcontractContracts: [] };
    const [a, b] = calculateProjectsSummary([done, { ...done, status: '施工中' }], 1000);
    expect(a).toMatchObject({ overallProgress: 100, predictedProfitLoss: (29.5 - 10) * 1000 });
    expect(b).toMatchObject({ overallProgress: 0, predictedProfitLoss: 0 });
  });

  it('完了した現場に日報も協力業者費も無ければ、進捗が入っていても「未集計」（目標がまるごと黒字に見えないように）', () => {
    const empty = { ...detail, records: [], departures: [], subcontractors: [], subcontractContracts: [] };
    const [a, b, c] = calculateProjectsSummary([
      empty,
      { ...unloaded, costSummary: { items: [{ target: 100, actual: 0, progress: 100 }], subcontractorCost: 0, travelHours: 0 } },
      { ...empty, subcontractors: [{ worker_count: 2, unit_price: 20000 }] },
    ], 1000);
    expect(a).toMatchObject({ predictedProfitLoss: null, overallProgress: 100 });
    expect(b).toMatchObject({ predictedProfitLoss: null, overallProgress: 100 });
    expect(c.predictedProfitLoss).toBe(-40000); // 協力業者費だけがある現場は、その費用だけを出す（目標は黒字に入れない）
  });

  it('完了した現場では、日報の無い工種の目標を黒字に入れない', () => {
    const partial = { ...detail, records: [{ taskId: 10, hours: 90 }], departures: [], subcontractors: [], subcontractContracts: [] };
    const [p] = calculateProjectsSummary([partial], 1000);
    expect(p).toMatchObject({ predictedProfitLoss: 10 * 1000, overallProgress: 100, totalTarget: 150 });
  });

  it('移動（早出）の労務費だけがある完了現場は、未集計にせず費用を出す', () => {
    const [a, b] = calculateProjectsSummary([
      { ...detail, records: [], subcontractors: [], subcontractContracts: [] },
      { ...unloaded, costSummary: { items: [], subcontractorCost: 0, travelHours: 1.5 } },
    ], 1000);
    expect(a.predictedProfitLoss).toBe(-1500);
    expect(b.predictedProfitLoss).toBe(-1500);
  });

  it('工種も原価も無い現場の集計は「未集計」のまま。完了なら進捗は100%', () => {
    const [p] = calculateProjectsSummary([{ ...unloaded, costSummary: { items: [], subcontractorCost: 0, travelHours: 0 } }], 3500);
    expect(p.predictedProfitLoss).toBeNull();
    expect(p.overallProgress).toBe(100);
  });

  it('工種が無くても協力業者費があれば損益に出す', () => {
    const [p] = calculateProjectsSummary([{ ...unloaded, costSummary: { items: [], subcontractorCost: 90000, travelHours: 0 } }], 3500);
    expect(p.predictedProfitLoss).toBe(-90000);
    expect(p.overallProgress).toBe(100);
  });
});

describe('summarizeForemanProgress（職長向け。金額は出さない）', () => {
  it('進捗より工数を使っていれば、工数差異はマイナスになる', () => {
    expect(summarizeForemanProgress([{ target: 75, actual: 45, progress: 40 }])).toEqual({
      totalTarget: 75, totalActual: 45, overallProgress: 40, variance: -20, remainingNinku: 4,
    });
  });

  it('目標を超えた現場は、残り人工がマイナスになる', () => {
    const r = summarizeForemanProgress([{ target: 75, actual: 90, progress: 100 }]);
    expect(r.remainingNinku).toBe(-2);
    expect(r.variance).toBe(-20);
  });

  it('目標工数が無い現場は比べられないので null', () => {
    const r = summarizeForemanProgress([{ target: 0, actual: 8, progress: 50 }]);
    expect(r.variance).toBeNull();
    expect(r.remainingNinku).toBeNull();
  });
});
