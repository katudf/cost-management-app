import { describe, it, expect } from 'vitest';
import {
  computeAmountFallback,
  normalizeProjectNameForMatch,
  buildProjectNameIndex,
  matchProjectIdByName,
  attachProjectIds,
} from './purchaseLedgerUtils';

describe('computeAmountFallback', () => {
  // PurchaseLedgerTab.jsxに3箇所べた書きされていたための一本化（§9.23）。
  it('amountが入力済みならその数値を返す', () => {
    expect(computeAmountFallback({ amount: 5000, quantity: 10, unit_price: 100 })).toBe(5000);
  });

  it('amountが文字列でも数値化して返す', () => {
    expect(computeAmountFallback({ amount: '5000', quantity: '', unit_price: '' })).toBe(5000);
  });

  it('amountがnull/undefined/空文字なら数量×単価で補完する', () => {
    expect(computeAmountFallback({ amount: null, quantity: 10, unit_price: 100 })).toBe(1000);
    expect(computeAmountFallback({ amount: undefined, quantity: 10, unit_price: 100 })).toBe(1000);
    expect(computeAmountFallback({ amount: '', quantity: 10, unit_price: 100 })).toBe(1000);
  });

  it('数量が空文字なら補完せずnullを返す（未入力を0として扱わない）', () => {
    expect(computeAmountFallback({ amount: '', quantity: '', unit_price: 100 })).toBeNull();
  });

  it('単価が空文字なら補完せずnullを返す', () => {
    expect(computeAmountFallback({ amount: '', quantity: 10, unit_price: '' })).toBeNull();
  });

  it('数量・単価がnull/undefinedなら補完せずnullを返す', () => {
    expect(computeAmountFallback({ amount: null, quantity: null, unit_price: 100 })).toBeNull();
    expect(computeAmountFallback({ amount: null, quantity: 10, unit_price: undefined })).toBeNull();
  });

  it('数量・単価が数値変換不能ならnullを返す', () => {
    expect(computeAmountFallback({ amount: '', quantity: 'abc', unit_price: 100 })).toBeNull();
  });

  it('amountが非数値文字列ならnullを返す', () => {
    expect(computeAmountFallback({ amount: 'abc', quantity: 10, unit_price: 100 })).toBeNull();
  });
});

describe('normalizeProjectNameForMatch', () => {
  it('全角英数・全角スペース・前後や途中の空白・大文字小文字の違いをそろえる', () => {
    expect(normalizeProjectNameForMatch('ＡＢＣビル　改修工事')).toBe('abcビル改修工事');
    expect(normalizeProjectNameForMatch(' abcビル 改修\t工事 ')).toBe('abcビル改修工事');
  });

  it('null・undefined・空文字は空文字', () => {
    expect(normalizeProjectNameForMatch(null)).toBe('');
    expect(normalizeProjectNameForMatch(undefined)).toBe('');
    expect(normalizeProjectNameForMatch('   ')).toBe('');
  });
});

describe('buildProjectNameIndex / matchProjectIdByName', () => {
  const projects = [
    { id: 1, name: '重複現場' },
    { id: 2, name: '重複 現場' },
    { id: 3, name: 'ＡＢＣビル　改修工事' },
    { id: 4, name: '〇〇邸新築工事' },
    { id: 5, name: null },
    { id: 6, name: '' },
  ];
  const index = buildProjectNameIndex(projects);

  it('一意に一致すれば現場 id を返す', () => {
    expect(matchProjectIdByName('〇〇邸新築工事', index)).toBe(4);
    expect(matchProjectIdByName(' 〇〇邸 新築工事 ', index)).toBe(4);
    expect(matchProjectIdByName('abcビル 改修工事', index)).toBe(3);
  });

  it('同じ名前にそろう現場が複数あれば null（どれか決めない）', () => {
    expect(index.get('重複現場')).toBeNull();
    expect(matchProjectIdByName('重複現場', index)).toBeNull();
  });

  it('一致しない・工事名が空なら null', () => {
    expect(matchProjectIdByName('別の現場', index)).toBeNull();
    expect(matchProjectIdByName('', index)).toBeNull();
    expect(matchProjectIdByName(null, index)).toBeNull();
  });

  it('名前の無い現場は索引に入れない', () => {
    expect(index.has('')).toBe(false);
  });

  it('部分一致では紐付けない', () => {
    expect(matchProjectIdByName('〇〇邸新築工事（外構）', index)).toBeNull();
  });
});

describe('attachProjectIds', () => {
  const projects = [{ id: 3, name: 'Aビル' }, { id: 4, name: 'B邸' }];
  const rows = [
    { project_name: 'Ａビル', item_name: 'x' },
    { project_name: 'C邸', item_name: 'y' },
  ];

  it('現場を選ばないときは工事名で照合し、紐付いた件数を返す', () => {
    const { records, linked } = attachProjectIds(rows, projects);
    expect(records.map(r => r.project_id)).toEqual([3, null]);
    expect(linked).toBe(1);
    expect(records[0].item_name).toBe('x');
  });

  it('現場を選んだときはすべての行をその現場に紐付ける（文字列の id も数値にする）', () => {
    const { records, linked } = attachProjectIds(rows, projects, '4');
    expect(records.map(r => r.project_id)).toEqual([4, 4]);
    expect(linked).toBe(2);
  });

  it('元の配列は書き換えない', () => {
    attachProjectIds(rows, projects, 4);
    expect(rows[0]).not.toHaveProperty('project_id');
  });
});
