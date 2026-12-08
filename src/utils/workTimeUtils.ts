/**
 * 作業時間計算ユーティリティ
 * 
 * 夏季/冬季の休憩時間ルールに基づき、開始・終了時刻から
 * 実労働時間・時間外労働時間・人工数を自動算出する。
 */

// ============================================================
// 定数: 時刻を分単位 (0:00 = 0, 8:00 = 480, etc.) で管理
// ============================================================

/**
 * 'HH:MM' を 0:00 からの分数に変換する。空文字や null は null。
 *
 * 'HH' だけ・時刻でない文字列も null にする。以前の実装はこれらで NaN を返し、
 * NaN は比較がすべて false になるため、重複判定などを無言ですり抜けていた。
 *
 * 時刻→分の変換はこのモジュールが唯一の持ち主。
 * `timeOverlapUtils.ts` にも同じ関数が生えていたので、ここに寄せた。
 */
export const toMinutes = (timeStr: string | null | undefined): number | null => {
    if (!timeStr) return null;
    const parts = timeStr.split(':');
    if (parts.length < 2) return null;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

/**
 * 時刻だけの開始・終了から「日をまたぐか」を推定する（終了が開始より前なら翌日）。
 * 開始と終了が同じとき・どちらかが無いときは日をまたがない（DB の早出計算と同じ扱い）。
 * 文字列の大小ではなく分で比べるので、"8:00" と "17:00" のようにゼロ埋めの無い値でも正しく判定する。
 */
export const inferOvernight = (startTime: string | null | undefined, endTime: string | null | undefined): boolean => {
    const start = toMinutes(startTime);
    const end = toMinutes(endTime);
    if (start === null || end === null) return false;
    return end < start;
};

export interface BreakRange {
    s: number;
    e: number;
}

export interface SeasonConfig {
    label: string;
    scheduledStart: number;
    scheduledEnd: number;
    breaks: BreakRange[];
    totalBreakMinutes: number;
    scheduledWorkHours: number;
}

const SEASON_CONFIGS: { summer: SeasonConfig; winter: SeasonConfig } = {
    summer: {
        label: '夏季',
        scheduledStart: toMinutes('08:00') as number,  // 480
        scheduledEnd: toMinutes('17:30') as number,    // 1050
        breaks: [
            { s: toMinutes('10:00') as number, e: toMinutes('10:30') as number },  // 30min
            { s: toMinutes('12:00') as number, e: toMinutes('13:00') as number },  // 60min
            { s: toMinutes('15:00') as number, e: toMinutes('15:30') as number },  // 30min
        ],
        totalBreakMinutes: 120,
        // 定時実労働時間: (17:30-8:00) - 120min = 9.5h - 2h = 7.5h
        scheduledWorkHours: 7.5,
    },
    winter: {
        label: '冬季',
        scheduledStart: toMinutes('08:00') as number,  // 480
        scheduledEnd: toMinutes('17:00') as number,    // 1020
        breaks: [
            { s: toMinutes('10:00') as number, e: toMinutes('10:15') as number },  // 15min
            { s: toMinutes('12:00') as number, e: toMinutes('13:00') as number },  // 60min
            { s: toMinutes('15:00') as number, e: toMinutes('15:15') as number },  // 15min
        ],
        totalBreakMinutes: 90,
        // 定時実労働時間: (17:00-8:00) - 90min = 9h - 1.5h = 7.5h
        scheduledWorkHours: 7.5,
    },
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

// ============================================================
// 季節の対象月（就業規則）
// ============================================================

export interface SeasonRule {
    /** この規則を適用する最初の日 "YYYY-MM-DD"。null は最初の規則（期限なし） */
    from: string | null;
    /** 冬季の月（1-12）。それ以外の月は夏季 */
    winterMonths: number[];
}

/**
 * 就業規則の季節区分。新しい規則を先頭に置く。
 * 規則が変わる前の日報を編集し直しても、当時の季節で計算されるように古い規則も残す。
 */
export const SEASON_RULES: SeasonRule[] = [
    { from: '2026-11-01', winterMonths: [12, 1, 2] },
    { from: null, winterMonths: [11, 12, 1, 2] },
];

/** "YYYY-MM-DD"（後ろに時刻が付いていてもよい）を年月日に分ける。タイムゾーンに依存しないよう文字列から読む */
const parseDateParts = (dateStr: string): { ymd: string; month: number } | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
    if (match) return { ymd: match[0], month: Number(match[2]) };
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const month = date.getMonth() + 1;
    return { ymd: `${date.getFullYear()}-${pad(month)}-${pad(date.getDate())}`, month };
};

const findSeasonRule = (ymd: string): SeasonRule =>
    SEASON_RULES.find(rule => rule.from === null || rule.from <= ymd) as SeasonRule;

const seasonOf = (rule: SeasonRule, month: number): SeasonConfig =>
    rule.winterMonths.includes(month) ? SEASON_CONFIGS.winter : SEASON_CONFIGS.summer;

// ============================================================
// getSeasonConfig: 日付から夏季/冬季の設定を取得
// ============================================================

/**
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {SeasonConfig} シーズン設定（日付が無い・読めないときは夏季）
 */
export const getSeasonConfig = (dateStr: string | null | undefined): SeasonConfig => {
    const parts = dateStr ? parseDateParts(dateStr) : null;
    if (!parts) return SEASON_CONFIGS.summer;
    return seasonOf(findSeasonRule(parts.ymd), parts.month);
};

/** その日の季節の標準の休憩の長さ（分）。休憩設定を保存していない日に使う */
export const getStandardBreakDurations = (dateStr: string | null | undefined): number[] =>
    getSeasonConfig(dateStr).breaks.map(brk => brk.e - brk.s);

/**
 * 保存済みの休憩の長さを、その日の季節に合わせて読み直す。
 *
 * 休憩の長さは日報を送るたびに保存される。就業規則が変わって季節が入れ替わった日
 * （2026年11月: 冬季 → 夏季）には、旧規則の季節の標準値がそのまま保存されている。
 * それを新しい季節の休憩時刻に当てると、夏季の終業 17:30 に冬季の短い休憩が混ざるので、
 * 「旧規則の季節の標準値と同じ値」は新しい季節の標準値に読み替える。
 * 読み替えるのは規則が切り替わった月（規則の from の年月）だけ。翌年以降の同じ月の値は、
 * 作業員が選んだ休憩（夏季でも 10時・15時に 15 分を選べる）なのでそのまま使う。
 * 配列でない・休憩の数が合わない値も標準値にする。
 */
export const resolveSavedBreakDurations = (
    saved: unknown,
    dateStr: string | null | undefined
): number[] => {
    const standard = getStandardBreakDurations(dateStr);
    if (!Array.isArray(saved) || saved.length !== standard.length) return standard;
    const durations = saved.map(value => Number(value));
    if (durations.some(value => !Number.isFinite(value))) return standard;
    const parts = dateStr ? parseDateParts(dateStr) : null;
    if (parts) {
        const currentRule = findSeasonRule(parts.ymd);
        const ruleIndex = SEASON_RULES.indexOf(currentRule);
        const previousRule = SEASON_RULES[ruleIndex + 1];
        const isSwitchMonth = !!currentRule.from && currentRule.from.slice(0, 7) === parts.ymd.slice(0, 7);
        if (previousRule && isSwitchMonth) {
            const previousSeason = seasonOf(previousRule, parts.month);
            if (previousSeason !== getSeasonConfig(dateStr)) {
                const previousStandard = previousSeason.breaks.map(brk => brk.e - brk.s);
                if (previousStandard.every((value, i) => value === durations[i])) return standard;
            }
        }
    }
    return durations;
};

/** 休憩の呼び名（作業員画面の休憩設定と同じ順: 10時・昼・15時） */
const BREAK_NOTE_LABELS = ['10時', '昼', '15時'];

/**
 * 日報出力の備考欄に出す休憩変更の文言。標準と違う休憩だけを、実際に取った分数で出す。
 * 例: 「休憩変更：10時なし・昼30分」。休憩設定が無い日・標準どおりの日は空文字。
 * 保存値は resolveSavedBreakDurations で季節の切り替えを読み替えてから比べる（作業員画面の「変更あり」と同じ判定）。
 *
 * timeRanges（その日の作業の開始・終了時刻）を渡すと、時間に効いた変更だけを出す。
 * 休憩を短くすると、休憩時刻の後ろ側（開始 + 取った分数 〜 標準の終わり）が働いた時間になる（calculateWorkHours と同じ）。
 * その時間帯と重なる作業が無ければ、変更しても時間は変わらないので出さない（時刻の無い記録だけの日も出さない）。
 */
export const formatBreakChangeNote = (
    saved: unknown,
    dateStr: string | null | undefined,
    timeRanges?: Array<{ start_time?: string | null; end_time?: string | null }>
): string => {
    if (saved === null || saved === undefined) return '';
    const config = getSeasonConfig(dateStr);
    const standard = getStandardBreakDurations(dateStr);
    const durations = resolveSavedBreakDurations(saved, dateStr);
    // 作業の時間帯（分）。日をまたぐ作業は終了に 24 時間を足し、翌日側の休憩とも比べる
    const ranges = (timeRanges || [])
        .map(r => {
            const s = toMinutes(r.start_time);
            const e = toMinutes(r.end_time);
            if (s === null || e === null) return null;
            const end = inferOvernight(r.start_time, r.end_time) ? e + 1440 : e;
            return end > s ? { s, e: end } : null;
        })
        .filter((r): r is { s: number; e: number } => r !== null);
    const affectsHours = (index: number, minutes: number): boolean => {
        if (!timeRanges) return true;
        const brk = config.breaks[index];
        if (!brk) return true;
        const from = brk.s + Math.max(0, Math.min(brk.e - brk.s, minutes));
        return ranges.some(r => overlapMinutes(r.s, r.e, from, brk.e) > 0
            || overlapMinutes(r.s, r.e, from + 1440, brk.e + 1440) > 0);
    };
    const parts = durations
        .map((minutes, i) => {
            if (minutes === standard[i]) return null;
            if (!affectsHours(i, minutes)) return null;
            const label = BREAK_NOTE_LABELS[i] ?? `休憩${i + 1}`;
            return minutes <= 0 ? `${label}なし` : `${label}${minutes}分`;
        })
        .filter((part): part is string => part !== null);
    return parts.length > 0 ? `休憩変更：${parts.join('・')}` : '';
};

// ============================================================
// 重複計算ヘルパー (2つの時間範囲の重なり)
// ============================================================

const overlapMinutes = (aStart: number, aEnd: number, bStart: number, bEnd: number): number => {
    const start = Math.max(aStart, bStart);
    const end = Math.min(aEnd, bEnd);
    return Math.max(0, end - start);
};

// ============================================================
// calculateWorkHours: メイン計算関数
// ============================================================

export interface WorkHoursResult {
    grossMinutes: number;
    breakMinutes: number;
    netWorkHours: number;
    /** 時間外の合計（早出 + 残業） */
    overtimeHours: number;
    /** 承認不要の早出。適用開始日以降は、現場の作業開始可能時刻から 08:00 までの分だけ */
    earlyOvertimeHours: number;
    /** 承認が要る早出（08:00 より前のうち、承認不要に入らなかった分）。lateOvertimeHours に含まれる */
    earlyUnapprovedHours: number;
    /** 承認が要る時間外（時間外 − 承認不要の早出）。終業後の残業と、承認が要る早出の合計 */
    lateOvertimeHours: number;
    regularHours: number;
}

/**
 * 早出の新しいルール（docs/specs/early-overtime-travel.md）の条件。
 * DB のトリガー `_calc_early_split` と同じ計算にする。
 */
export interface EarlyRuleOptions {
    /** その日付に新しいルールを使うか（適用開始日以降か） */
    active: boolean;
    /** 現場の作業開始可能時刻 "HH:MM"。無ければ 08:00 より前はすべて承認が要る */
    allowedStart?: string | null;
}

/** 適用開始日（"YYYY-MM-DD"。null は未設定）以降の日付か */
export const isEarlyRuleActive = (
    dateStr: string | null | undefined,
    ruleStartDate: string | null | undefined
): boolean => {
    if (!dateStr || !ruleStartDate) return false;
    return dateStr.slice(0, 10) >= ruleStartDate.slice(0, 10);
};

const ZERO_RESULT: WorkHoursResult = {
    grossMinutes: 0,
    breakMinutes: 0,
    netWorkHours: 0,
    overtimeHours: 0,
    earlyOvertimeHours: 0,
    earlyUnapprovedHours: 0,
    lateOvertimeHours: 0,
    regularHours: 0,
};

/**
 * @param {string} startTime - "HH:MM"
 * @param {string} endTime   - "HH:MM"
 * @param {string} dateStr   - "YYYY-MM-DD"
 * @param {boolean} isOvernight - 翌日（日跨ぎ）フラグ
 * @param {number[]} breakDurations - 日別の休憩の長さ（分）
 * @param {EarlyRuleOptions} earlyRule - 早出の新しいルール。省略または active=false なら 08:00 より前はすべて承認不要
 * @returns {WorkHoursResult}
 */
export const calculateWorkHours = (
    startTime: string | null | undefined,
    endTime: string | null | undefined,
    dateStr: string | null | undefined,
    isOvernight = false,
    breakDurations?: number[],
    earlyRule?: EarlyRuleOptions
): WorkHoursResult => {
    const startMin = toMinutes(startTime);
    let endMin = toMinutes(endTime);

    if (startMin === null || endMin === null) {
        return { ...ZERO_RESULT };
    }

    if (isOvernight) {
        endMin += 1440; // 24時間を追加
    }

    if (endMin <= startMin) {
        return { ...ZERO_RESULT };
    }

    const config = getSeasonConfig(dateStr);
    const grossMinutes = endMin - startMin;

    // 日別設定があれば標準休憩の長さだけを調整する（休憩時刻は移動しない）。
    const breaks = breakDurations
        ? config.breaks.map((brk, index) => ({
            s: brk.s,
            e: brk.s + Math.min(brk.e - brk.s, Math.max(0, Number(breakDurations[index] ?? (brk.e - brk.s)))),
        }))
        : config.breaks;

    // 作業時間帯と重複する休憩時間を計算
    let breakMinutes = 0;
    breaks.forEach(brk => {
        // 通常の休憩時間との重複
        breakMinutes += overlapMinutes(startMin, endMin, brk.s, brk.e);
        
        // 翌日（+1440分）の休憩時間とも重複チェック
        if (isOvernight) {
            breakMinutes += overlapMinutes(startMin, endMin, brk.s + 1440, brk.e + 1440);
        }
    });

    const netWorkMinutes = grossMinutes - breakMinutes;
    const netWorkHours = netWorkMinutes / 60;

    // 時間外 (早出 + 残業) の算出
    // 早出: 定時開始前に働いた時間（休憩重複を除く）
    let earlyOvertimeMinutes = 0;
    if (startMin < config.scheduledStart) {
        const earlyEnd = Math.min(endMin, config.scheduledStart);
        let earlyGross = earlyEnd - startMin;
        // 早出時間帯の休憩重複を控除
        breaks.forEach(brk => {
            earlyGross -= overlapMinutes(startMin, earlyEnd, brk.s, brk.e);
        });
        earlyOvertimeMinutes = Math.max(0, earlyGross);
    }

    // 残業: 定時終了後に働いた時間（休憩重複を除く）
    let lateOvertimeMinutes = 0;
    // (通常 + 翌日の定時終了以降も残業とする）
    if (endMin > config.scheduledEnd) {
        const lateStart = Math.max(startMin, config.scheduledEnd);
        let lateGross = endMin - lateStart;
        // 残業時間帯の休憩重複を控除
        breaks.forEach(brk => {
            lateGross -= overlapMinutes(lateStart, endMin, brk.s, brk.e);
            if (isOvernight) {
               lateGross -= overlapMinutes(lateStart, endMin, brk.s + 1440, brk.e + 1440);
            }
        });
        lateOvertimeMinutes = Math.max(0, lateGross);
    }

    const overtimeMinutes = earlyOvertimeMinutes + lateOvertimeMinutes;
    const overtimeHours = overtimeMinutes / 60;
    const regularHours = Math.max(0, netWorkHours - overtimeHours);
    // 合計と内訳が丸めでずれないよう、残業は「丸めた合計 − 丸めた早出」で出す
    const roundedOvertime = round2(overtimeHours);
    // 08:00 より前の分（DB の _calc_early_overtime_hours と同じく時間外の合計を超えない）
    const roundedBefore8 = Math.min(roundedOvertime, round2(earlyOvertimeMinutes / 60));

    // 早出の新しいルール: 作業開始可能時刻から 08:00 までだけが承認不要（DB の _calc_early_split と同じ）
    let roundedEarly = roundedBefore8;
    if (earlyRule?.active && roundedBefore8 > 0) {
        const allowedMin = toMinutes(earlyRule.allowedStart);
        if (allowedMin === null) {
            roundedEarly = 0;
        } else {
            const from = Math.max(startMin, allowedMin);
            const okHours = round2(Math.max(0, Math.min(endMin, config.scheduledStart) - from) / 60);
            roundedEarly = Math.min(roundedBefore8, okHours);
        }
    }

    return {
        grossMinutes,
        breakMinutes,
        netWorkHours: round2(netWorkHours),
        overtimeHours: roundedOvertime,
        earlyOvertimeHours: roundedEarly,
        earlyUnapprovedHours: round2(roundedBefore8 - roundedEarly),
        lateOvertimeHours: round2(roundedOvertime - roundedEarly),
        regularHours: round2(regularHours),
    };
};

// ============================================================
// 遠方の現場の出発時間（会社を出た時刻）
// ============================================================

/** "HH:MM" を分から作る（0〜1439 に収める） */
export const minutesToTime = (minutes: number): string => {
    const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** 出発の目安の刻み（分）。作業員画面の時刻は 15 分刻みで選ぶので、目安も 15 分単位に切り下げる */
export const DEPARTURE_TARGET_STEP = 15;

/**
 * 出発の目安（分）= （作業開始可能時刻、なければ 08:00）− 片道の移動時間 を 15 分単位に切り下げた値。
 * 例: 08:00 − 95 分 = 06:25 → 06:15。DB の `_refresh_worker_departure` と同じ。
 */
const departureTargetMinutes = (travel: number, allowedStart?: string | null): number => {
    const base = toMinutes(allowedStart) ?? (toMinutes('08:00') as number);
    return Math.floor((base - travel) / DEPARTURE_TARGET_STEP) * DEPARTURE_TARGET_STEP;
};

/**
 * 出発の目安 "HH:MM"（15 分単位に切り下げ）。移動時間が無い（遠方でない）現場は null。
 */
export const getDepartureTarget = (
    travelMinutes: number | string | null | undefined,
    allowedStart?: string | null
): string | null => {
    const travel = Number(travelMinutes);
    if (travelMinutes == null || travelMinutes === '' || !Number.isFinite(travel) || travel <= 0) return null;
    return minutesToTime(departureTargetMinutes(travel, allowedStart));
};

/**
 * 早出の承認の基準にする出発時刻（分）。工事基本設定の「実際の出発時間」が入っていればそれ、
 * なければ出発の目安。遠方でない現場は null。DB の `_refresh_worker_departure` と同じ。
 */
const departureStandardMinutes = (
    travelMinutes: number | string | null | undefined,
    allowedStart?: string | null,
    actualDeparture?: string | null
): number | null => {
    if (getDepartureTarget(travelMinutes, allowedStart) === null) return null;
    const actual = toMinutes(actualDeparture);
    return actual ?? departureTargetMinutes(Number(travelMinutes), allowedStart);
};

/**
 * 早出の承認の基準にする出発時刻 "HH:MM"（実際の出発時間、なければ目安）。遠方でない現場は null。
 */
export const getDepartureStandard = (
    travelMinutes: number | string | null | undefined,
    allowedStart?: string | null,
    actualDeparture?: string | null
): string | null => {
    const m = departureStandardMinutes(travelMinutes, allowedStart, actualDeparture);
    return m === null ? null : minutesToTime(m);
};

export interface DepartureHoursResult {
    /** 出発から現場①での作業開始までの時間（休憩を除く）。労働時間・人工・原価「移動（早出）」に入れる */
    travelHours: number;
    /** そのうち 08:00 より前で、承認不要の分 */
    earlyOkHours: number;
    /** そのうち 08:00 より前で、出発の目安より早い分（承認が要る） */
    earlyUnapprovedHours: number;
}

/**
 * 出発時間から移動と早出の時間を求める。DB の `_refresh_worker_departure` と同じ計算。
 * 画面の表示用で、保存値は DB が決める。
 *
 * @param departure     会社を出た時刻 "HH:MM"
 * @param firstStart    現場①での最初の作業開始 "HH:MM"
 * @param dateStr       "YYYY-MM-DD"
 * @param travelMinutes 現場の片道の移動時間（分）。無ければ 08:00 より前はすべて承認が要る
 * @param allowedStart  現場の作業開始可能時刻 "HH:MM"
 * @param breakDurations 日別の休憩の長さ（分）
 * @param ruleActive    適用開始日以降か（以前なら承認が要る分は 0）
 * @param actualDeparture 工事基本設定の実際の出発時間 "HH:MM"。あれば目安の代わりに承認の基準にする
 */
export const calculateDepartureHours = (
    departure: string | null | undefined,
    firstStart: string | null | undefined,
    dateStr: string | null | undefined,
    travelMinutes: number | string | null | undefined,
    allowedStart: string | null | undefined,
    breakDurations: number[] | undefined,
    ruleActive: boolean,
    actualDeparture?: string | null
): DepartureHoursResult => {
    const zero = { travelHours: 0, earlyOkHours: 0, earlyUnapprovedHours: 0 };
    const dep = toMinutes(departure);
    const first = toMinutes(firstStart);
    if (dep === null || first === null || first <= dep) return zero;

    const config = getSeasonConfig(dateStr);
    let breakMinutes = 0;
    config.breaks.forEach((brk, index) => {
        const length = Math.min(brk.e - brk.s, Math.max(0, Number(breakDurations?.[index] ?? (brk.e - brk.s))));
        breakMinutes += overlapMinutes(dep, first, brk.s, brk.s + length);
    });
    const travelHours = round2((first - dep - breakMinutes) / 60);

    const earlyEnd = Math.min(first, config.scheduledStart);
    if (dep >= earlyEnd) return { travelHours, earlyOkHours: 0, earlyUnapprovedHours: 0 };
    const early = round2((earlyEnd - dep) / 60);

    let unapproved = 0;
    if (ruleActive) {
        const standard = departureStandardMinutes(travelMinutes, allowedStart, actualDeparture);
        if (standard === null) {
            unapproved = early;
        } else {
            unapproved = round2(Math.max(0, Math.min(standard, earlyEnd) - dep) / 60);
        }
    }
    return { travelHours, earlyOkHours: round2(early - unapproved), earlyUnapprovedHours: unapproved };
};

// ============================================================
// splitRecordOvertime: 保存済み日報の時間外を 早出 / 残業 に分ける
// ============================================================

export interface OvertimeSplit {
    /** 時間外の合計 */
    total: number;
    /** 承認不要の早出 */
    early: number;
    /** 承認が要る時間外（承認が要る早出を含む） */
    late: number;
    /** late のうち、承認が要る早出 */
    earlyUnapproved: number;
}

/**
 * TaskRecords の行（overtime_hours = 時間外の合計、early_overtime_hours = うち承認不要の早出、
 * early_unapproved_hours = うち承認が要る早出）から内訳を出す。
 * 早出の列が無い・空の行（管理者が時間数だけで入力した行など）は、すべて承認が要る時間外として扱う。
 */
export const splitRecordOvertime = (
    record: {
        overtime_hours?: number | string | null;
        early_overtime_hours?: number | string | null;
        early_unapproved_hours?: number | string | null;
    } | null | undefined
): OvertimeSplit => {
    const total = Math.max(0, Number(record?.overtime_hours) || 0);
    const early = Math.min(total, Math.max(0, Number(record?.early_overtime_hours) || 0));
    const late = round2(total - early);
    const earlyUnapproved = Math.min(late, Math.max(0, Number(record?.early_unapproved_hours) || 0));
    return { total, early, late, earlyUnapproved };
};

// ============================================================
// calculateNinku: 人工数の算出
// ============================================================

/**
 * @param {number} totalWorkHours - その現場の合計実労働時間
 * @param {string} dateStr - "YYYY-MM-DD"
 * @returns {number} 人工数 (小数第1位)
 */
export const calculateNinku = (totalWorkHours: number, dateStr: string | null | undefined): number =>
    roundNinku(calculateNinkuExact(totalWorkHours, dateStr));

/**
 * 丸める前の人工数。複数の日報を合算するときはこちらで足してから最後に roundNinku で丸める
 * （1件ずつ 0.1 単位に丸めてから足すと、0.33 人工 × 3 件が 0.9 人工になるなど合計がずれるため）。
 */
export const calculateNinkuExact = (totalWorkHours: number, dateStr: string | null | undefined): number => {
    const config = getSeasonConfig(dateStr);
    if (config.scheduledWorkHours <= 0) return 0;
    return totalWorkHours / config.scheduledWorkHours;
};

/** 人工数を表示用に小数第1位へ丸める */
export const roundNinku = (ninku: number): number => Math.round(ninku * 10) / 10;

// ============================================================
// formatTimeDisplay: 時刻の表示用フォーマット
// ============================================================

export const formatTimeDisplay = (timeStr: string | null | undefined): string => {
    if (!timeStr) return '';
    // "HH:MM:SS" → "HH:MM" or "HH:MM" → "HH:MM"
    return timeStr.substring(0, 5);
};
