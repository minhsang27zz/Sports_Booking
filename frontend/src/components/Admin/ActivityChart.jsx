import React, { useState } from 'react';
import {
  ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend
} from 'recharts';

const CustomTooltip = ({ active, payload, label }) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-[#1a1d27] border border-white/10 rounded-lg p-3 shadow-xl text-sm">
        <p className="text-gray-400 mb-1 font-medium">{label}</p>
        {payload.map((p, i) => (
          <p key={i} style={{ color: p.color }} className="font-semibold">
            {p.name}: {p.name === 'Doanh thu (VNĐ)' ? `${(p.value / 1000000).toFixed(1)}M` : p.value}
          </p>
        ))}
      </div>
    );
  }
  return null;
};

const ActivityChart = ({ data }) => {
  const [period, setPeriod] = useState('7 ngày qua');
  const periods = ['7 ngày qua', '30 ngày qua', '3 tháng'];

  return (
    <div>
      {/* Legend */}
      <div className="flex items-center gap-6 mb-4">
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-full bg-[#2ecc71] inline-block"></span>
          <span className="text-gray-400 text-xs">Lượt đặt</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-full bg-[#3399ff] inline-block"></span>
          <span className="text-gray-400 text-xs">Doanh thu (VNĐ)</span>
        </div>
      </div>

      <div className="h-[220px]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.06)" />
            <XAxis
              dataKey="name"
              axisLine={false}
              tickLine={false}
              tick={{ fill: '#6b7280', fontSize: 11 }}
              dy={8}
            />
            <YAxis
              yAxisId="left"
              axisLine={false}
              tickLine={false}
              tick={{ fill: '#6b7280', fontSize: 11 }}
              width={35}
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              axisLine={false}
              tickLine={false}
              tick={{ fill: '#6b7280', fontSize: 11 }}
              tickFormatter={(v) => `${(v / 1000000).toFixed(0)}M`}
              width={40}
            />
            <Tooltip content={<CustomTooltip />} />
            <Bar
              yAxisId="left"
              dataKey="visits"
              name="Lượt đặt"
              fill="#2ecc71"
              fillOpacity={0.8}
              radius={[3, 3, 0, 0]}
              maxBarSize={18}
            />
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="revenue"
              name="Doanh thu (VNĐ)"
              stroke="#3399ff"
              strokeWidth={2}
              dot={{ fill: '#3399ff', r: 3, strokeWidth: 0 }}
              activeDot={{ r: 5, fill: '#3399ff' }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default ActivityChart;
