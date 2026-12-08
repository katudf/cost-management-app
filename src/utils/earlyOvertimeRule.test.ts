import { describe, it, expect } from 'vitest';
import {
  calculateWorkHours,
  calculateDepartureHours,
  getDepartureTarget,
  getDepartureStandard,
  isEarlyRuleActive,
  splitRecordOvertime,
  minutesToTime,
} from './workTimeUtils';

// 早出の新しいルール（docs/specs/early-overtime-travel.md）。
// DB（supabase/migrations/20261130000000_early_overtime_conditions.sql）と同じ例で結果をそろえる。
const WINTER_BREAKS = [15, 60, 15];

describe('isEarlyRuleActive', () => {
  it('適用開始日以降だけ true', () => {
    expect(isEarlyRuleActive('2026-12-01', '2026-12-01')).toBe(true);
    expect(isEarlyRuleActive('2026-12-02', '2026-12-01')).toBe(true);
    expect(isEarlyRuleActive('2026-11-30', '2026-12-01')).toBe(false);
  });
  it('適用開始日が未設定なら false', () => {
    expect(isEarlyRuleActive('2026-12-02', null)).toBe(false);
    expect(isEarlyRuleActive(null, '2026-12-01')).toBe(false);
  });
});

describe('calculateWorkHours の早出の分け方', () => {
  it('ルールを渡さなければ 08:00 より前はすべて承認不要（今までどおり）', () => {
    const r = calculateWorkHours('07:00', '17:00', '2026-12-02', false, WINTER_BREAKS);
    expect(r.earlyOvertimeHours).toBe(1);
    expect(r.earlyUnapprovedHours).toBe(0);
    expect(r.lateOvertimeHours).toBe(0);
  });

  it('適用開始日以降で作業開始可能時刻が無い現場は、08:00 より前がすべて承認対象', () => {
    const r = calculateWorkHours('07:00', '17:00', '2026-12-02', false, WINTER_BREAKS, { active: true, allowedStart: null });
    expect(r.overtimeHours).toBe(1);
    expect(r.earlyOvertimeHours).toBe(0);
    expect(r.earlyUnapprovedHours).toBe(1);
    expect(r.lateOvertimeHours).toBe(1);
  });

  it('作業開始可能時刻 06:00 の現場で 05:00 から作業すると、06:00〜08:00 が承認不要・05:00〜06:00 が承認対象', () => {
    const r = calculateWorkHours('05:00', '17:00', '2026-12-02', false, WINTER_BREAKS, { active: true, allowedStart: '06:00' });
    expect(r.overtimeHours).toBe(3);
    expect(r.earlyOvertimeHours).toBe(2);
    expect(r.earlyUnapprovedHours).toBe(1);
    expect(r.lateOvertimeHours).toBe(1);
  });

  it('作業開始可能時刻より後に始めれば、早出はすべて承認不要', () => {
    const r = calculateWorkHours('06:30', '17:00', '2026-12-02', false, WINTER_BREAKS, { active: true, allowedStart: '06:00' });
    expect(r.earlyOvertimeHours).toBe(1.5);
    expect(r.earlyUnapprovedHours).toBe(0);
  });

  it('終業後の残業と承認が要る早出は、どちらも lateOvertimeHours（承認対象）に入る', () => {
    const r = calculateWorkHours('07:00', '18:00', '2026-12-02', false, WINTER_BREAKS, { active: true, allowedStart: null });
    expect(r.overtimeHours).toBe(2);
    expect(r.earlyUnapprovedHours).toBe(1);
    expect(r.lateOvertimeHours).toBe(2);
  });
});

describe('getDepartureTarget', () => {
  it('（作業開始可能時刻、なければ 08:00）− 移動時間 を 15 分単位に切り下げる', () => {
    expect(getDepartureTarget(95, null)).toBe('06:15');
    expect(getDepartureTarget(90, '06:00')).toBe('04:30');
    expect(getDepartureTarget(60, null)).toBe('07:00');
    expect(getDepartureTarget(61, null)).toBe('06:45');
  });
  it('移動時間が無ければ null', () => {
    expect(getDepartureTarget(null, '06:00')).toBeNull();
    expect(getDepartureTarget('', null)).toBeNull();
    expect(getDepartureTarget(0, null)).toBeNull();
  });
  it('minutesToTime は 0〜24 時に収める', () => {
    expect(minutesToTime(-30)).toBe('23:30');
    expect(minutesToTime(385)).toBe('06:25');
  });
});

describe('calculateDepartureHours', () => {
  it('遠方 95 分の現場に 06:00 出発・08:00 開始: 移動 2.0h、目安 06:15 より前の 0.25h が承認対象', () => {
    expect(calculateDepartureHours('06:00', '08:00', '2026-12-03', 95, null, WINTER_BREAKS, true)).toEqual({
      travelHours: 2,
      earlyOkHours: 1.75,
      earlyUnapprovedHours: 0.25,
    });
  });

  it('遠方 95 分の現場に目安どおり 06:15 出発なら承認不要', () => {
    expect(calculateDepartureHours('06:15', '08:00', '2026-12-03', 95, null, WINTER_BREAKS, true).earlyUnapprovedHours).toBe(0);
  });

  it('移動 90 分・作業開始可能時刻 06:00 の現場に 04:30 出発: 目安どおりなので承認不要', () => {
    expect(calculateDepartureHours('04:30', '06:00', '2026-12-03', 90, '06:00', WINTER_BREAKS, true)).toEqual({
      travelHours: 1.5,
      earlyOkHours: 1.5,
      earlyUnapprovedHours: 0,
    });
  });

  it('同じ現場に 04:00 出発: 目安 04:30 より前の 0.5h が承認対象', () => {
    expect(calculateDepartureHours('04:00', '06:00', '2026-12-03', 90, '06:00', WINTER_BREAKS, true)).toEqual({
      travelHours: 2,
      earlyOkHours: 1.5,
      earlyUnapprovedHours: 0.5,
    });
  });

  it('移動時間が無い現場への出発は、08:00 より前がすべて承認対象', () => {
    const r = calculateDepartureHours('07:00', '08:00', '2026-12-03', null, null, WINTER_BREAKS, true);
    expect(r).toEqual({ travelHours: 1, earlyOkHours: 0, earlyUnapprovedHours: 1 });
  });

  it('適用開始日より前は承認対象にしない', () => {
    const r = calculateDepartureHours('06:00', '08:00', '2026-11-30', 95, null, WINTER_BREAKS, false);
    expect(r.earlyUnapprovedHours).toBe(0);
    expect(r.earlyOkHours).toBe(2);
  });

  it('移動が 08:00 をまたぐと、08:00 以降の移動は移動時間に入るが早出には入らない', () => {
    const r = calculateDepartureHours('07:00', '09:00', '2026-12-03', 120, null, WINTER_BREAKS, true);
    expect(r).toEqual({ travelHours: 2, earlyOkHours: 1, earlyUnapprovedHours: 0 });
  });

  it('移動中の休憩は移動時間から引く', () => {
    // 冬季 10:00〜10:15 の休憩がかかる
    const r = calculateDepartureHours('09:00', '11:00', '2026-12-03', 120, null, WINTER_BREAKS, true);
    expect(r.travelHours).toBe(1.75);
  });

  it('出発が作業開始と同じか遅いときはすべて 0', () => {
    expect(calculateDepartureHours('08:00', '08:00', '2026-12-03', 95, null, WINTER_BREAKS, true))
      .toEqual({ travelHours: 0, earlyOkHours: 0, earlyUnapprovedHours: 0 });
    expect(calculateDepartureHours('', '08:00', '2026-12-03', 95, null, WINTER_BREAKS, true).travelHours).toBe(0);
  });
});

describe('splitRecordOvertime の承認が要る早出', () => {
  it('承認対象のうちの早出を出す（承認対象を超えない）', () => {
    expect(splitRecordOvertime({ overtime_hours: 3, early_overtime_hours: 2, early_unapproved_hours: 1 }))
      .toEqual({ total: 3, early: 2, late: 1, earlyUnapproved: 1 });
    expect(splitRecordOvertime({ overtime_hours: 1, early_overtime_hours: 0, early_unapproved_hours: 5 }).earlyUnapproved).toBe(1);
  });
});

describe('実際の出発時間（工事基本設定）', () => {
  it('未設定なら目安、設定があればその時刻が承認の基準になる。遠方でない現場は null', () => {
    expect(getDepartureStandard(75, null, null)).toBe('06:45');
    expect(getDepartureStandard(75, null, '06:30')).toBe('06:30');
    expect(getDepartureStandard(null, null, '06:30')).toBeNull();
  });

  it('目安 06:45 の現場で実際の出発時間を 06:30 にすると、06:30 出発は承認不要', () => {
    expect(calculateDepartureHours('06:30', '08:00', '2026-12-08', 75, null, WINTER_BREAKS, true).earlyUnapprovedHours).toBe(0.25);
    expect(calculateDepartureHours('06:30', '08:00', '2026-12-08', 75, null, WINTER_BREAKS, true, '06:30')).toEqual({
      travelHours: 1.5,
      earlyOkHours: 1.5,
      earlyUnapprovedHours: 0,
    });
  });

  it('実際の出発時間より早い出発は、その時刻より前の分だけ承認対象', () => {
    expect(calculateDepartureHours('06:00', '08:00', '2026-12-08', 75, null, WINTER_BREAKS, true, '06:30').earlyUnapprovedHours).toBe(0.5);
  });
});
