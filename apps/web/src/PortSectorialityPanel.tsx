import { useEffect, useState } from 'react'
import EChart from './EChart'
import './PortSectorialityPanel.css'
import { parseSectorFrequencyGrid, PortMatrixSectoriality, PortSectorialityResult, sectorLabels } from './portSectoriality'

export function SectorFrequencyGrid({ values, onApply }: { values: number[]; onApply: (values: number[]) => void }) {
  const [draft, setDraft] = useState(values.join(', '))
  const [error, setError] = useState('')
  useEffect(() => { setDraft(values.join(', ')); setError('') }, [values])
  return <div className="sector-frequency-grid">
    <label>导纳与扇形性频率 / Hz<textarea aria-label="扇形性频率网格" rows={3} value={draft} onChange={event => setDraft(event.target.value)} style={{ width: '100%', boxSizing: 'border-box' }}/></label>
    <button type="button" onClick={() => {
      try { const parsed = parseSectorFrequencyGrid(draft); onApply(parsed); setError('') }
      catch (reason) { setError(reason instanceof Error ? reason.message : '频率格式错误') }
    }}>应用频率网格</button>
    {error && <p role="alert" className="error">{error}</p>}
    <p className="scope-note">应用后请重新运行分析。最多200点，用逗号或空格分隔；频点之间不自动推断。</p>
  </div>
}

function RangePlot({ evidence, name }: { evidence: PortMatrixSectoriality; name: string }) {
  const option = {
    animation: false,
    grid: { left: 45, right: 15, top: 25, bottom: 35 },
    tooltip: { trigger: 'item' },
    xAxis: { type: 'value', name: 'Re', min: -1.1, max: 1.1, interval: .5, axisLabel: { showMinLabel: false, showMaxLabel: false }, axisLine: { onZero: true } },
    yAxis: { type: 'value', name: 'Im', min: -1.1, max: 1.1, interval: .5, axisLabel: { showMinLabel: false, showMaxLabel: false }, axisLine: { onZero: true } },
    series: [
      { name: '数值域边界采样（仅供绘图）', type: 'line', data: evidence.numerical_range, symbol: 'none', lineStyle: { color: '#0b7f7a', width: 2 } },
      { name: '原点', type: 'scatter', data: [[0, 0]], symbolSize: 9, itemStyle: { color: '#ad563e' } },
    ],
  }
  return <div style={{ flex: '1 1 300px', width: '100%', maxWidth: 360 }}>
    <h3>{name}：{sectorLabels[evidence.classification]}</h3>
    <EChart option={option} style={{ height: 360 }}/>
    <p className="scope-note">归一化分离裕度包络 [{evidence.normalized_lower_bound.toExponential(3)}, {evidence.normalized_upper_bound.toExponential(3)}]，容差 {evidence.normalized_tolerance.toExponential(1)}。</p>
  </div>
}

export default function PortSectorialityPanel({ data }: { data: PortSectorialityResult }) {
  const [selectedFrequency, setSelectedFrequency] = useState(data.points[0].frequency_hz)
  const selected = data.points.find(point => point.frequency_hz === selectedFrequency) ?? data.points[0]
  const counts = data.counts.converter
  return <section className="panel port-sectoriality-panel" data-testid="port-sectoriality-results">
    <h2>端口导纳扇形性检验</h2>
    <p className="scope-note">{data.scope}</p>
    <div className="evidence-strip">
      <div><small>变流器：严格扇形</small><b>{counts['strict-sectorial']} 个频点</b></div>
      <div><small>变流器：非扇形</small><b>{counts['non-sectorial']} 个频点</b></div>
      <div><small>边界 / 退化 / 待定</small><b>{counts.boundary + counts.degenerate + counts.indeterminate} 个频点</b></div>
    </div>
    <label>查看数值域的频率 <select aria-label="数值域频率" value={selected.frequency_hz} onChange={event => setSelectedFrequency(Number(event.target.value))}>
      {data.points.map(point => <option key={point.frequency_hz} value={point.frequency_hz}>{point.frequency_hz} Hz</option>)}
    </select></label>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}>
      <RangePlot evidence={selected.converter} name="变流器导纳 Yc"/>
      <RangePlot evidence={selected.network_impedance} name="网络阻抗 Znet"/>
    </div>
    <p className="scope-note">{data.normalization} 红点为原点；边界采样图不参与分类。分类依据是旋转 Hermitian 矩阵的分离裕度包络。电流方向：Yc 为流入变流器，Znet 为流入网络；坐标为全局同步 dq。</p>
    <details open><summary>逐频率分类与证据</summary>
      <div className="table-scroll" style={{ maxHeight: 420, overflow: 'auto' }}><table>
        <thead><tr><th>频率 / Hz</th><th>变流器 Yc</th><th>Yc 裕度下界 / 上界</th><th>网络 Znet</th><th>Znet 裕度下界 / 上界</th></tr></thead>
        <tbody>{data.points.map(point => <tr key={point.frequency_hz}>
          <td>{point.frequency_hz}</td><td>{sectorLabels[point.converter.classification]}</td>
          <td>{point.converter.normalized_lower_bound.toExponential(3)} / {point.converter.normalized_upper_bound.toExponential(3)}</td>
          <td>{sectorLabels[point.network_impedance.classification]}</td>
          <td>{point.network_impedance.normalized_lower_bound.toExponential(3)} / {point.network_impedance.normalized_upper_bound.toExponential(3)}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
  </section>
}
