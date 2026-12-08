import { describe, it, expect } from 'vitest';
import { mergeFetchedAssignments, sameAssignmentSlot } from './assignmentMerge';

const row = (id, extra = {}) => ({ id, workerId: 1, date: '2026-12-08', projectId: 10, title: null, ...extra });

describe('sameAssignmentSlot', () => {
    it('null / undefined / 空文字、数値 / 文字列の違いは同じとみなす', () => {
        expect(sameAssignmentSlot(row('temp-1', { title: undefined }), row(5, { title: null }))).toBe(true);
        expect(sameAssignmentSlot(row('temp-1', { projectId: '10', workerId: '1' }), row(5))).toBe(true);
        expect(sameAssignmentSlot(row('temp-1', { title: '' }), row(5))).toBe(true);
    });
    it('マスか中身が違えば別物', () => {
        expect(sameAssignmentSlot(row('temp-1', { date: '2026-12-09' }), row(5))).toBe(false);
        expect(sameAssignmentSlot(row('temp-1', { projectId: 11 }), row(5))).toBe(false);
    });
});

describe('mergeFetchedAssignments', () => {
    it('変更が無ければ取得結果をそのまま使う', () => {
        const fetched = [row(1), row(2, { date: '2026-12-09' })];
        expect(mergeFetchedAssignments(fetched, [row(99)], [])).toEqual(fetched);
    });

    it('取得のクエリより後に確定した追加（insert の応答で本物の id になった行）を消さない', () => {
        // 1) 取得のクエリが先に走る（501 を含まない） 2) insert が確定し temp- が 501 に差し替わる
        // 3) Realtime の INSERT が届く 4) 取得の応答が届く
        const prev = [row(1), row(501, { date: '2026-12-10' })];
        const events = [{ eventType: 'INSERT', new: row(501, { date: '2026-12-10' }) }];
        expect(mergeFetchedAssignments([row(1)], prev, events).map(r => r.id)).toEqual([1, 501]);
    });

    it('取得中に削除・更新された行は、取得結果より変更を優先する', () => {
        const fetched = [row(1), row(2, { title: '古い' })];
        const events = [
            { eventType: 'DELETE', old: { id: 1 } },
            { eventType: 'UPDATE', new: row(2, { title: '新しい' }) },
        ];
        expect(mergeFetchedAssignments(fetched, fetched, events)).toEqual([row(2, { title: '新しい' })]);
    });

    it('まだ確定していない temp- は残す。DB に同じものがあれば残さない（二重表示しない）', () => {
        const temp = row('temp-a', { title: undefined });
        // 取得結果に同じ配置（title は null）が入っている → temp は捨てる
        expect(mergeFetchedAssignments([row(7)], [temp], []).map(r => r.id)).toEqual([7]);
        // 取得結果に無い → temp を残す
        expect(mergeFetchedAssignments([], [temp], []).map(r => r.id)).toEqual(['temp-a']);
    });

    it('temp- が残っている追加の Realtime INSERT は足さない（insert の応答が差し替えるので二重にしない）', () => {
        const temp = row('temp-a');
        const events = [{ eventType: 'INSERT', new: row(8) }];
        expect(mergeFetchedAssignments([], [temp], events).map(r => r.id)).toEqual(['temp-a']);
    });

    it('同じマスに同じ現場をもう 1 件足したときは、既存の行と取り違えずに仮の行を残す', () => {
        const existing = row(5, { assignment_order: 1 });
        const temp = row('temp-b', { assignment_order: 2 });
        expect(mergeFetchedAssignments([existing], [existing, temp], []).map(r => r.id)).toEqual([5, 'temp-b']);
        // 確定した 2 件目が取得結果に入っていれば、仮の行は捨てる
        const saved = row(6, { assignment_order: 2 });
        expect(mergeFetchedAssignments([existing, saved], [existing, temp], []).map(r => r.id)).toEqual([5, 6]);
    });

    it('画面に無い行の UPDATE は足さない（Realtime の受信処理と同じ）', () => {
        const events = [{ eventType: 'UPDATE', new: row(9) }];
        expect(mergeFetchedAssignments([row(1)], [], events).map(r => r.id)).toEqual([1]);
    });
});
