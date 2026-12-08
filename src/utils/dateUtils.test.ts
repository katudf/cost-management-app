import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  calculateAge,
  calculateTenure,
  toDateStr,
  addDays,
  getDayOfWeek,
  getMonday,
  buildDateColumns,
  buildWeekGroups,
  mondayStrOf,
} from './dateUtils';

describe('dateUtils', () => {
  beforeEach(() => {
    // テストでの基準現在時刻を「2026-05-27」に固定する
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-27T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('calculateAge', () => {
    it('生年月日がnullまたは空の場合はハイフンを返すこと', () => {
      expect(calculateAge(null)).toBe('-');
      expect(calculateAge(undefined)).toBe('-');
      expect(calculateAge('')).toBe('-');
    });

    it('誕生日を過ぎている場合の年齢を正しく計算すること', () => {
      // 1990-05-20 生まれ（2026-05-27時点では誕生日を過ぎているので36歳）
      expect(calculateAge('1990-05-20')).toBe(36);
    });

    it('誕生日を迎えていない場合の年齢を正しく計算すること', () => {
      // 1990-06-01 生まれ（2026-05-27時点ではまだ誕生日を迎えていないので35歳）
      expect(calculateAge('1990-06-01')).toBe(35);
    });
  });

  describe('calculateTenure', () => {
    it('入社日がnullまたは空の場合はハイフンを返すこと', () => {
      expect(calculateTenure(null)).toBe('-');
      expect(calculateTenure('')).toBe('-');
    });

    it('勤続年数・月数を正しく計算すること', () => {
      // 入社日: 2024-03-27、現在: 2026-05-27（ちょうど2年2ヶ月）
      expect(calculateTenure('2024-03-27')).toBe('2年2ヶ月');
    });

    it('1年未満の場合にヶ月のみで表記すること', () => {
      // 入社日: 2025-10-27、現在: 2026-05-27（7ヶ月）
      expect(calculateTenure('2025-10-27')).toBe('7ヶ月');
    });

    it('ちょうど整数の年の場合にヶ月を表示しないこと', () => {
      // 入社日: 2024-05-27、現在: 2026-05-27（ちょうど2年）
      expect(calculateTenure('2024-05-27')).toBe('2年');
    });

    it('退職日（resignationDate）が指定されている場合に、退職日基準で計算すること', () => {
      // 入社日: 2020-04-01, 退職日: 2023-08-15
      expect(calculateTenure('2020-04-01', '2023-08-15')).toBe('3年4ヶ月');
    });
  });

  describe('toDateStr', () => {
    it('Dateオブジェクトを YYYY-MM-DD 形式の文字列に変換すること', () => {
      const d = new Date('2026-05-27T00:00:00');
      expect(toDateStr(d)).toBe('2026-05-27');
    });
  });

  describe('addDays', () => {
    it('日付を正しく加算できること', () => {
      const d = new Date('2026-05-27T00:00:00');
      const result = addDays(d, 3);
      expect(toDateStr(result)).toBe('2026-05-30');
    });

    it('負の値を指定したときに減算できること', () => {
      const d = new Date('2026-05-27T00:00:00');
      const result = addDays(d, -7);
      expect(toDateStr(result)).toBe('2026-05-20');
    });
  });

  describe('getDayOfWeek', () => {
    it('曜日の日本語表記を正しく返すこと', () => {
      expect(getDayOfWeek(new Date('2026-05-27'))).toBe('水'); // 2026-05-27は水曜日
      expect(getDayOfWeek(new Date('2026-05-24'))).toBe('日'); // 2026-05-24は日曜日
    });
  });

  describe('getMonday', () => {
    it('指定された日付の週の月曜日を返すこと', () => {
      // 2026-05-27（水曜日）の週の月曜日は 2026-05-25
      const monday = getMonday(new Date('2026-05-27'));
      expect(toDateStr(monday)).toBe('2026-05-25');
    });

    it('日曜日を指定したときに、その週（前週月曜日）を返すこと', () => {
      // 2026-05-24（日曜日）の週の月曜日は 2026-05-18
      const monday = getMonday(new Date('2026-05-24'));
      expect(toDateStr(monday)).toBe('2026-05-18');
    });
  });

  describe('buildDateColumns', () => {
    it('startDateからtotalDays分の連続した日付列を生成すること', () => {
      // 2026-05-25（月）から7日分
      const cols = buildDateColumns(new Date('2026-05-25'), 7);
      expect(cols).toHaveLength(7);
      expect(cols[0].dateStr).toBe('2026-05-25');
      expect(cols[6].dateStr).toBe('2026-05-31');
    });

    it('各列にday/month/dow/dowLabel/isWeekend/weekIdxを正しく設定すること', () => {
      // 2026-05-25（月）〜05-31（日）
      const cols = buildDateColumns(new Date('2026-05-25'), 7);
      const [mon, , , , , sat, sun] = cols;

      expect(mon.day).toBe(25);
      expect(mon.month).toBe(5);
      expect(mon.dow).toBe(1);
      expect(mon.dowLabel).toBe('月');
      expect(mon.isWeekend).toBe(false);
      expect(mon.weekIdx).toBe(0);

      expect(sat.dow).toBe(6);
      expect(sat.isWeekend).toBe(true);

      expect(sun.dow).toBe(0);
      expect(sun.isWeekend).toBe(true);
    });

    it('7日を超えるとweekIdxが増えること', () => {
      // 2026-05-25（月）から14日分 → 2週目は weekIdx=1
      const cols = buildDateColumns(new Date('2026-05-25'), 14);
      expect(cols[6].weekIdx).toBe(0);
      expect(cols[7].weekIdx).toBe(1);
      expect(cols[13].weekIdx).toBe(1);
    });
  });

  describe('buildWeekGroups', () => {
    it('dateColumnsを7日単位のグループに分割すること', () => {
      const cols = buildDateColumns(new Date('2026-05-25'), 14);
      const groups = buildWeekGroups(cols);
      expect(groups).toHaveLength(2);
      expect(groups[0].days).toHaveLength(7);
      expect(groups[1].days).toHaveLength(7);
    });

    it('各グループのlabelが先頭日のM/Dであること', () => {
      const cols = buildDateColumns(new Date('2026-05-25'), 14);
      const groups = buildWeekGroups(cols);
      expect(groups[0].label).toBe('5/25');
      expect(groups[1].label).toBe('6/1');
    });

    it('7日未満の余りがある場合は最後のグループが短くなること', () => {
      const cols = buildDateColumns(new Date('2026-05-25'), 10);
      const groups = buildWeekGroups(cols);
      expect(groups).toHaveLength(2);
      expect(groups[0].days).toHaveLength(7);
      expect(groups[1].days).toHaveLength(3);
    });
  });
});

describe('mondayStrOf（週次出力の起点）', () => {
    it('日本時間の朝 9 時前でも、その週の月曜日（ローカル日付）を返す', () => {
        // 2026-12-08（火）08:30。以前は toISOString() で UTC になり「2026-12-06（日）」が起点になっていた
        expect(mondayStrOf(new Date(2026, 11, 8, 8, 30))).toBe('2026-12-07');
        expect(mondayStrOf(new Date(2026, 11, 7, 0, 5))).toBe('2026-12-07');
    });
    it('日曜日は前の月曜日にそろえる', () => {
        expect(mondayStrOf(new Date(2026, 11, 13, 23, 59))).toBe('2026-12-07');
    });
    it("'YYYY-MM-DD' の文字列はローカルの日付として扱う", () => {
        expect(mondayStrOf('2026-12-06')).toBe('2026-11-30');
        expect(mondayStrOf('2026-12-07')).toBe('2026-12-07');
        expect(mondayStrOf('2027-01-03')).toBe('2026-12-28');
    });
});
