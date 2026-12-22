/**
 * フォームの値が開いたときから変わったか。null・undefined・空文字は同じ（未入力）とみなす。
 * @param {object} initial 開いたときの値
 * @param {object} current 今の値
 * @param {string[]} [ignoreKeys] 利用者の入力ではない項目
 */
export const isFormChanged = (initial, current, ignoreKeys = []) => {
    const keys = new Set([...Object.keys(initial), ...Object.keys(current)]);
    return [...keys].some(key => !ignoreKeys.includes(key)
        && JSON.stringify(initial[key] ?? '') !== JSON.stringify(current[key] ?? ''));
};

/**
 * 保存していない入力があるまま移動しようとしたときの、確認の文。
 * @param {string[]} labels 入力のある画面の名前（同じ名前は 1 つにまとめる）
 */
export const unsavedGuardMessage = (labels) => {
    const names = [...new Set(labels.filter(Boolean))].map(name => `「${name}」`).join('');
    return `${names ? `${names}に` : ''}保存していない変更があります。このまま移動すると、変更した内容は失われます。`;
};
