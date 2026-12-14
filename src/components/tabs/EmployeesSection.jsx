import React from 'react';
import { Users, CalendarCheck } from 'lucide-react';

/** 従業員タブの中のタブ（?tab=workers&sub=paid_leave で有給を開く） */
export const EMPLOYEES_SUB_TAB = { LIST: 'list', PAID_LEAVE: 'paid_leave' };
export const EMPLOYEES_SUB_TAB_KEYS = Object.values(EMPLOYEES_SUB_TAB);

const SUB_TABS = [
    { key: EMPLOYEES_SUB_TAB.LIST, label: '名簿', Icon: Users },
    { key: EMPLOYEES_SUB_TAB.PAID_LEAVE, label: '有給', Icon: CalendarCheck },
];

/** 従業員タブ: 名簿（WorkersTab）と有給（PaidLeaveTab）を切り替える */
export default function EmployeesSection({ subTab, onSubTabChange, children }) {
    return (
        <div>
            <div className="px-6 pt-4 bg-slate-50">
                <div className="inline-flex gap-1 bg-white p-1 rounded-xl border border-slate-200 shadow-sm" role="tablist" aria-label="従業員の中のタブ">
                    {SUB_TABS.map(({ key, label, Icon }) => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-selected={subTab === key}
                            onClick={() => onSubTabChange(key)}
                            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition ${subTab === key ? 'bg-blue-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}
                        >
                            <Icon size={16} /> {label}
                        </button>
                    ))}
                </div>
            </div>
            {children}
        </div>
    );
}
