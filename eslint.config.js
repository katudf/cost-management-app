// ESLint の設定。今はアクセシビリティ（jsx-a11y）の確認だけに使う（docs/roadmap.md P0-3）。
// ルールはすべて警告にしており、CI は警告があっても失敗しない。件数は CI のログで確かめる。
import jsxA11y from 'eslint-plugin-jsx-a11y';

// recommended で有効なルールだけを、警告に下げて使う
const a11yWarnRules = Object.fromEntries(
    Object.entries(jsxA11y.flatConfigs.recommended.rules)
        .filter(([, setting]) => (Array.isArray(setting) ? setting[0] : setting) !== 'off')
        .map(([rule, setting]) => [rule, Array.isArray(setting) ? ['warn', ...setting.slice(1)] : 'warn']),
);

// コード中の `eslint-disable-line react-hooks/exhaustive-deps` が「ルールが無い」エラーにならないよう、
// 何もしない同名ルールだけを登録する（React Hooks のルール自体は今は使わない）
const reactHooksStub = { rules: { 'exhaustive-deps': { create: () => ({}) } } };

export default [
    {
        ignores: ['dist/**', 'dev-dist/**', 'node_modules/**', 'scratch/**', '.claude/**', 'supabase/**'],
    },
    {
        // .ts は JSX を含まない utils だけで、.tsx は無いので対象外（.tsx を作るときは typescript-eslint のパーサーを入れて足す）
        files: ['src/**/*.{js,jsx}'],
        plugins: { 'jsx-a11y': jsxA11y, 'react-hooks': reactHooksStub },
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        linterOptions: { reportUnusedDisableDirectives: 'off' },
        rules: a11yWarnRules,
    },
];
