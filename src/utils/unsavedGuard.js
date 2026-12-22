/**
 * 保存していない入力があるまま移動しようとしたときの、確認の文。
 * @param {string[]} labels 入力のある画面の名前（同じ名前は 1 つにまとめる）
 */
export const unsavedGuardMessage = (labels) => {
    const names = [...new Set(labels.filter(Boolean))].map(name => `「${name}」`).join('');
    return `${names ? `${names}に` : ''}保存していない変更があります。このまま移動すると、変更した内容は失われます。`;
};
