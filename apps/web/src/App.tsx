import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts/core'
import { LineChart, ScatterChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  ToolboxComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import {
  Activity,
  BookOpenCheck,
  CircleCheck,
  Download,
  Gauge,
  Grid3X3,
  Network,
  Play,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react'
import { AnalysisResult, Fig8ScenarioId, runAnalysis } from './api'
import EChart from './EChart'
import Fig8SensitivityPanel from './Fig8SensitivityPanel'
import WorkspaceOverview, { AnalysisWorkspace } from './WorkspaceOverview'
import type { CaseWorkspace, IncomingCase } from './caseImport'

const ReducedOrderWorkbench = lazy(() => import('./ReducedOrderWorkbench'))
const ParameterDomainComparison = lazy(() => import('./ParameterDomainComparison'))
const AverageDQWorkbench = lazy(() => import('./AverageDQWorkbench'))

echarts.use([
  LineChart,
  ScatterChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  ToolboxComponent,
  TooltipComponent,
  CanvasRenderer,
])

const scenarios: Array<{ id: Fig8ScenarioId; label: string; damping: number }> = [
  { id: 'fig8_D_0p05', label: 'Fig. 8 低阻尼失稳工况', damping: 0.05 },
  { id: 'fig8_D_0p5', label: 'Fig. 8 高阻尼稳定工况', damping: 0.5 },
]

const markZero = {
  silent: true,
  symbol: 'none',
  lineStyle: { color: '#9b6654', type: 'dashed' },
  data: [{ yAxis: 0, name: '判定边界' }],
}

function contiguousBands(frequencies: number[], coverage: string[], target: string) {
  const bands: Array<[number, number]> = []
  let start: number | null = null
  frequencies.forEach((frequency, index) => {
    if (coverage[index] === target && start === null) start = frequency
    const closes = start !== null && (coverage[index] !== target || index === frequencies.length - 1)
    if (closes) {
      const endIndex = coverage[index] === target ? index : Math.max(0, index - 1)
      bands.push([start as number, frequencies[endIndex]])
      start = null
    }
  })
  return bands
}

function nearestFrequencyIndex(frequencies: number[], target: number) {
  return frequencies.reduce((best, value, index) => (
    Math.abs(value - target) < Math.abs(frequencies[best] - target) ? index : best
  ), 0)
}

function App() {
  const [workspaceMode, setWorkspaceMode] = useState<'overview' | AnalysisWorkspace>('overview')
  const [incomingCase, setIncomingCase] = useState<IncomingCase | null>(null)
  const [scenarioId, setScenarioId] = useState<Fig8ScenarioId>('fig8_D_0p5')
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const analysisRequest = useRef(0)
  const selectedScenario = scenarios.find(value => value.id === scenarioId) ?? scenarios[1]
  const stable = result?.summary.closed_loop_reference === 'stable'
  const workspaces = [
    { id: 'overview' as const, icon: Gauge, label: '任务总览', description: '选择分析任务' },
    { id: 'paper' as const, icon: BookOpenCheck, label: '判据核查', description: '复算论文图 8' },
    { id: 'comparison' as const, icon: Grid3X3, label: '参数域评估', description: '比较判据与特征根' },
    { id: 'model' as const, icon: Network, label: '网络建模', description: '拓扑校核与低频模态' },
    { id: 'average-dq' as const, icon: Activity, label: '设备与控制', description: '平均值 dq 模型' },
  ]
  const activeWorkspace = workspaces.find(workspace => workspace.id === workspaceMode) ?? workspaces[0]

  const gainChart = useMemo(() => {
    if (!result) return {}
    const scan = result.frequency_scan
    const uncoveredBands = contiguousBands(scan.frequencies_hz, scan.coverage, 'uncovered')
    const dominantIndex = nearestFrequencyIndex(scan.frequencies_hz, result.summary.reproduced_dominant_oscillation_hz)
    const uncovered = scan.frequencies_hz
      .map((frequency, index) => scan.coverage[index] === 'uncovered' ? [frequency, 0] : null)
      .filter(Boolean)
    return {
      animationDuration: 450,
      grid: { left: 64, right: 24, top: 42, bottom: 76 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross', snap: true } },
      toolbox: {
        top: 0, right: 8,
        feature: { dataZoom: { yAxisIndex: 'none' }, restore: {}, saveAsImage: { name: 'Fig8-小增益条件裕度', pixelRatio: 2 } },
      },
      dataZoom: [
        { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
        { type: 'slider', xAxisIndex: 0, filterMode: 'none', bottom: 12, height: 16, showDetail: false },
      ],
      xAxis: { type: 'log', name: '频率 / Hz', nameLocation: 'middle', nameGap: 32 },
      yAxis: { type: 'value', name: '增益裕度' },
      series: [
        {
          name: 'σmin(Ynet) − σmax(Yc)', type: 'line', symbol: 'none',
          lineStyle: { width: 2.2, color: '#58736f' },
          data: scan.frequencies_hz.map((frequency, index) => [frequency, scan.gain_margin[index]]),
          markLine: markZero,
          markArea: {
            silent: true,
            label: { show: false },
            itemStyle: { color: 'rgba(173, 86, 62, .09)' },
            data: uncoveredBands.map(([start, end]) => [{ xAxis: start }, { xAxis: end }]),
          },
          markPoint: {
            symbol: 'pin', symbolSize: 38,
            itemStyle: { color: '#ad563e' },
            label: { formatter: '主导模态', fontSize: 9 },
            data: [{ coord: [scan.frequencies_hz[dominantIndex], scan.gain_margin[dominantIndex]] }],
          },
        },
        {
          name: '增益与相位均未覆盖', type: 'scatter', symbolSize: 5,
          itemStyle: { color: '#9b6654' }, data: uncovered,
        },
      ],
    }
  }, [result])

  const phaseChart = useMemo(() => {
    if (!result) return {}
    const scan = result.frequency_scan
    return {
      animationDuration: 450,
      grid: { left: 64, right: 24, top: 42, bottom: 76 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross', snap: true } },
      toolbox: {
        top: 0, right: 8,
        feature: { dataZoom: { yAxisIndex: 'none' }, restore: {}, saveAsImage: { name: 'Fig8-严格扇形相位裕度', pixelRatio: 2 } },
      },
      dataZoom: [
        { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
        { type: 'slider', xAxisIndex: 0, filterMode: 'none', bottom: 12, height: 16, showDetail: false },
      ],
      legend: { top: 4, right: 8, textStyle: { fontSize: 10 } },
      xAxis: { type: 'log', name: '频率 / Hz', nameLocation: 'middle', nameGap: 32 },
      yAxis: { type: 'value', name: '相位裕度 / rad' },
      series: [
        {
          name: '上相位裕度', type: 'line', symbol: 'none', connectNulls: false,
          lineStyle: { width: 2, color: '#667d84' },
          data: scan.frequencies_hz.map((frequency, index) => [frequency, scan.upper_phase_margin[index]]),
          markLine: markZero,
        },
        {
          name: '下相位裕度', type: 'line', symbol: 'none', connectNulls: false,
          lineStyle: { width: 2, color: '#9b7a5e' },
          data: scan.frequencies_hz.map((frequency, index) => [frequency, scan.lower_phase_margin[index]]),
        },
      ],
    }
  }, [result])

  async function analyze() {
    const request = ++analysisRequest.current
    setRunning(true)
    setError('')
    setResult(null)
    try {
      const analysis = await runAnalysis(scenarioId)
      if (request === analysisRequest.current) setResult(analysis)
    } catch (reason) {
      if (request === analysisRequest.current) setError(reason instanceof Error ? reason.message : '分析失败')
    } finally {
      if (request === analysisRequest.current) setRunning(false)
    }
  }

  function changeScenario(next: Fig8ScenarioId) {
    analysisRequest.current += 1
    setScenarioId(next)
    setResult(null)
    setError('')
    setRunning(false)
  }

  function navigate(next: 'overview' | AnalysisWorkspace) {
    if (next === workspaceMode) return
    setIncomingCase(null)
    setWorkspaceMode(next)
  }

  function openCase(workspace: CaseWorkspace, incoming: IncomingCase) {
    setIncomingCase(incoming)
    setWorkspaceMode(workspace)
  }

  function exportJson() {
    if (!result) return
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${result.run_id}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  function openPrintableReport() {
    window.open(`/api/reports/fig8?scenario_id=${scenarioId}`, '_blank', 'noopener,noreferrer')
  }

  return <div className="app-shell">
    <aside className="product-sidebar">
      <div className="product-brand">
        <div className="brand-mark"><Activity size={21}/></div>
        <div className="brand-copy"><h1>GFM Stability</h1><p>稳定性分析工作台</p></div>
      </div>
      <nav className="workspace-tabs" aria-label="工作台切换">
        <span className="nav-section-label">分析工作区</span>
        {workspaces.map(workspace => {
          const Icon = workspace.icon
          return <button key={workspace.id} className={workspaceMode === workspace.id ? 'active' : ''} onClick={() => navigate(workspace.id)}>
            <Icon size={18}/><span><b>{workspace.label}</b><small>{workspace.description}</small></span>
          </button>
        })}
      </nav>
      <div className="sidebar-status"><span/><div><b>本地计算内核</b><small>研究原型 · v0.5</small></div></div>
    </aside>
    <div className="app-content">
      <header className="workspace-header">
        <div><small>GFM STABILITY / WORKSPACE</small><h2>{activeWorkspace.label}</h2></div>
        <p>{activeWorkspace.description}</p>
        <span className="research-tag">本地计算</span>
      </header>
      {workspaceMode === 'overview' ? <WorkspaceOverview onNavigate={navigate} onOpenCase={openCase}/> : workspaceMode === 'average-dq' || workspaceMode === 'model' || workspaceMode === 'comparison' ? <Suspense fallback={
        <div className="workspace-loading" role="status" aria-live="polite">
          <Activity size={20}/><span>正在载入{activeWorkspace.label}工作区…</span>
        </div>
      }>
        {workspaceMode === 'average-dq' ? <AverageDQWorkbench incomingCase={incomingCase}/> : workspaceMode === 'model' ? <ReducedOrderWorkbench incomingCase={incomingCase}/> : <ParameterDomainComparison/>}
      </Suspense> : <main>
      <aside className="panel controls">
        <div className="panel-title"><SlidersHorizontal size={18}/><span>论文基线算例</span></div>
        <label>分析场景
          <select value={scenarioId} onChange={event => changeScenario(event.target.value as Fig8ScenarioId)}>
            {scenarios.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}
          </select>
        </label>
        <div className="case-description">
          <span>唯一变化参数</span><strong>VSM 阻尼 D = {selectedScenario.damping.toFixed(2)}</strong>
          <p>两个工况均采用作者公开的图 8 数据；中间阻尼值不作插值。</p>
        </div>
        <div className="parameter-grid">
          <div><small>频率范围</small><strong>0.001–10⁴ Hz</strong></div>
          <div><small>离散点数</small><strong>{result?.summary.frequency_points ?? 1000}</strong></div>
        </div>
        <button onClick={analyze} disabled={running}>
          <Play size={17} fill="currentColor"/>{running ? '正在重算 1000 个频点…' : '运行稳定性分析'}
        </button>
        <button className="secondary-button" onClick={exportJson} disabled={!result}>
          <Download size={16}/>导出 JSON
        </button>
        <button className="secondary-button" onClick={openPrintableReport} disabled={!result}>
          <BookOpenCheck size={16}/>生成分析报告
        </button>
        {error && <p className="error">{error}：请确认后端已启动。</p>}
        <p className="scope-note">
          计算采用作者公开的频率响应数据。有限频率采样不能代替连续频域定理；判据未覆盖也不能据此判定系统失稳。
        </p>
      </aside>

      <section className="workspace">
        <div className="panel topology-card">
          <div className="panel-title"><Network size={18}/><span>单机构网型变流器—无限大母线</span><em>作者 Fig. 8 固定拓扑</em></div>
          <div className="topology">
            <div className="node converter"><span className="node-icon">GFM</span><b>构网型变流器</b><small>VSM · D={selectedScenario.damping.toFixed(2)}</small></div>
            <div className="line"><span>并网阻抗</span></div>
            <div className="node bus"><span className="node-icon">PCC</span><b>公共连接点</b><small>纯电阻负荷</small></div>
            <div className="line"></div>
            <div className="node grid"><span className="node-icon">∞</span><b>无限大电网</b><small>50 Hz</small></div>
          </div>
        </div>

        {result ? <>
          <div className="metrics four">
            <article className={stable ? 'metric good' : 'metric bad'}>
              {stable ? <CircleCheck/> : <ShieldAlert/>}
              <div><small>闭环特征根</small><strong>{stable ? '参考稳定' : '参考失稳'}</strong><p>主导极点实部 {result.summary.dominant_pole_hz.real.toFixed(6)} Hz</p></div>
            </article>
            <article className={result.summary.uncovered_points ? 'metric warn' : 'metric good'}>
              <Gauge/><div><small>充分判据（有限采样）</small><strong>{result.summary.uncovered_points ? `${result.summary.uncovered_points} 个频点未覆盖` : '全部采样点均被覆盖'}</strong><p>不代表连续频域定理已成立</p></div>
            </article>
            <article className="metric neutral">
              <Activity/><div><small>公开数据复算结果</small><strong>{result.summary.reproduced_dominant_oscillation_hz.toFixed(6)} Hz</strong><p>由主导极点的虚部计算</p></div>
            </article>
            <article className="metric warn">
              <BookOpenCheck/><div><small>论文正文数值</small><strong>{result.summary.paper_reported_oscillation_hz.toFixed(1)} Hz</strong><p>与公开数据的差异尚待核实</p></div>
            </article>
          </div>

          <div className="panel evidence-strip">
            <div><small>增益筛查</small><b>{result.summary.screening_counts.gain.pass} 通过 / {result.summary.screening_counts.gain.fail} 未通过 / {result.summary.screening_counts.gain.indeterminate} 待定</b></div>
            <div><small>相位筛查</small><b>{result.summary.screening_counts.phase.pass} 通过 / {result.summary.screening_counts.phase.fail} 未通过 / {result.summary.screening_counts.phase.indeterminate} 待定</b></div>
            <div><small>相位分支锚点</small><b>{result.phase_seed.converter_frequency_hz.toPrecision(7)} Hz</b></div>
          </div>

          <div className="chart-grid">
            <div className="panel chart-card"><div className="panel-title"><Gauge size={18}/><span>小增益条件裕度</span><em>阴影为两条件均未覆盖频带 · 滚轮缩放</em></div><EChart group="fig8-frequency-analysis" option={gainChart} style={{height: 340}}/></div>
            <div className="panel chart-card"><div className="panel-title"><Activity size={18}/><span>严格扇形相位裕度</span><em>空段表示相位不可用或数值待定 · 与左图联动</em></div><EChart group="fig8-frequency-analysis" option={phaseChart} style={{height: 340}}/></div>
          </div>

          <div className="panel provenance-card">
            <div className="panel-title"><BookOpenCheck size={18}/><span>数据来源与适用范围</span></div>
            <p>{result.provenance.interpretation}</p>
            <dl>
              <div><dt>作者代码</dt><dd>{result.provenance.author_tag} · {result.provenance.author_commit.slice(0, 10)}</dd></div>
              <div><dt>基准数据</dt><dd>{result.provenance.fixture_id}</dd></div>
              <div><dt>计算方法</dt><dd>{result.provenance.python_method}</dd></div>
              <div><dt>原工作簿 SHA-256</dt><dd>{result.provenance.source_workbook_sha256.slice(0, 16)}…</dd></div>
            </dl>
          </div>
        </> : <div className="panel empty-state"><Activity size={34}/><h2>选择工况并运行分析</h2><p>软件将根据作者公开的复矩阵数据，重新计算 1000 个频点。</p></div>}
        <Fig8SensitivityPanel/>
      </section>
      </main>}
    </div>
  </div>
}

export default App
