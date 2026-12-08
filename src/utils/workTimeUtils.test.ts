import { describe, it, expect } from 'vitest';
import {
  getSeasonConfig,
  calculateWorkHours,
  calculateNinku,
  calculateNinkuExact,
  roundNinku,
  formatTimeDisplay,
  splitRecordOvertime,
  getStandardBreakDurations,
  resolveSavedBreakDurations,
  formatBreakChangeNote,
  inferOvernight,
} from './workTimeUtils';

describe('inferOvernight', () => {
  it('終了が開始より前なら日をまたぐ', () => {
    expect(inferOvernight('22:00', '06:00')).toBe(true);
    expect(inferOvernight('08:00:00', '07:59:00')).toBe(true);
  });
  it('通常の時間帯・開始と終了が同じ・片方が無いときは日をまたがない', () => {
    expect(inferOvernight('08:00', '17:00')).toBe(false);
    expect(inferOvernight('08:00', '08:00')).toBe(false);
    expect(inferOvernight('08:00', '')).toBe(false);
    expect(inferOvernight(null, '06:00')).toBe(false);
  });
  it('ゼロ埋めの無い時刻でも分で比べる', () => {
    expect(inferOvernight('8:00', '17:00')).toBe(false);
  });
});

describe('workTimeUtils', () => {
  describe('getSeasonConfig', () => {
    it('夏季（3月〜11月）の設定を正しく取得できること', () => {
      // 8月は夏季
      const config = getSeasonConfig('2026-08-15');
      expect(config.label).toBe('夏季');
      expect(config.scheduledWorkHours).toBe(7.5);
      expect(config.totalBreakMinutes).toBe(120);
    });

    it('冬季（12月〜2月）の設定を正しく取得できること', () => {
      // 12月は冬季
      const config = getSeasonConfig('2026-12-15');
      expect(config.label).toBe('冬季');
      expect(config.scheduledWorkHours).toBe(7.5);
      expect(config.totalBreakMinutes).toBe(90);
    });

    it('季節の境目: 11月は夏季、12月〜2月は冬季、3月は夏季であること', () => {
      expect(getSeasonConfig('2026-10-31').label).toBe('夏季');
      expect(getSeasonConfig('2026-11-01').label).toBe('夏季');
      expect(getSeasonConfig('2026-11-30').label).toBe('夏季');
      expect(getSeasonConfig('2026-12-01').label).toBe('冬季');
      expect(getSeasonConfig('2027-01-15').label).toBe('冬季');
      expect(getSeasonConfig('2027-02-28').label).toBe('冬季');
      expect(getSeasonConfig('2027-03-01').label).toBe('夏季');
    });

    it('就業規則の変更（2026-11-01）より前の11月は冬季のままであること', () => {
      expect(getSeasonConfig('2025-11-15').label).toBe('冬季');
      expect(getSeasonConfig('2025-10-31').label).toBe('夏季');
      expect(getSeasonConfig('2026-02-28').label).toBe('冬季');
      expect(getSeasonConfig('2026-03-01').label).toBe('夏季');
    });

    it('時刻付きの日付も日付の部分だけで判定すること（タイムゾーンに依存しない）', () => {
      expect(getSeasonConfig('2026-12-01T00:00:00').label).toBe('冬季');
      expect(getSeasonConfig('2026-12-01T23:59:59+09:00').label).toBe('冬季');
      expect(getSeasonConfig('2027-03-01T00:00:00Z').label).toBe('夏季');
    });

    it('日付が読めない場合はデフォルト（夏季）を返すこと', () => {
      expect(getSeasonConfig('not-a-date').label).toBe('夏季');
    });

    it('日付が未指定の場合はデフォルト（夏季）を返すこと', () => {
      const config = getSeasonConfig(null);
      expect(config.label).toBe('夏季');
    });
  });

  describe('resolveSavedBreakDurations', () => {
    it('保存が無い・形が合わない値は、その日の季節の標準値にすること', () => {
      expect(getStandardBreakDurations('2026-11-16')).toEqual([30, 60, 30]);
      expect(getStandardBreakDurations('2026-12-16')).toEqual([15, 60, 15]);
      expect(resolveSavedBreakDurations(null, '2026-11-16')).toEqual([30, 60, 30]);
      expect(resolveSavedBreakDurations([30, 60], '2026-11-16')).toEqual([30, 60, 30]);
      expect(resolveSavedBreakDurations([30, 'x', 30], '2026-11-16')).toEqual([30, 60, 30]);
    });

    it('規則の変更で夏季になった2026年11月の日に、冬季の標準値が残っていたら夏季の標準値に読み替えること', () => {
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-11-05')).toEqual([30, 60, 30]);
      // 冬季の標準値でなければ、作業員が変えた値としてそのまま使う
      expect(resolveSavedBreakDurations([0, 60, 30], '2026-11-05')).toEqual([0, 60, 30]);
    });

    it('季節が変わっていない日は、保存値をそのまま使うこと', () => {
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-12-05')).toEqual([15, 60, 15]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-08-05')).toEqual([15, 60, 15]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2025-11-05')).toEqual([15, 60, 15]);
    });

    it('読み替えは規則が切り替わった2026年11月だけで、翌年以降の11月は作業員が選んだ値としてそのまま使うこと', () => {
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-11-01')).toEqual([30, 60, 30]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-11-30')).toEqual([30, 60, 30]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2027-11-05')).toEqual([15, 60, 15]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2028-11-20')).toEqual([15, 60, 15]);
      expect(resolveSavedBreakDurations([15, 60, 15], '2026-10-31')).toEqual([15, 60, 15]);
    });

    it('読み替えた休憩で、11月の 08:00-17:30 は残業なしの 7.5h になること', () => {
      const durations = resolveSavedBreakDurations([15, 60, 15], '2026-11-05');
      const result = calculateWorkHours('08:00', '17:30', '2026-11-05', false, durations);
      expect(result.netWorkHours).toBe(7.5);
      expect(result.overtimeHours).toBe(0);
    });
  });

  describe('calculateWorkHours', () => {
    it('11月は夏季の定時（08:00 - 17:30）・休憩で計算すること', () => {
      const regular = calculateWorkHours('08:00', '17:30', '2026-11-16');
      expect(regular.breakMinutes).toBe(120);
      expect(regular.netWorkHours).toBe(7.5);
      expect(regular.overtimeHours).toBe(0);
      // 17:00 終了は定時前の退勤（冬季なら 7.5h だったが、夏季では 7h）
      const early = calculateWorkHours('08:00', '17:00', '2026-11-16');
      expect(early.netWorkHours).toBe(7);
      expect(early.overtimeHours).toBe(0);
      // 残業は 17:30 から
      const late = calculateWorkHours('08:00', '18:00', '2026-11-16');
      expect(late.lateOvertimeHours).toBe(0.5);
    });

    it('入力値が欠損している場合はすべて0を返すこと', () => {
      const emptyResult = {
        grossMinutes: 0,
        breakMinutes: 0,
        netWorkHours: 0,
        overtimeHours: 0,
        earlyOvertimeHours: 0,
        earlyUnapprovedHours: 0,
        lateOvertimeHours: 0,
        regularHours: 0,
      };
      expect(calculateWorkHours(null, '17:00', '2026-05-27')).toEqual(emptyResult);
      expect(calculateWorkHours('08:00', null, '2026-05-27')).toEqual(emptyResult);
    });

    it('終了時刻が開始時刻以前の場合はすべて0を返すこと', () => {
      const emptyResult = {
        grossMinutes: 0,
        breakMinutes: 0,
        netWorkHours: 0,
        overtimeHours: 0,
        earlyOvertimeHours: 0,
        earlyUnapprovedHours: 0,
        lateOvertimeHours: 0,
        regularHours: 0,
      };
      expect(calculateWorkHours('17:00', '08:00', '2026-05-27')).toEqual(emptyResult);
    });

    it('夏季の定時（08:00 - 17:30）の労働時間を正しく計算すること', () => {
      // 定時: 9.5時間拘束 - 休憩2時間 (10:00-10:30, 12:00-13:00, 15:00-15:30) = 7.5時間労働
      const result = calculateWorkHours('08:00', '17:30', '2026-08-15');
      expect(result.netWorkHours).toBe(7.5);
      expect(result.breakMinutes).toBe(120);
      expect(result.overtimeHours).toBe(0);
      expect(result.regularHours).toBe(7.5);
    });

    it('冬季の定時（08:00 - 17:00）の労働時間を正しく計算すること', () => {
      // 定時: 9時間拘束 - 休憩1.5時間 (10:00-10:15, 12:00-13:00, 15:00-15:15) = 7.5時間労働
      const result = calculateWorkHours('08:00', '17:00', '2026-12-15');
      expect(result.netWorkHours).toBe(7.5);
      expect(result.breakMinutes).toBe(90);
      expect(result.overtimeHours).toBe(0);
      expect(result.regularHours).toBe(7.5);
    });

    it('残業（定時以降）が発生した場合の計算が正しいこと', () => {
      // 夏季：08:00 - 19:30（定時17:30から2時間残業）
      const result = calculateWorkHours('08:00', '19:30', '2026-08-15');
      // 総労働: 11.5時間 - 休憩2時間 = 9.5時間実労働
      expect(result.netWorkHours).toBe(9.5);
      expect(result.overtimeHours).toBe(2);
      expect(result.regularHours).toBe(7.5);
    });

    it('早出（定時以前）が発生した場合の計算が正しいこと', () => {
      // 夏季：07:00 - 17:30（定時08:00から1時間早出）
      const result = calculateWorkHours('07:00', '17:30', '2026-08-15');
      expect(result.netWorkHours).toBe(8.5);
      expect(result.overtimeHours).toBe(1);
      expect(result.regularHours).toBe(7.5);
    });

    it('日跨ぎ（翌日フラグ）での夜勤労働時間を正しく計算すること', () => {
      // 夜勤: 20:00 - 翌05:00 (isOvernight = true)
      // 拘束: 9時間、休憩は12時〜13時などの昼休憩はないため0
      const result = calculateWorkHours('20:00', '05:00', '2026-08-15', true);
      expect(result.netWorkHours).toBe(9.0);
      expect(result.breakMinutes).toBe(0);
      // 夜勤は全時間帯が時間外(残業)扱いになる
      expect(result.overtimeHours).toBe(9.0);
    });
  });

  describe('calculateWorkHours の早出・残業の内訳', () => {
    it('定時以降だけなら全部が残業になる', () => {
      const result = calculateWorkHours('08:00', '19:30', '2026-08-15');
      expect(result.earlyOvertimeHours).toBe(0);
      expect(result.lateOvertimeHours).toBe(2);
    });

    it('定時前だけなら全部が早出になる', () => {
      const result = calculateWorkHours('07:00', '17:30', '2026-08-15');
      expect(result.earlyOvertimeHours).toBe(1);
      expect(result.lateOvertimeHours).toBe(0);
    });

    it('早出と残業の両方があれば分けて出し、合計は時間外と一致する', () => {
      // 冬季: 06:30 - 18:15 → 早出 1.5h、残業 1.25h
      const result = calculateWorkHours('06:30', '18:15', '2026-12-15');
      expect(result.earlyOvertimeHours).toBe(1.5);
      expect(result.lateOvertimeHours).toBe(1.25);
      expect(result.overtimeHours).toBe(2.75);
    });

    it('日をまたいだ分は残業に入る', () => {
      const result = calculateWorkHours('20:00', '05:00', '2026-08-15', true);
      expect(result.earlyOvertimeHours).toBe(0);
      expect(result.lateOvertimeHours).toBe(9);
    });

    it('定時前に始まって日をまたぐ場合も、定時前の分だけが早出になる', () => {
      const result = calculateWorkHours('07:00', '01:00', '2026-08-15', true);
      expect(result.earlyOvertimeHours).toBe(1);
      expect(result.lateOvertimeHours).toBe(7.5);
    });

    it('1分単位の早出でも、内訳の合計が時間外の合計と一致する', () => {
      const result = calculateWorkHours('07:59', '17:31', '2026-08-15');
      expect(result.earlyOvertimeHours + result.lateOvertimeHours).toBeCloseTo(result.overtimeHours, 10);
    });
  });

  describe('splitRecordOvertime', () => {
    it('保存済みの行の時間外を早出と残業に分ける', () => {
      expect(splitRecordOvertime({ overtime_hours: 3, early_overtime_hours: 1 })).toEqual({ total: 3, early: 1, late: 2, earlyUnapproved: 0 });
    });

    it('早出の値が無い行は全部を残業として扱う', () => {
      expect(splitRecordOvertime({ overtime_hours: 2 })).toEqual({ total: 2, early: 0, late: 2, earlyUnapproved: 0 });
      expect(splitRecordOvertime({ overtime_hours: '1.5', early_overtime_hours: null })).toEqual({ total: 1.5, early: 0, late: 1.5, earlyUnapproved: 0 });
    });

    it('早出が合計を超えていても、合計を上限にする', () => {
      expect(splitRecordOvertime({ overtime_hours: 1, early_overtime_hours: 2 })).toEqual({ total: 1, early: 1, late: 0, earlyUnapproved: 0 });
    });

    it('行が無ければすべて 0', () => {
      expect(splitRecordOvertime(null)).toEqual({ total: 0, early: 0, late: 0, earlyUnapproved: 0 });
    });
  });

  describe('calculateNinku', () => {
    it('労働時間から人工数を正しく計算すること（小数点第一位四捨五入/補正）', () => {
      // 夏季は定時 7.5 時間
      expect(calculateNinku(7.5, '2026-08-15')).toBe(1.0);
      expect(calculateNinku(3.75, '2026-08-15')).toBe(0.5);
      expect(calculateNinku(15.0, '2026-08-15')).toBe(2.0);
    });

    it('丸める前の値で合算すると、1件ずつ丸めたときのずれが出ない', () => {
      // 夏季 7.5h の 1/3 = 2.5h。1件ずつ丸めると 0.3 × 3 = 0.9 になる
      const perRecordRounded = [2.5, 2.5, 2.5].reduce((s, h) => s + calculateNinku(h, '2026-08-15'), 0);
      expect(perRecordRounded).toBeCloseTo(0.9);
      const exactSum = [2.5, 2.5, 2.5].reduce((s, h) => s + calculateNinkuExact(h, '2026-08-15'), 0);
      expect(roundNinku(exactSum)).toBe(1.0);
    });
  });

  describe('formatTimeDisplay', () => {
    it('時刻文字列をHH:MM形式にトリミングすること', () => {
      expect(formatTimeDisplay('08:30:00')).toBe('08:30');
      expect(formatTimeDisplay('17:45')).toBe('17:45');
      expect(formatTimeDisplay(null)).toBe('');
    });
  });
});

describe('formatBreakChangeNote', () => {
  it('休憩設定が無い日・標準どおりの日は空文字', () => {
    expect(formatBreakChangeNote(null, '2026-12-08')).toBe('');
    expect(formatBreakChangeNote(undefined, '2026-12-08')).toBe('');
    expect(formatBreakChangeNote([15, 60, 15], '2026-12-08')).toBe('');
    expect(formatBreakChangeNote([30, 60, 30], '2026-11-16')).toBe('');
  });
  it('標準と違う休憩だけを、取った分数で出す（取らなかった休憩は「なし」）', () => {
    expect(formatBreakChangeNote([0, 30, 15], '2026-12-08')).toBe('休憩変更：10時なし・昼30分');
    expect(formatBreakChangeNote([15, 60, 0], '2026-11-16')).toBe('休憩変更：10時15分・15時なし');
    expect(formatBreakChangeNote([0, 0, 0], '2026-11-16')).toBe('休憩変更：10時なし・昼なし・15時なし');
  });
  it('規則が切り替わった月の旧季節の標準値は、変更として出さない', () => {
    expect(formatBreakChangeNote([15, 60, 15], '2026-11-16')).toBe('');
  });
  it('読めない値は標準扱いにする', () => {
    expect(formatBreakChangeNote([30, 60], '2026-11-16')).toBe('');
    expect(formatBreakChangeNote('x', '2026-11-16')).toBe('');
  });
});

describe('formatBreakChangeNote 作業時刻との重なり', () => {
  const day = (start: string, end: string) => [{ start_time: start, end_time: end }];
  it('短くした休憩の後ろ側（働いた時間になる部分）と重なる変更だけを出す', () => {
    // 昼 30 分: 12:30〜13:00 が働いた時間になる
    expect(formatBreakChangeNote([30, 30, 30], '2026-11-16', day('08:00', '12:15'))).toBe('');
    expect(formatBreakChangeNote([30, 30, 30], '2026-11-16', day('08:00', '12:45'))).toBe('休憩変更：昼30分');
    expect(formatBreakChangeNote([0, 60, 0], '2026-11-16', day('13:00', '17:30'))).toBe('休憩変更：15時なし');
  });
  it('時刻の無い記録だけなら出さない', () => {
    expect(formatBreakChangeNote([0, 0, 0], '2026-11-16', [{ start_time: null, end_time: null }])).toBe('');
    expect(formatBreakChangeNote([0, 0, 0], '2026-11-16', [])).toBe('');
  });
  it('日をまたぐ作業は翌日側の休憩とも比べる', () => {
    expect(formatBreakChangeNote([0, 60, 30], '2026-11-16', day('22:00', '10:30'))).toBe('休憩変更：10時なし');
  });
  it('時刻を渡さなければ、標準と違う休憩をすべて出す', () => {
    expect(formatBreakChangeNote([0, 30, 30], '2026-11-16')).toBe('休憩変更：10時なし・昼30分');
  });
});
