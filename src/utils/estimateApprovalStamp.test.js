import { describe, expect, it } from 'vitest';
import { getApproverStampName, getPersonalStampFontSize } from './estimateApprovalStamp';
describe('承認者印', () => {
  const estimate = { approved_by: 2, approved_at: '2026-10-01', approver: { id: 2, name: '木村　賢二' } };
  it('実際の承認者の姓を表示する', () => expect(getApproverStampName(estimate)).toBe('木村'));
  it('承認前は表示しない', () => expect(getApproverStampName({ ...estimate, approved_at: null })).toBe(''));
  it('依頼先が違っても承認証跡の本人を使用する', () => expect(getApproverStampName({ ...estimate, approver_staff_id: 3 })).toBe('木村'));
  it('別人の印は表示しない', () => expect(getApproverStampName(estimate, {id:3,name:'別人'})).toBe(''));
  it('氏名が保存された承認証跡も表示する', () => expect(getApproverStampName({ approved_by: '佐藤　勝義', approved_at: '2026-10-01' })).toBe('佐藤'));
  it('氏名形式でも承認日時がなければ表示しない', () => expect(getApproverStampName({ approved_by: '佐藤　勝義', approved_at: null })).toBe(''));
  it('ID形式で担当者情報がないときはIDを印字しない', () => expect(getApproverStampName({ approved_by: '2', approved_at: '2026-10-01' })).toBe(''));
});
describe('丸印の文字の大きさ', () => {
  it('1〜2 文字はそのまま 12pt', () => {
    expect(getPersonalStampFontSize('林')).toBe(12);
    expect(getPersonalStampFontSize('木村')).toBe(12);
  });
  it('3 文字は円内に入るよう小さくする', () => expect(getPersonalStampFontSize('小野寺')).toBe(8.5));
  it('4 文字はさらに小さくする', () => expect(getPersonalStampFontSize('勅使河原')).toBe(6.5));
  it('空のときは既定の大きさ', () => expect(getPersonalStampFontSize('')).toBe(12));
  it('縦に並べた文字の列の角が半径 15pt（内径 30pt）の円に入る', () => {
    for (const name of ['林', '木村', '小野寺', '勅使河原', '長谷川原田']) {
      const f = getPersonalStampFontSize(name);
      expect(Math.hypot(f / 2, (Array.from(name).length * f) / 2)).toBeLessThanOrEqual(15);
    }
  });
});
