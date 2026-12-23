/**
 * 仕入先台帳の品名と塗料製品の振り分けに使う関数（docs/specs/paint-from-ledger.md）。
 *
 * 品名のキー（item_key）は DB の paint_item_key() だけが作る。ここでは作らない。
 */
import { PAINT_ITEM_STATUS, PAINT_PACKAGE_KIND, PAINT_SIZE_UNIT } from './constants';
import { truncateYen } from './yenRounding';

const KIND_ORDER = Object.values(PAINT_PACKAGE_KIND);

/** 「塗料 18kg」。容量が台帳に無いものは「塗料 容量不明」 */
export const formatPaintPackage = ({ kind, size_value: value, size_unit: unit }) =>
    `${kind} ${value == null ? '容量不明' : `${Number(value)}${unit}`}`;

/** 最新の単価の 1kg あたり（円未満切り捨て）。容量が kg のときだけ */
export const pricePerKg = ({ latest_price: price, size_value: value, size_unit: unit }) =>
    (price == null || !value || unit !== PAINT_SIZE_UNIT.KG ? null : truncateYen(Number(price) / Number(value)));

/** 容量の並び: 種類 → 大きい順 → 容量不明 */
export const comparePaintPackages = (a, b) =>
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || String(a.size_unit ?? '~').localeCompare(String(b.size_unit ?? '~'))
    || Number(b.size_value ?? 0) - Number(a.size_value ?? 0);

/** 一覧に出す容量としてどちらを選ぶか: 硬化剤・粉末より塗料・セット、次に仕入の行の多いもの */
const isBetterMain = (price, current) => {
    const isBase = ({ kind }) => kind === PAINT_PACKAGE_KIND.PAINT || kind === PAINT_PACKAGE_KIND.SET;
    if (isBase(price) !== isBase(current)) return isBase(price);
    return price.line_count > current.line_count;
};

/** 製品 id → { packages（並び順）, main（一覧に出す容量）, purchasedInYear } */
export const groupPricesByProduct = (prices) => {
    const map = new Map();
    for (const price of prices) {
        const entry = map.get(price.product_id) ?? { packages: [], main: null, purchasedInYear: false };
        entry.packages.push(price);
        if (price.latest_price != null && (!entry.main || isBetterMain(price, entry.main))) entry.main = price;
        entry.purchasedInYear ||= price.purchased_in_year;
        map.set(price.product_id, entry);
    }
    for (const entry of map.values()) entry.packages.sort(comparePaintPackages);
    return map;
};

const SIZE = /(?<![0-9A-Za-z.-])(\d+(?:\.\d+)?)\s*(kgs?|ks|k|ml|cc|l|g)(?![a-z0-9])/gi;
const GLOSS = /[357]分(?:艶|つや|ツヤ)有?り?|半(?:艶|つや|ツヤ)|(?:艶|つや|ツヤ)(?:消し?|有り?)/;
const KIND_WORDS = [
    [/硬化剤|コウカザイ/, PAINT_PACKAGE_KIND.HARDENER],
    [/粉[末体]|パウダー/, PAINT_PACKAGE_KIND.POWDER],
    [/塗料液|シュザイ|主剤|基剤/, PAINT_PACKAGE_KIND.PAINT],
    [/セット|set/i, PAINT_PACKAGE_KIND.SET],
];

const parseSize = (text) => {
    const last = [...text.matchAll(SIZE)].pop();
    if (!last) return { size_value: null, size_unit: null };
    const value = Number(last[1]);
    const unit = last[2].toLowerCase();
    if (!(value > 0)) return { size_value: null, size_unit: null };
    if (unit === 'l') return { size_value: value, size_unit: PAINT_SIZE_UNIT.L };
    if (unit === 'ml' || unit === 'cc') return { size_value: value, size_unit: PAINT_SIZE_UNIT.ML };
    return { size_value: unit === 'g' ? value / 1000 : value, size_unit: PAINT_SIZE_UNIT.KG };
};

const parseGloss = (text) => {
    const found = text.match(GLOSS)?.[0].replace(/つや|ツヤ/, '艶');
    if (!found) return '';
    if (found.startsWith('艶消')) return '艶消し';
    if (found.startsWith('艶有')) return '艶有り';
    return found.replace(/有?り?$/, '');
};

/** 品名から容量・種類・艶を読み取る。body は、それらと空白を除いた残り（製品名と色） */
export const parsePaintItemName = (name) => {
    const text = (name || '').normalize('NFKC');
    const compact = text.replace(/\s/g, '');
    let body = text.replace(SIZE, '').replace(/\s/g, '').replace(GLOSS, '');
    for (const [pattern] of KIND_WORDS) body = body.replace(pattern, '');
    return {
        ...parseSize(text),
        kind: KIND_WORDS.find(([pattern]) => pattern.test(compact))?.[1] ?? null,
        gloss: parseGloss(compact),
        body,
    };
};

const bigrams = (text) => {
    const counts = new Map();
    for (let i = 0; i < text.length - 1; i += 1) {
        const pair = text.slice(i, i + 2);
        counts.set(pair, (counts.get(pair) ?? 0) + 1);
    }
    return counts;
};

/** 2 文字ずつの重なりで測る似ている度合い（0〜1） */
const similarity = (a, b) => {
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
    const left = bigrams(a);
    let shared = 0;
    for (const [pair, count] of bigrams(b)) shared += Math.min(count, left.get(pair) ?? 0);
    return (2 * shared) / (a.length + b.length - 2);
};

const MIN_SIMILARITY = 0.5;

/** 色の候補: 似た品名で色が始まる位置まで同じ文字なら、そこから後ろを色とみる */
const guessColor = (body, match) => {
    const color = (match.item.color || '').replace(/\s/g, '');
    const at = color ? match.body.indexOf(color) : -1;
    return at > 0 && body.startsWith(match.body.slice(0, at)) ? body.slice(at) : '';
};

/**
 * 振り分け済みの品名から候補を探す関数を作る（品名の読み取りを使い回すため、まとめて準備する）
 * @param {Array<object>} items paint_item_summaries の行
 * @returns {(item: object) => null | { status, product_id, product_name, kind, size_value, size_unit, gloss, color, excluded_reason, matched_name }}
 */
export const createPaintItemSuggester = (items) => {
    const known = items
        .filter((item) => item.status !== PAINT_ITEM_STATUS.UNCLASSIFIED)
        .map((item) => ({ item, body: parsePaintItemName(item.sample_name).body }));
    return (target) => {
        const parsed = parsePaintItemName(target.sample_name);
        const scored = known
            .filter((entry) => entry.item.item_key !== target.item_key)
            .map((entry) => ({ ...entry, score: similarity(parsed.body, entry.body) }))
            .filter((entry) => entry.score >= MIN_SIMILARITY)
            .sort((a, b) => b.score - a.score);
        const best = scored[0];
        if (!best) return null;
        const { item } = best;
        const base = { status: item.status, matched_name: item.sample_name };
        if (item.status === PAINT_ITEM_STATUS.EXCLUDED) return { ...base, excluded_reason: item.excluded_reason };
        return {
            ...base,
            product_id: item.product_id,
            product_name: item.product_name,
            kind: parsed.kind ?? item.kind,
            size_value: parsed.size_value,
            size_unit: parsed.size_unit,
            gloss: parsed.gloss,
            // 一番似た品名に色が無いこともある（硬化剤など）ので、同じ製品の色のある品名から読む
            color: scored.reduce((found, entry) => found || (entry.item.product_id === item.product_id ? guessColor(parsed.body, entry) : ''), ''),
        };
    };
};
