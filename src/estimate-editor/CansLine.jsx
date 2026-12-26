import React from 'react';
import { requiredCans } from './estimateCost';

const num = (n) => n.toLocaleString('ja-JP', { maximumFractionDigits: 2 });

/** 工程に必要な塗料の量と、搬入する缶数。面積か使用量が決まっていなければ何も出さない */
const CansLine = ({ step, area }) => {
  const need = requiredCans(step, area);
  if (!need) return null;
  return (
    <span className="block text-slate-600">
      必要な量 {num(need.value)}{need.measure}
      {need.carry == null ? '（容量を選ぶと缶数が出ます）' : (
        <> ÷ {num(need.size)}{need.measure}/{need.counter} ＝ {num(need.cans)}{need.counter}<strong className="ml-1 whitespace-nowrap text-slate-800">→ 搬入 {num(need.carry)}{need.counter}</strong></>
      )}
    </span>
  );
};

export default CansLine;
