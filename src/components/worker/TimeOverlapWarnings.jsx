import React from 'react';
import { AlertCircle } from 'lucide-react';

/**
 * 作業時間の重複の警告。
 */
export default function TimeOverlapWarnings({ warnings }) {
    return (
        <div className="bg-red-50 border-2 border-red-200 rounded-xl px-3 py-2.5 mb-2">
            <div className="text-[10px] font-bold text-red-600 mb-1.5 flex items-center gap-1">
                <AlertCircle size={12} /> 作業時間の重複があります
            </div>
            <div className="flex flex-col gap-1">
                {warnings.map(w => (
                    <div key={w.key} className="text-[11px] font-bold text-red-700 bg-red-100 px-2 py-1.5 rounded-lg">
                        {w.message}
                    </div>
                ))}
            </div>
        </div>
    );
}
