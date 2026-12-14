import { describe, it, expect } from 'vitest';
import { flattenDepartmentTree, getDescendantIds, departmentPath } from './organizationUtils';

const departments = [
    { id: 3, name: '第2課', parent_id: 1, display_order: 2 },
    { id: 1, name: '工事部', parent_id: null, display_order: 0 },
    { id: 2, name: '第1課', parent_id: 1, display_order: 1 },
    { id: 4, name: '班A', parent_id: 2, display_order: 0 },
    { id: 5, name: '総務部', parent_id: null, display_order: 1 },
];

describe('flattenDepartmentTree', () => {
    it('木の順（親 → 子、並び順）に深さを付けて並べる', () => {
        expect(flattenDepartmentTree(departments).map(d => [d.name, d.depth])).toEqual([
            ['工事部', 0], ['第1課', 1], ['班A', 2], ['第2課', 1], ['総務部', 0],
        ]);
    });

    it('親が一覧に無い部署は最上位に出す', () => {
        expect(flattenDepartmentTree([{ id: 9, name: '孤立', parent_id: 99 }]).map(d => d.depth)).toEqual([0]);
    });

    it('空なら空', () => {
        expect(flattenDepartmentTree(null)).toEqual([]);
    });
});

describe('getDescendantIds', () => {
    it('自分と下の部署をすべて返す', () => {
        expect([...getDescendantIds(departments, 1)].sort()).toEqual([1, 2, 3, 4]);
        expect([...getDescendantIds(departments, 2)].sort()).toEqual([2, 4]);
        expect([...getDescendantIds(departments, 5)]).toEqual([5]);
    });
});

describe('departmentPath', () => {
    it('上の部署から順に ＞ でつなぐ', () => {
        expect(departmentPath(departments, 4)).toBe('工事部 ＞ 第1課 ＞ 班A');
        expect(departmentPath(departments, 1)).toBe('工事部');
        expect(departmentPath(departments, null)).toBe('');
    });
});
