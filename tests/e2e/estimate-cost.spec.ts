import type { Page } from '@playwright/test';
import { LOGIN, db, expect, login, rows, signInApi, test } from './helpers';

test.use({ viewport: { width: 1900, height: 1000 } }); // 紙面（A4 横）と左右のパネルが重ならない幅

const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const ledger = (daysBack: number, unit_price: number) => ({
  entry_date: daysAgo(daysBack), item_name: '上塗B 白 15kgセット', unit_price, amount_excl_tax: unit_price, quantity: 1, unit: 'セット',
  cost_element: '材料費', supplier_name: '仕入先X', entry_type: '仕入',
});

/** 15kg 15,000 円（1,000 円/kg）の上塗と、仕入のない下塗。見積は 100㎡ × 1,000 円の下書きにする */
const seed = async () => {
  await rows(db.from('paint_process_roles').insert([{ id: 1, name: '下塗', sort_order: 1 }, { id: 2, name: '上塗', sort_order: 2 }]));
  await rows(db.from('paint_manufacturers').insert([{ id: 1, name: 'テスト塗料' }]));
  await rows(db.from('paint_products').insert([
    { id: 101, manufacturer_id: 1, process_role_id: 1, name: '下塗A' }, { id: 102, manufacturer_id: 1, process_role_id: 2, name: '上塗B' },
  ]));
  await rows(db.from('paint_product_usage_rates').insert([
    { product_id: 102, sort_order: 1, rate_min: 0.12, rate_max: 0.15, unit: 'kg/㎡', coats: '1回あたり' },
    { product_id: 102, sort_order: 2, rate_min: 0.4, unit: 'kg/㎡', coats: '合計(2回)', method: '吹付' },
  ]));
  await rows(db.from('SupplierLedgerEntries').insert([ledger(20, 15000)]));
  const office = await signInApi(LOGIN.office);
  const [item] = await rows(office.from('paint_item_summaries').select('*'));
  await rows(office.rpc('classify_paint_item', {
    p_item_key: item.item_key, p_sample_name: item.sample_name, p_product_id: 102, p_kind: 'セット', p_size_value: 15, p_size_unit: 'kg',
    p_color: null, p_gloss: null, p_skip_price: false, p_excluded_reason: null,
  }));
  await rows(office.from('estimates').update({ status: 'draft' }).eq('id', 1));
};
const savedCosts = (estimateId: number) => rows(db.from('estimate_item_costs').select('coating_system_name, paint_area, steps, other_costs, is_no_cost').eq('estimate_id', estimateId));
const costRow = (page: Page) => page.getByTestId('cost-row');
const costTotal = (page: Page) => page.getByTestId('cost-total');
const cell = (page: Page, col = 'name') => page.locator(`[data-estimate-undo-scope] [data-col="${col}"]`).first();
const save = async (page: Page) => {
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved');
};
const open = async (page: Page) => {
  await login(page, '/?mode=admin&tab=estimate', LOGIN.office);
  await page.getByRole('button', { name: '編集', exact: true }).first().click();
  await cell(page).click();
};
/** 上塗B を 2 回塗る工程を入れて反映する */
const enterCost = async (page: Page) => {
  await costRow(page).getByRole('button', { name: '原価を入れる' }).click();
  const dialog = page.getByRole('dialog', { name: '材料原価の入力' });
  await dialog.getByRole('button', { name: '工程を足す' }).click();
  await dialog.getByLabel('製品').fill('[テスト塗料] 上塗B');
  await dialog.getByLabel('塗り回数').fill('2');
  return dialog;
};

test('見積の中で塗装仕様を組み、材料原価とかけられる人工を見て、仕様を使い回す', async ({ page }) => {
  await seed();
  await open(page);
  await expect(costRow(page)).toContainText('原価は未設定です');
  await expect(costTotal(page)).toContainText('1行中0行を集計');
  await expect(costTotal(page)).toContainText('工事の人工費用（¥4,000/時）で計算');

  const dialog = await enterCost(page);
  await expect(dialog.getByLabel('使う値')).toHaveValue('0.15'); // 幅の上限
  await expect(dialog.getByLabel('1kgあたり（円）')).toHaveValue('1000');
  await expect(dialog).toContainText('直近1年 ¥1,000〜¥1,000/kg');
  await expect(dialog).toContainText('この工程の塗料 ¥30,000（2セット × ¥15,000、¥300/㎡）');
  const result = dialog.getByTestId('cost-dialog-result');
  await expect(result).toContainText('¥30,000');
  await expect(result).toContainText('2.3 人工（17.5時間）'); // 70,000 ÷ 4,000 円/時、1 日 7.5 時間

  // 合計で書かれた使用量には回数を掛けない
  await dialog.getByLabel('使用量の資料').selectOption({ index: 2 });
  await expect(dialog).toContainText('この工程の塗料 ¥45,000（3セット × ¥15,000、¥450/㎡）');
  await dialog.getByLabel('使用量の資料').selectOption({ index: 1 });

  await dialog.getByRole('button', { name: '費用を足す' }).click();
  await dialog.getByLabel('名前').fill('足場');
  await dialog.getByLabel('区分').selectOption('外注');
  await dialog.getByLabel('金額（円・税抜）').fill('20000');
  await expect(result).toContainText('¥50,000');

  await dialog.getByLabel(/この工程を仕様として保存/).fill('外壁シリコン2回');
  await dialog.getByRole('button', { name: '仕様として保存' }).click();
  await expect(page.getByText('仕様「外壁シリコン2回」を保存しました')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '仕様として保存' })).toBeEnabled();
  await page.keyboard.press('Escape'); // 反映していない入力は、確かめてから閉じる
  await page.getByRole('dialog', { name: '入力を破棄しますか？' }).getByRole('button', { name: '入力を続ける' }).click();
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costRow(page)).toContainText('外壁シリコン2回');
  await expect(costTotal(page)).toContainText('1行中1行を集計');

  // 元に戻す・やり直す
  await page.getByRole('button', { name: '元に戻す: 材料原価の入力' }).click();
  await expect(costRow(page)).toContainText('原価は未設定です');
  await page.getByRole('button', { name: 'やり直す: 材料原価の入力' }).click();
  await save(page);
  expect(await savedCosts(1)).toMatchObject([{
    coating_system_name: '外壁シリコン2回', paint_area: null, is_no_cost: false,
    steps: [{ product_id: 102, usage_rate: 0.15, usage_basis: '1回あたり', coat_count: 2, unit_price: 1000, packages: [{ kind: 'セット', price: 15000 }] }],
    other_costs: [{ name: '足場', kind: '外注', method: '一式', amount: 20000 }],
  }]);
  // 仕様に単価は入らない（作業員も読めるため）
  const system = await rows((await signInApi(LOGIN.worker)).from('coating_systems').select('name, steps:coating_system_steps(*)'));
  expect(system).toMatchObject([{ name: '外壁シリコン2回', steps: [{ product_id: 102, coat_count: 2, usage_rate: 0.15, usage_basis: '1回あたり' }] }]);
  expect(JSON.stringify(system)).not.toMatch(/1000|15000/);

  // 保存し直しても残り、行を足しても正しい行に付く。足した行で仕様を選ぶ
  await page.reload();
  await page.getByRole('button', { name: '編集', exact: true }).first().click();
  await cell(page).click();
  await expect(costRow(page)).toContainText('外壁シリコン2回');
  await costRow(page).getByRole('button', { name: '原価を直す' }).click();
  await dialog.getByLabel('塗り回数').fill('1');
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costRow(page)).toContainText('この行だけ変更あり');
  await costRow(page).getByRole('button', { name: '原価を直す' }).click();
  await dialog.getByRole('button', { name: '工程を削除' }).click();
  await dialog.getByLabel('登録済みの仕様').selectOption('');
  await dialog.getByLabel('登録済みの仕様').selectOption({ label: '外壁シリコン2回' });
  await expect(dialog.getByLabel('塗り回数')).toHaveValue('2'); // 元の仕様は変わっていない
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costRow(page)).toContainText('¥30,000');
});

test('見積の1人工あたりの単価は、かけられる人工だけに使い、工事の人工費用は変えない', async ({ page }) => {
  await seed();
  await login(page, '/?mode=admin&tab=settings', LOGIN.admin);
  const price = page.getByLabel('見積の1人工あたりの単価');
  await expect(price).toHaveValue('');
  await price.fill('20000');
  await page.getByRole('button', { name: '設定を反映する' }).click();
  await expect(page.getByTestId('save-status').last()).toHaveAttribute('data-status', 'saved');
  expect(await rows(db.from('cost_settings').select('hourly_wage, estimate_ninku_price'))).toEqual([{ hourly_wage: 4000, estimate_ninku_price: 20000 }]);
  await page.reload();
  await expect(price).toHaveValue('20000');

  await page.goto('/?mode=admin&tab=estimate');
  await page.getByRole('button', { name: '編集', exact: true }).first().click();
  await cell(page).click();
  const dialog = await enterCost(page);
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('3.5 人工（26.3時間）'); // 70,000 ÷ 20,000
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costTotal(page)).toContainText('1人工 ¥20,000で計算');
  // 作業員には見えない
  expect(await rows((await signInApi(LOGIN.worker)).from('cost_settings').select('estimate_ninku_price'))).toEqual([]);
});

test('面積に合う容量の単価を選び、自分で選んだ容量は変えない', async ({ page }) => {
  await seed();
  // 4kg 8,000 円（2,000 円/kg）を、15kg より多い回数で仕入れている
  await rows(db.from('SupplierLedgerEntries').insert([1, 2, 3].map((n) => ({ ...ledger(n, 8000), item_name: '上塗B 白 4kgセット' }))));
  const office = await signInApi(LOGIN.office);
  const small = (await rows(office.from('paint_item_summaries').select('*'))).find((x: { sample_name: string }) => x.sample_name.includes('4kg'));
  await rows(office.rpc('classify_paint_item', {
    p_item_key: small.item_key, p_sample_name: small.sample_name, p_product_id: 102, p_kind: 'セット', p_size_value: 4, p_size_unit: 'kg',
    p_color: null, p_gloss: null, p_skip_price: false, p_excluded_reason: null,
  }));
  await open(page);
  const dialog = await enterCost(page);
  const unitPrice = dialog.getByLabel('1kgあたり（円）');
  await expect(unitPrice).toHaveValue('1000'); // 100㎡ × 0.15 × 2 回 = 30kg
  await expect(dialog).toContainText('必要な量 30kg ÷ 15kg/セット ＝ 2セット→ 搬入 2セット');
  await expect(dialog).toContainText('に合う容量');
  await dialog.getByLabel('塗る面積（㎡）').fill('10');
  await expect(unitPrice).toHaveValue('2000'); // 3kg なので 4kg セット
  await expect(dialog).toContainText('必要な量 3kg ÷ 4kg/セット ＝ 0.75セット→ 搬入 1セット');
  await dialog.getByRole('combobox', { name: '仕入単価（税抜）' }).selectOption('セット:15kg');
  await expect(unitPrice).toHaveValue('1000');
  await dialog.getByLabel('塗り回数').fill('1');
  await expect(unitPrice).toHaveValue('1000');
  await expect(dialog).not.toContainText('に合う容量');
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costRow(page)).toContainText('必要な量 1.5kg ÷ 15kg/セット ＝ 0.1セット→ 搬入 1セット');
  await expect(costRow(page)).toContainText('塗料代（搬入する分）¥15,000うち使う量の分¥1,500');
  await expect(page.getByTestId('cost-materials')).toContainText('上塗B 15kg1セット ¥15,000');
  await save(page);
  expect(await savedCosts(1)).toMatchObject([{ paint_area: 10, steps: [{ is_auto_package: false, unit_price: 1000, packages: [{ size_value: 15 }] }] }]);
});

test('同じ塗料を使う小さい行は、缶を合わせて数え、量で分けた金額を負担する', async ({ page }) => {
  await seed();
  await open(page);
  const dialog = await enterCost(page);
  await dialog.getByLabel('塗る面積（㎡）').fill('10'); // 3kg。15kg セットを 1 つ
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('塗料代（搬入する分）¥15,000');
  await dialog.getByRole('button', { name: '反映する' }).click();
  await page.getByLabel('行を選択', { exact: true }).first().click();
  await page.getByRole('button', { name: '選択した行を複製' }).click();
  await expect(costTotal(page)).toContainText('2行中2行を集計');
  await expect(page.getByTestId('cost-materials')).toContainText('上塗B 15kg1セット ¥15,000');
  await expect(costRow(page)).toContainText('塗料代（この行の分）¥7,500');
  await costRow(page).getByRole('button', { name: '原価を直す' }).click();
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('この行だけなら ¥15,000');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await save(page);
  expect((await savedCosts(1)).map((c) => c.steps[0].auto_options.length)).toEqual([1, 1]);
});

test('足りないものと費用なし、承認依頼のあとの見え方', async ({ page }) => {
  await seed();
  await open(page);
  await costRow(page).getByRole('button', { name: '原価を入れる' }).click();
  const dialog = page.getByRole('dialog', { name: '材料原価の入力' });
  await dialog.getByRole('button', { name: '工程を足す' }).click();
  await dialog.getByLabel('製品').fill('[テスト塗料] 下塗A'); // 使用量も仕入もない製品
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('足りないもの: 使用量・単価');
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costTotal(page)).toContainText('計算できない行が1行');
  await costRow(page).getByRole('button', { name: '原価を直す' }).click();
  await dialog.getByLabel('使う値').fill('0.2');
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('1回あたりか合計か');
  await dialog.getByLabel('値の数え方').selectOption('1回あたり');
  await dialog.getByLabel('1kgあたり（円）').fill('6000'); // 100㎡ × 1,200 円 = 金額を超える
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('費用が金額を超えています');
  await dialog.getByLabel('塗る面積（㎡）').fill('50');
  await expect(dialog.getByTestId('cost-dialog-result')).toContainText('¥60,000');
  await dialog.getByRole('button', { name: '反映する' }).click();
  await save(page);
  expect(await savedCosts(1)).toMatchObject([{ paint_area: 50, steps: [{ is_manual_price: true, is_manual_usage: true, unit_price: 6000 }] }]);

  await costRow(page).getByRole('button', { name: '原価を直す' }).click();
  await dialog.getByLabel(/費用なし/).check();
  await dialog.getByRole('button', { name: '反映する' }).click();
  await expect(costRow(page)).toContainText('費用なし（手間だけ）');
  await expect(costRow(page)).toContainText('3.3 人工');
  await save(page);
  expect(await savedCosts(1)).toMatchObject([{ is_no_cost: true, steps: [] }]);

  // 承認者は一覧から行を選んで見られるが、変えられない
  await page.getByRole('button', { name: '承認依頼', exact: true }).click();
  const submit = page.getByRole('dialog').last();
  await submit.getByRole('combobox').selectOption({ label: '管理 一郎' });
  await submit.getByRole('button', { name: '申請する' }).click();
  await expect(page.getByText('編集ロック中')).toBeVisible();
  await costTotal(page).getByRole('button', { name: '行ごとの一覧' }).click();
  await costTotal(page).getByRole('button', { name: /外壁塗装/ }).click();
  await expect(costRow(page)).toContainText('費用なし（手間だけ）');
  await expect(costRow(page).getByRole('button')).toHaveCount(0);
});

test('複製・行のコピー・取込で原価を写し、最新の単価に更新する', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seed();
  await open(page);
  const dialog = await enterCost(page);
  await dialog.getByRole('button', { name: '反映する' }).click();
  await save(page);

  // 仕入単価が上がっても、更新するまで見積の原価は変わらない。複製した見積でも同じ
  await rows(db.from('SupplierLedgerEntries').insert([ledger(1, 18000)]));
  await page.getByRole('button', { name: '一覧に戻る' }).click();
  await page.getByRole('button', { name: '複製', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: '見積書 編集' })).toBeVisible();
  await cell(page).click();
  await expect(costRow(page)).toContainText('¥30,000');
  await costTotal(page).getByRole('button', { name: '全部の行を最新の単価に' }).click();
  const ask = page.getByRole('dialog', { name: '最新の単価に更新しますか？' });
  await expect(ask).toContainText('1件の単価が変わり、費用は ¥30,000 から ¥36,000');
  await ask.getByRole('button', { name: '更新する' }).click();
  await expect(costRow(page)).toContainText('¥36,000');
  await costRow(page).getByRole('button', { name: 'この行を最新の単価に' }).click();
  await expect(page.getByText('変わる単価はありません', { exact: false })).toBeVisible();

  // 行のコピー: クリップボードに単価は入らず、同じタブで貼れば原価も付く
  await page.locator('[data-estimate-undo-scope] [draggable="true"]').first().click();
  await page.keyboard.press('Control+c');
  const clip = await page.evaluate(async () => {
    const [entry] = await navigator.clipboard.read();
    return Promise.all(entry.types.map(async (type) => (await entry.getType(type)).text()));
  });
  const copied = decodeURIComponent(clip.join('\n').replace(/%(?![0-9A-F]{2})/g, ''));
  expect(copied).toContain('外壁塗装');
  expect(copied).not.toMatch(/上塗B|18000|unit_price":1200/);
  await page.keyboard.press('Control+v');
  await expect(costTotal(page)).toContainText('2行中2行を集計');
  await expect(costTotal(page)).toContainText('¥72,000');

  // 過去見積からの取込（元の見積の単価のまま）
  await page.getByRole('button', { name: '過去見積から取込' }).click();
  const picker = page.getByRole('dialog', { name: '過去見積から明細を取込' });
  await picker.getByRole('button', { name: /261201-0001-001/ }).click();
  await picker.getByRole('button', { name: /選択した工種を取込む/ }).click();
  await expect(costTotal(page)).toContainText('3行中3行を集計');
  await expect(costTotal(page)).toContainText('¥102,000');
  await save(page);
  const [copy] = await rows(db.from('estimates').select('id').neq('id', 1));
  expect((await savedCosts(copy.id)).map((c) => c.steps[0].unit_price).sort()).toEqual([1000, 1200, 1200]);
  expect((await savedCosts(1))[0].steps[0].unit_price).toBe(1000);
});
