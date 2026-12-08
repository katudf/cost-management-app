export const calculateAge = (birthDateString: string | null | undefined): number | string => {
    if (!birthDateString) return '-';
    const birthDate = new Date(birthDateString);
    const today = new Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    const m = today.getMonth() - birthDate.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
        age--;
    }
    return age;
};

export const calculateTenure = (hireDateString: string | null | undefined, resignationDateString?: string | null | undefined): string => {
    if (!hireDateString) return '-';
    const hireDate = new Date(hireDateString);
    const endDate = resignationDateString ? new Date(resignationDateString) : new Date();
    
    let years = endDate.getFullYear() - hireDate.getFullYear();
    let months = endDate.getMonth() - hireDate.getMonth();
    
    if (months < 0 || (months === 0 && endDate.getDate() < hireDate.getDate())) {
        years--;
        months += 12;
    }
    
    // 日単位の調整
    if (endDate.getDate() < hireDate.getDate()) {
        months--;
        if (months < 0) {
            years--;
            months = 11;
        }
    }

    if (years === 0) return `${months}ヶ月`;
    if (months === 0) return `${years}年`;
    return `${years}年${months}ヶ月`;
};

// === 日付ヘルパー関数 (AssignmentChartTab / ScheduleViewApp 共通) ===

export const toDateStr = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

export const addDays = (d: Date | string | number, n: number): Date => {
    const r = new Date(d);
    r.setDate(r.getDate() + n);
    return r;
};

export const getDayOfWeek = (d: Date): string => {
    return ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
};

export const getMonday = (d: Date | string | number): Date => {
    const date = new Date(d);
    const day = date.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    date.setDate(date.getDate() + diff);
    return date;
};

/**
 * その日を含む週の月曜日を 'YYYY-MM-DD'（ローカル日付）で返す。
 * 'YYYY-MM-DD' の文字列はローカルの 0 時として読む（new Date('YYYY-MM-DD') は UTC の 0 時になるため）。
 * toISOString() は UTC に変換するので、日本時間の 0〜9 時に使うと前日になる。週の起点には必ずこれを使う。
 */
export const mondayStrOf = (value: Date | string = new Date()): string => {
    const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(`${value}T00:00:00`)
        : new Date(value);
    return toDateStr(getMonday(date));
};

export interface DateColumn {
    date: Date;
    dateStr: string;
    day: number;
    month: number;
    dow: number;
    dowLabel: string;
    isWeekend: boolean;
    weekIdx: number;
    label: string; // 表示用 M/D
}

export interface WeekGroup {
    label: string;
    days: DateColumn[];
}

// 配置表・工程表共通の日付列生成（startDate から totalDays 分の連続した日付配列）
export const buildDateColumns = (startDate: Date | string | number, totalDays: number): DateColumn[] => {
    const cols: DateColumn[] = [];
    for (let i = 0; i < totalDays; i++) {
        const d = addDays(startDate, i);
        const dow = d.getDay();
        cols.push({
            date: d,
            dateStr: toDateStr(d),
            day: d.getDate(),
            month: d.getMonth() + 1,
            dow,
            dowLabel: getDayOfWeek(d),
            isWeekend: dow === 0 || dow === 6,
            weekIdx: Math.floor(i / 7),
            label: `${d.getMonth() + 1}/${d.getDate()}`
        });
    }
    return cols;
};

// dateColumns を7日単位の週グループに分割（各グループの label は先頭日の M/D）
export const buildWeekGroups = (dateColumns: DateColumn[]): WeekGroup[] => {
    const groups: WeekGroup[] = [];
    for (let i = 0; i < dateColumns.length; i += 7) {
        const days = dateColumns.slice(i, i + 7);
        groups.push({ label: days[0].label, days });
    }
    return groups;
};
