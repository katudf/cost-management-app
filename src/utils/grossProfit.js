import { SUPPLIER_LEDGER_ENTRY_TYPE, SUPPLIER_LEDGER_OUTSOURCE_ELEMENT } from './constants';
import { floorYen } from './yenRounding';

/**
 * 現場の粗利（docs/design.md「粗利」）。
 *   粗利 = 契約金額（税抜） − 原価
 *   原価 = 労務費（移動を含む） + 協力業者費 + 仕入先台帳の仕入（税抜）
 * 予測損益（目標工数との差）とは別のもの。管理者・事務の画面だけで使う。
 */

/**
 * 仕入先台帳の行を、原価に入れる金額（税抜）に集計する。支払（振込・現金など）は仕入と重なるので数えない。
 * 税抜が空の行は 税込 − 消費税 で補い、それも無ければ金額不明として件数だけ返す。
 * @param {Array<{entry_type: string, cost_element?: string|null, amount_excl_tax?: number|null, amount_incl_tax?: number|null, tax_amount?: number|null}>} rows
 * @returns {{count: number, materialCost: number, outsourceCost: number, unknownCount: number}}
 */
export function summarizeLedgerCosts(rows) {
    const result = { count: 0, materialCost: 0, outsourceCost: 0, unknownCount: 0 };
    (rows || []).filter(r => r.entry_type === SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE).forEach(r => {
        result.count += 1;
        const amount = r.amount_excl_tax ?? (r.amount_incl_tax == null ? null : Number(r.amount_incl_tax) - Number(r.tax_amount || 0));
        if (amount == null) {
            result.unknownCount += 1;
        } else if (r.cost_element === SUPPLIER_LEDGER_OUTSOURCE_ELEMENT) {
            result.outsourceCost += Number(amount);
        } else {
            result.materialCost += Number(amount);
        }
    });
    return result;
}

/**
 * 粗利を求める。
 * 台帳の「外注費」は、アプリに入れた協力業者費と同じ支払いのことが多い。二重に数えないよう、
 * 協力業者費があるときは台帳の外注費を入れず（isOutsourceExcluded）、無いときだけ外注費として使う。
 * 契約金額が未入力か、原価がまだ無いときは profit を null にする（契約金額がまるごと粗利に見えないように）。
 * @param {{contractAmount: number|null|undefined, laborCost: number, subcontractorCost: number, ledger: ReturnType<typeof summarizeLedgerCosts>}} params
 */
export function calcGrossProfit({ contractAmount, laborCost, subcontractorCost, ledger }) {
    const isOutsourceExcluded = subcontractorCost > 0 && ledger.outsourceCost !== 0;
    const subcontractTotal = subcontractorCost > 0 ? subcontractorCost : ledger.outsourceCost;
    const totalCost = Math.round(laborCost + subcontractTotal + ledger.materialCost);
    const hasCost = totalCost !== 0;
    const profit = contractAmount == null || !hasCost ? null : contractAmount - totalCost;
    return {
        subcontractTotal,
        totalCost,
        hasCost,
        isOutsourceExcluded,
        profit,
        // 粗利率（%、小数第1位）
        rate: profit == null || !(contractAmount > 0) ? null : Math.round((profit / contractAmount) * 1000) / 10,
    };
}

/**
 * 見積の税込合計から税抜合計を戻す。税込 = 税抜 + floor(税抜 × 税率) で作られている（supabaseEstimates.js の calcTotals）。
 * @param {number} total 税込合計
 * @param {number} taxRate 税率（0.1 など）
 * @returns {number}
 */
export function subtotalFromTotal(total, taxRate) {
    const rate = Number(taxRate) || 0;
    const base = Math.round(Number(total) / (1 + rate));
    for (const candidate of [base, base + 1, base - 1]) {
        if (candidate + floorYen(candidate * rate) === Number(total)) return candidate;
    }
    return base;
}
