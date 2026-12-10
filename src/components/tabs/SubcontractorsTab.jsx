import React from 'react';
import { Building2 } from 'lucide-react';
import SubcontractorMasterSection from './SubcontractorMasterSection';

/**
 * 協力業者タブ。下請け会社マスタ（docs/specs/subcontractors.md §5.2）を、従業員タブから分けて置く。
 * 現場ごとの契約（常用／請負）は、工事詳細の実績入力にある「協力業者の契約」で扱う。
 */
const SubcontractorsTab = ({ isLoading, subcontractorOps }) => (
    <div className={`p-6 bg-slate-50 min-h-[500px] ${isLoading ? 'opacity-50 pointer-events-none' : ''}`}>
        <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
                <Building2 className="text-orange-500" /> 協力業者
            </h2>
            <p className="text-xs text-slate-500 mt-1">
                現場ごとの契約（常用／請負）は、各現場の工事詳細「実績入力」にある「協力業者の契約」で登録します。
            </p>
        </div>
        {subcontractorOps && <SubcontractorMasterSection subcontractorOps={subcontractorOps} />}
    </div>
);

export default React.memo(SubcontractorsTab);
