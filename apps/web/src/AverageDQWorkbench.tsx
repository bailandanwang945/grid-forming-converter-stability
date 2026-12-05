import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts/core'
import { HeatmapChart, LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { Activity, BookOpenCheck, CircleCheck, Download, FileUp, Gauge, Play, Save, ShieldAlert, SlidersHorizontal } from 'lucide-react'
import {
  AverageDQAblationResult,
  AverageDQAlignedStepResult,
  AverageDQBoundaryResult,
  AverageDQAnalysisInput,
  AverageDQParameters,
  AverageDQPortIdentificationResult,
  AverageDQResult,
  AverageDQScanResult,
  MathWorksExternalEvidenceResult,
  MathWorksTeamComparisonResult,
  NetworkTopology,
  SiennaTest08AuditResult,
  getAverageDQPreset,
  getAverageDQAlignedStepEvidence,
  getMathWorksExternalEvidence,
  getMathWorksTeamComparison,
  getSiennaTest08Audit,
  getAverageDQPortIdentificationReportHtml,
  getAverageDQReportHtml,
  runAverageDQAblation,
  runAverageDQBoundary,
  runAverageDQPortIdentification,
  runAverageDQAnalysis,
  runAverageDQScan,
} from './api'
import EChart from './EChart'
import PortSectorialityPanel, { SectorFrequencyGrid } from './PortSectorialityPanel'
import { CompleteAverageDQAnalysisInput, makeAverageDQCase, parseAverageDQCase } from './averageDQCase'
import { checkCaseWorkspace, readCaseFile, type IncomingCase } from './caseImport'
import { describeCaseInputChanges, formatCaseInputValue } from './averageDQComparison'

echarts.use([HeatmapChart, LineChart, ScatterChart, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent, CanvasRenderer])

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value))

function download(filename: string, content: string, type = 'application/json') {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  window.setTimeout(() => {
    anchor.remove()
    URL.revokeObjectURL(url)
  }, 5000)
}

function logarithmicFrequencies() {
  return Array.from({ length: 31 }, (_, index) => 10 ** (-1 + index * 3 / 30))
}

const stateNames: Record<string, string> = {
  delta_rad: '相角 δ',
  frequency_deviation_pu: '频率偏差',
  measured_active_power_pu: '有功测量',
  measured_reactive_power_pu: '无功测量',
  converter_current_d_pu: '变流器侧电流 d',
  converter_current_q_pu: '变流器侧电流 q',
  internal_voltage_d_pu: '内部电压 d',
  internal_voltage_q_pu: '内部电压 q',
  voltage_integrator_d_pu: '电压积分 d',
  voltage_integrator_q_pu: '电压积分 q',
  current_integrator_d_pu: '电流积分 d',
  current_integrator_q_pu: '电流积分 q',
}

const ablationFactorNames: Record<string, string> = {
  voltage_pi: '电压 PI',
  current_pi: '电流 PI',
  modulator_time: '调制器时间常数',
  converter_side_reactance: '变流器侧电抗',
  filter_capacitor: '滤波电容',
  grid_side_reactance: '电网侧电抗',
  qv_droop: 'Q–V 下垂',
}

function formatAblationFactors(factors: Record<string, number>) {
  const entries = Object.entries(factors)
  if (entries.length === 0) return '基准'
  return entries.map(([name, scale]) => `${ablationFactorNames[name] ?? name} × ${scale}`).join('；')
}

function leadingParticipationGroup(groups: Record<string, number>) {
  const leading = Object.entries(groups).sort((left, right) => right[1] - left[1])[0]
  return leading ? `${leading[0]}（${(leading[1] * 100).toFixed(1)}%）` : '—'
}

function formatStepOutcome(outcome: string) {
  if (outcome === 'converged_within_horizon') return '8 秒内收敛'
  if (outcome === 'departed_declared_diagnostic_range') return '越出诊断范围'
  if (outcome === 'bounded_not_converged_within_horizon') return '有界但未收敛'
  if (outcome === 'numerical_pending') return '数值待定'
  return '数值失败'
}

type ResearchStudyId = 'hierarchy' | 'ablation' | 'boundary' | 'port' | 'external' | 'sienna'
type CompletedCase = { input: CompleteAverageDQAnalysisInput; result: AverageDQResult }

function checkWorkbenchCase(input: CompleteAverageDQAnalysisInput) {
  const { topology, parameters } = input
  if (topology.buses.length !== 2 || topology.grid_forming_converters.length !== 1
      || topology.lines.length !== 1 || topology.infinite_buses.length !== 1 || topology.loads.length !== 0
      || topology.grid_forming_converters[0].control_mode !== 'virtual_synchronous_machine'
      || topology.lines[0].in_service === false) {
    throw new Error('当前工作区不支持该案例：平均值模型仅支持两母线、单台 VSM、单条投运 RL 线路及一个无穷大母线，且不含负荷。')
  }
  const converter = topology.grid_forming_converters[0]
  if (converter.id !== parameters.converter_id || converter.parameter_set_id !== parameters.id
      || topology.frame_convention_id !== parameters.frame_convention_id) {
    throw new Error('案例中的设备标识、参数组或坐标约定不一致，未导入。')
  }
  const line = topology.lines[0]
  const gridBus = topology.infinite_buses[0].bus_id
  if (gridBus === converter.bus_id
      || ![line.from_bus_id, line.to_bus_id].includes(gridBus)
      || ![line.from_bus_id, line.to_bus_id].includes(converter.bus_id)) {
    throw new Error('外部线路必须直接连接变流器所在母线与无穷大母线。')
  }
  if (topology.reference_bus_id !== gridBus) {
    throw new Error('参考母线必须设为无穷大母线。')
  }
  if ((line.shunt_susceptance_pu ?? 0) !== 0) {
    throw new Error('当前平均值 dq 模型要求外部线路的并联电纳为零。')
  }
  const base = topology.base_values
  if (Math.abs(converter.rated_apparent_power_va - base.apparent_power_va) / base.apparent_power_va > 1e-9) {
    throw new Error('变流器额定容量必须与案例功率基值一致。')
  }
  if (topology.buses.some(bus => Math.abs(bus.nominal_voltage_v - base.voltage_v) / base.voltage_v > 1e-9)) {
    throw new Error('母线标称电压必须与案例电压基值一致。')
  }
}

export default function AverageDQWorkbench({ incomingCase }: { incomingCase?: IncomingCase | null }) {
  const [workspaceView, setWorkspaceView] = useState<'analysis' | 'studies'>('analysis')
  const [activeStudy, setActiveStudy] = useState<ResearchStudyId>('hierarchy')
  const [topology, setTopology] = useState<NetworkTopology | null>(null)
  const [parameters, setParameters] = useState<AverageDQParameters | null>(null)
  const [result, setResult] = useState<AverageDQResult | null>(null)
  const [completedInput, setCompletedInput] = useState<AverageDQAnalysisInput | null>(null)
  const [baseline, setBaseline] = useState<CompletedCase | null>(null)
  const [caseNotice, setCaseNotice] = useState('')
  const caseImportRequest = useRef(0)
  const caseImportRef = useRef<HTMLInputElement>(null)
  const presetRequest = useRef(0)
  const [inputModified, setInputModified] = useState(false)
  const analysisRevision = useRef(0)
  const modelRevision = useRef(0)
  const analysisRequest = useRef(0)
  const scanRequest = useRef(0)
  const analysisBusy = useRef(false)
  const scanBusy = useRef(false)
  const mounted = useRef(true)
  const [scanResult, setScanResult] = useState<AverageDQScanResult | null>(null)
  const [ablationResult, setAblationResult] = useState<AverageDQAblationResult | null>(null)
  const [boundaryResult, setBoundaryResult] = useState<AverageDQBoundaryResult | null>(null)
  const [portIdentificationResult, setPortIdentificationResult] = useState<AverageDQPortIdentificationResult | null>(null)
  const [externalEvidence, setExternalEvidence] = useState<MathWorksExternalEvidenceResult | null>(null)
  const [crossModelComparison, setCrossModelComparison] = useState<MathWorksTeamComparisonResult | null>(null)
  const [alignedStepEvidence, setAlignedStepEvidence] = useState<AverageDQAlignedStepResult | null>(null)
  const [siennaAudit, setSiennaAudit] = useState<SiennaTest08AuditResult | null>(null)
  const [running, setRunning] = useState(false)
  const [scanRunning, setScanRunning] = useState(false)
  const [ablationRunning, setAblationRunning] = useState(false)
  const [boundaryRunning, setBoundaryRunning] = useState(false)
  const [portIdentificationRunning, setPortIdentificationRunning] = useState(false)
  const [externalEvidenceRunning, setExternalEvidenceRunning] = useState(false)
  const [siennaAuditRunning, setSiennaAuditRunning] = useState(false)
  const [error, setError] = useState('')
  const [simulationTime, setSimulationTime] = useState(2)
  const [timeStep, setTimeStep] = useState(0.002)
  const [initialAngleRad, setInitialAngleRad] = useState(0.0001)
  const [frequencyValues, setFrequencyValues] = useState(logarithmicFrequencies)

  useEffect(() => {
    mounted.current = true
    const request = ++presetRequest.current
    const revision = analysisRevision.current
    getAverageDQPreset()
      .then(preset => {
        if (!mounted.current || request !== presetRequest.current || revision !== analysisRevision.current) return
        setTopology(clone(preset.topology))
        setParameters(clone(preset.parameters))
      })
      .catch(reason => {
        if (mounted.current && request === presetRequest.current && revision === analysisRevision.current) {
          setError(reason instanceof Error ? reason.message : '无法读取平均值模型预设')
        }
      })
    return () => {
      mounted.current = false
      presetRequest.current += 1
      analysisRequest.current += 1
      scanRequest.current += 1
      caseImportRequest.current += 1
    }
  }, [])

  useEffect(() => {
    if (incomingCase) applyIncomingCase(incomingCase)
  }, [incomingCase])

  const analysisInput = useMemo(() => topology && parameters ? {
    topology,
    parameters,
    simulation_time_s: simulationTime,
    time_step_s: timeStep,
    initial_angle_perturbation_rad: initialAngleRad,
    frequency_values_hz: frequencyValues,
  } : null, [topology, parameters, simulationTime, timeStep, initialAngleRad, frequencyValues])

  const inputChanges = useMemo(() => baseline && completedInput
    ? describeCaseInputChanges(baseline.input, completedInput) : [], [baseline, completedInput])

  const poleChart = useMemo(() => result ? {
    animationDuration: 350,
    grid: { left: 66, right: 25, top: 28, bottom: 52 },
    tooltip: { trigger: 'item', formatter: (value: { data: number[] }) => `实部 ${value.data[0].toFixed(5)} Hz<br/>虚部 ${value.data[1].toFixed(5)} Hz` },
    xAxis: { type: 'value', name: '实部 / Hz', nameLocation: 'middle', nameGap: 32 },
    yAxis: { type: 'value', name: '虚部 / Hz' },
    series: [{
      type: 'scatter', symbolSize: 9, itemStyle: { color: '#667d7d' },
      data: result.result.poles.map(pole => [pole.real_hz, pole.imag_hz]),
      markLine: { silent: true, symbol: 'none', lineStyle: { color: '#9b6654', type: 'dashed' }, data: [{ xAxis: 0 }] },
    }],
  } : {}, [result])

  const responseChart = useMemo(() => {
    if (!result) return {}
    const response = result.result.time_response
    return {
      animationDuration: 350,
      grid: { left: 66, right: 25, top: 34, bottom: 52 },
      tooltip: { trigger: 'axis' },
      legend: { top: 2 },
      xAxis: { type: 'value', name: '时间 / s', nameLocation: 'middle', nameGap: 32 },
      yAxis: { type: 'value', name: '相角偏差 / mrad' },
      series: [
        { name: '非线性平均值模型', type: 'line', symbol: 'none', lineStyle: { width: 2.2, color: '#58736f' }, data: response.time_s.map((time, index) => [time, (response.nonlinear_states[index][0] - result.operating_point.state[0]) * 1000]) },
        { name: '局部线性模型', type: 'line', symbol: 'none', lineStyle: { width: 1.6, color: '#96745c', type: 'dashed' }, data: response.time_s.map((time, index) => [time, (response.linear_states[index][0] - result.operating_point.state[0]) * 1000]) },
      ],
    }
  }, [result])

  const alignedStepChart = useMemo(() => {
    if (!alignedStepEvidence) return {}
    return {
      animationDuration: 350,
      grid: { left: 68, right: 28, top: 48, bottom: 54 },
      tooltip: { trigger: 'axis' },
      legend: { top: 4 },
      xAxis: { type: 'value', name: '阶跃后时间 / s', nameLocation: 'middle', nameGap: 34 },
      yAxis: { type: 'value', name: '有功测量 / p.u.' },
      series: alignedStepEvidence.points.map(point => {
        const solver = point.solver_results.find(item => item.method === 'Radau') ?? point.solver_results[0]
        return {
          name: `D_MW=${point.damping_mathworks_pu_per_hz}`,
          type: 'line',
          symbol: 'none',
          data: solver.time_s.map((time, index) => [time, solver.states[index][2]]),
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#59635f', type: 'dashed' },
            label: { formatter: 'P*=0.8', position: 'insideEndTop' },
            data: [{ yAxis: 0.8 }],
          },
        }
      }),
    }
  }, [alignedStepEvidence])

  const admittanceChart = useMemo(() => {
    if (!result) return {}
    const port = result.result.port_admittance
    const magnitude = port.matrices.map(matrix => Math.sqrt(matrix.flat().reduce((sum, value) => sum + value.real ** 2 + value.imag ** 2, 0)))
    return {
      animationDuration: 350,
      grid: { left: 66, right: 25, top: 28, bottom: 52 },
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'log', name: '频率 / Hz', nameLocation: 'middle', nameGap: 32 },
      yAxis: { type: 'log', name: '||Ydev||F' },
      series: [{ type: 'line', symbol: 'none', lineStyle: { width: 2.2, color: '#667d84' }, data: port.frequencies_hz.map((frequency, index) => [frequency, magnitude[index]]) }],
    }
  }, [result])

  const scanChart = useMemo(() => {
    if (!scanResult) return {}
    const scan = scanResult.result
    const data = scan.rows.flatMap((row, dampingIndex) => row.map((point, reactanceIndex) => {
      const code = !point.valid ? 3 : point.stability_agreement === false ? 2 : point.full_stability === 'stable' ? 1 : point.full_stability === 'marginal' ? 4 : 0
      return [reactanceIndex, dampingIndex, code]
    }))
    return {
      animationDuration: 300,
      grid: { left: 74, right: 28, top: 34, bottom: 72 },
      tooltip: {
        trigger: 'item',
        formatter: (item: { data: [number, number, number] }) => {
          const [reactanceIndex, dampingIndex] = item.data
          const point = scan.rows[dampingIndex][reactanceIndex]
          if (!point.valid) return `D=${point.damping_coefficient_pu}<br/>X=${point.line_reactance_pu}<br/>不可计算：${point.error}`
          const frequencyError = point.frequency_relative_error === null ? '不适用' : `${(point.frequency_relative_error * 100).toFixed(2)}%`
          return `D=${point.damping_coefficient_pu}<br/>线路 X=${point.line_reactance_pu} p.u.<br/>16状态：${point.full_stability}<br/>三状态：${point.reduced_stability}<br/>匹配同步模态频率误差：${frequencyError}`
        },
      },
      xAxis: { type: 'category', name: '外部线路 X / p.u.', nameLocation: 'middle', nameGap: 42, data: scan.axes.reactance_values_pu.map(String) },
      yAxis: { type: 'category', name: '阻尼 D', data: scan.axes.damping_values_pu.map(String) },
      visualMap: {
        type: 'piecewise', orient: 'horizontal', left: 'center', bottom: 2,
        pieces: [
          { value: 1, label: '稳定一致', color: '#718b82' },
          { value: 0, label: '失稳一致', color: '#9b6654' },
          { value: 2, label: '层级失配', color: '#a88a68' },
          { value: 4, label: '临界', color: '#748488' },
          { value: 3, label: '不可计算', color: '#b9b9b1' },
        ],
      },
      series: [{ type: 'heatmap', data, itemStyle: { borderColor: '#fff', borderWidth: 2 }, label: { show: true, formatter: (item: { data: [number, number, number] }) => item.data[2] === 2 ? '失配' : '' } }],
    }
  }, [scanResult])

  const ablationChart = useMemo(() => {
    if (!ablationResult) return {}
    const points = ablationResult.result.points
    return {
      animationDuration: 350,
      grid: { left: 72, right: 28, top: 48, bottom: 112 },
      tooltip: { trigger: 'axis' },
      legend: { top: 4 },
      xAxis: {
        type: 'category',
        name: '消融工况',
        nameLocation: 'middle',
        nameGap: 88,
        axisLabel: { interval: 0, rotate: 42, fontSize: 10 },
        data: points.map(point => formatAblationFactors(point.factors)),
      },
      yAxis: { type: 'value', name: '极点实部 / s⁻¹' },
      series: [
        {
          name: '最右极点实部',
          type: 'line',
          symbolSize: 7,
          lineStyle: { width: 2.2, color: '#9b6654' },
          itemStyle: { color: '#9b6654' },
          data: points.map(point => point.rightmost_pole.real_per_s),
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#59635f', type: 'dashed' },
            label: { formatter: '稳定边界' },
            data: [{ yAxis: 0 }],
          },
        },
        {
          name: '被追踪额外模态实部',
          type: 'line',
          symbolSize: 7,
          lineStyle: { width: 2.2, color: '#667d84' },
          itemStyle: { color: '#667d84' },
          data: points.map(point => point.extra_mode.pole.real_per_s),
        },
      ],
    }
  }, [ablationResult])

  const boundaryChart = useMemo(() => {
    if (!boundaryResult) return {}
    const paths = boundaryResult.result.paths
    return {
      animationDuration: 350,
      grid: { left: 68, right: 28, top: 48, bottom: 58 },
      tooltip: { trigger: 'axis' },
      legend: { top: 4 },
      xAxis: { type: 'category', name: '单因素路径', nameLocation: 'middle', nameGap: 38, data: paths.map(path => path.label_zh) },
      yAxis: { type: 'value', name: '临界倍率' },
      series: [
        {
          name: '附加模态过零', type: 'line', symbolSize: 9,
          lineStyle: { width: 2.2, color: '#667d84' }, itemStyle: { color: '#667d84' },
          data: paths.map(path => path.extra_mode_boundary.factor_value),
        },
        {
          name: '完整模型谱横坐标过零', type: 'line', symbolSize: 6,
          lineStyle: { width: 1.6, color: '#9b6654', type: 'dashed' }, itemStyle: { color: '#9b6654' },
          data: paths.map(path => path.overall_stability_boundary.factor_value),
        },
      ],
    }
  }, [boundaryResult])

  function invalidateAnalysis(modelChanged = false) {
    analysisRevision.current += 1
    setResult(null)
    setCompletedInput(null)
    setInputModified(true)
    setError('')
    if (modelChanged) {
      modelRevision.current += 1
      setScanResult(null)
    }
  }

  function saveCase() {
    if (!analysisInput) return
    try {
      download('average-dq-case.json', JSON.stringify(makeAverageDQCase(analysisInput), null, 2))
      setCaseNotice('已生成完整案例文件，包含模型参数、仿真设置和导纳频率网格；不包含计算结果。')
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '案例文件生成失败')
    }
  }

  function applyIncomingCase(incoming: IncomingCase) {
    try {
      checkCaseWorkspace(incoming.value, 'average-dq')
      const parsed = parseAverageDQCase(incoming.value)
      checkWorkbenchCase(parsed.input)
      const input = parsed.input
      setTopology(input.topology)
      setParameters(input.parameters)
      setSimulationTime(input.simulation_time_s)
      setTimeStep(input.time_step_s)
      setInitialAngleRad(input.initial_angle_perturbation_rad)
      setFrequencyValues(input.frequency_values_hz)
      setWorkspaceView('analysis')
      invalidateAnalysis(true)
      setCaseNotice(parsed.legacy
        ? `已导入旧版模型「${incoming.name}」。已采用默认仿真设置，请检查后运行。`
        : `已导入完整案例「${incoming.name}」。模型和仿真设置已恢复，请运行分析。`)
    } catch (reason) {
      setError(reason instanceof Error ? `导入失败：${reason.message}` : '案例导入失败，当前参数未改变。')
    }
  }

  async function importCase(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    const request = ++caseImportRequest.current
    const revision = analysisRevision.current
    setCaseNotice('')
    try {
      const incoming = await readCaseFile(file)
      if (!mounted.current || request !== caseImportRequest.current) return
      if (revision !== analysisRevision.current) {
        setCaseNotice('读取文件期间参数已变化，本次导入取消；如需导入，请重新选择文件。')
        return
      }
      applyIncomingCase(incoming)
    } catch (reason) {
      if (mounted.current && request === caseImportRequest.current && revision === analysisRevision.current) {
        setError(reason instanceof Error ? `导入失败：${reason.message}` : '案例导入失败，当前参数未改变。')
      }
    }
  }

  function saveBaseline() {
    if (!result || !completedInput) return
    try {
      setBaseline(clone({ input: makeAverageDQCase(completedInput).input, result }))
      setCaseNotice('已将本次成功计算设为基准。修改参数并重新运行后，可比较两次计算。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '基准方案保存失败')
    }
  }

  function exportComparison() {
    if (!baseline || !result || !completedInput) return
    download('average-dq-comparison.json', JSON.stringify({
      schema_version: 'AverageDQComparison/1.0', baseline,
      candidate: { input: clone(completedInput), result: clone(result) }, changes: inputChanges,
    }, null, 2))
  }

  function updateConverter(field: string, value: number) {
    if (!topology) return
    const next = clone(topology)
    ;(next.grid_forming_converters[0] as unknown as Record<string, number>)[field] = value
    setTopology(next)
    invalidateAnalysis(true)
  }

  function updateLine(field: 'resistance_pu' | 'reactance_pu', value: number) {
    if (!topology) return
    const next = clone(topology)
    next.lines[0][field] = value
    setTopology(next)
    invalidateAnalysis(true)
  }

  function updateParameter(field: keyof AverageDQParameters, value: number) {
    if (!parameters) return
    setParameters({ ...parameters, [field]: value })
    invalidateAnalysis(true)
  }

  async function analyze() {
    if (!analysisInput || analysisBusy.current) return
    let snapshot: CompleteAverageDQAnalysisInput
    try {
      snapshot = makeAverageDQCase(analysisInput).input
      checkWorkbenchCase(snapshot)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '输入参数无效。')
      return
    }
    const revision = analysisRevision.current
    const request = ++analysisRequest.current
    analysisBusy.current = true
    setRunning(true)
    setError('')
    setResult(null)
    setCompletedInput(null)
    setInputModified(false)
    try {
      const nextResult = await runAverageDQAnalysis(snapshot)
      if (!mounted.current || request !== analysisRequest.current || revision !== analysisRevision.current) return
      setResult(nextResult)
      setCompletedInput(snapshot)
    } catch (reason) {
      if (mounted.current && request === analysisRequest.current && revision === analysisRevision.current) {
        setError(reason instanceof Error ? reason.message : '平均值 dq 分析失败')
      }
    } finally {
      analysisBusy.current = false
      if (mounted.current && request === analysisRequest.current) setRunning(false)
    }
  }

  async function scanModelHierarchy() {
    if (!topology || !parameters || scanBusy.current) return
    const snapshot = clone({
      topology,
      parameters,
      damping_values_pu: [10, 20, 30, 40, 50, 60, 80],
      reactance_values_pu: [0.1, 0.2, 0.3, 0.5, 0.8, 1.2],
    })
    const revision = modelRevision.current
    const request = ++scanRequest.current
    scanBusy.current = true
    setActiveStudy('hierarchy')
    setScanRunning(true)
    setScanResult(null)
    setError('')
    try {
      const nextResult = await runAverageDQScan(snapshot)
      if (mounted.current && request === scanRequest.current && revision === modelRevision.current) setScanResult(nextResult)
    } catch (reason) {
      if (mounted.current && request === scanRequest.current && revision === modelRevision.current) {
        setError(reason instanceof Error ? reason.message : '平均值 dq 模型层级扫描失败')
      }
    } finally {
      scanBusy.current = false
      if (mounted.current && request === scanRequest.current) setScanRunning(false)
    }
  }

  async function runFixedAblation() {
    setActiveStudy('ablation')
    setAblationRunning(true)
    setError('')
    try {
      setAblationResult(await runAverageDQAblation())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '固定 19 点模态消融失败')
    } finally {
      setAblationRunning(false)
    }
  }

  async function runFixedBoundary() {
    setActiveStudy('boundary')
    setBoundaryRunning(true)
    setError('')
    try {
      setBoundaryResult(await runAverageDQBoundary())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '四条单因素临界边界追踪失败')
    } finally {
      setBoundaryRunning(false)
    }
  }

  async function runFixedPortIdentification() {
    setActiveStudy('port')
    setPortIdentificationRunning(true)
    setError('')
    try {
      setPortIdentificationResult(await runAverageDQPortIdentification())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '三频点端口正弦辨识失败')
    } finally {
      setPortIdentificationRunning(false)
    }
  }

  async function loadExternalEvidence() {
    setActiveStudy('external')
    setExternalEvidenceRunning(true)
    setError('')
    try {
      const [evidence, comparison, nonlinearStep] = await Promise.all([
        getMathWorksExternalEvidence(),
        getMathWorksTeamComparison(),
        getAverageDQAlignedStepEvidence(),
      ])
      setExternalEvidence(evidence)
      setCrossModelComparison(comparison)
      setAlignedStepEvidence(nonlinearStep)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'MathWorks 外部验证证据读取失败')
    } finally {
      setExternalEvidenceRunning(false)
    }
  }

  async function runSiennaTest08Audit() {
    setActiveStudy('sienna')
    setSiennaAuditRunning(true)
    setError('')
    try {
      setSiennaAudit(await getSiennaTest08Audit())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sienna Test 08 方程复核失败')
    } finally {
      setSiennaAuditRunning(false)
    }
  }

  async function openPortIdentificationReport() {
    const reportWindow = window.open('', '_blank')
    try {
      const html = await getAverageDQPortIdentificationReportHtml()
      if (reportWindow) {
        reportWindow.document.open()
        reportWindow.document.write(html)
        reportWindow.document.close()
      } else download('average-dq-port-identification-report.html', html, 'text/html')
    } catch (reason) {
      reportWindow?.close()
      setError(reason instanceof Error ? reason.message : '端口辨识报告生成失败')
    }
  }

  async function openReport() {
    if (!result || !completedInput) return
    const snapshot = clone(completedInput)
    const revision = analysisRevision.current
    const analysis = analysisRequest.current
    const reportWindow = window.open('', '_blank')
    try {
      const html = await getAverageDQReportHtml(snapshot)
      if (!mounted.current || revision !== analysisRevision.current || analysis !== analysisRequest.current) {
        reportWindow?.close()
        return
      }
      if (reportWindow) {
        reportWindow.document.open()
        reportWindow.document.write(html)
        reportWindow.document.close()
      } else download(`${snapshot.topology?.id ?? 'average-dq'}-report.html`, html, 'text/html')
    } catch (reason) {
      reportWindow?.close()
      if (mounted.current && revision === analysisRevision.current && analysis === analysisRequest.current) {
        setError(reason instanceof Error ? reason.message : '报告生成失败')
      }
    }
  }

  if (!topology || !parameters) return <main><div className="panel empty-state">
    <Activity size={34}/><h2>{error ? '平均值模型尚未载入' : '正在载入平均值模型'}</h2>
    {error && <p className="error" role="alert">{error}</p>}
    <button type="button" onClick={() => caseImportRef.current?.click()}><FileUp size={16}/>导入案例</button>
    <input ref={caseImportRef} data-testid="average-dq-case-import" type="file" accept=".json,application/json" hidden onChange={importCase}/>
  </div></main>
  const converter = topology.grid_forming_converters[0]
  const line = topology.lines[0]
  const stable = result?.result.stability === 'stable'
  const maximumResidual = result ? Math.max(
    ...result.operating_point.algebraic_residual.map(Math.abs),
    result.operating_point.closed_rhs_residual_inf,
  ) : null
  const firstDisagreement = scanResult?.result.rows.flat().find(point => point.stability_agreement === false)
  const studyStates: Record<ResearchStudyId, { label: string; running: boolean; completed: boolean }> = {
    hierarchy: { label: '模型层级', running: scanRunning, completed: Boolean(scanResult) },
    ablation: { label: '模态消融', running: ablationRunning, completed: Boolean(ablationResult) },
    boundary: { label: '临界边界', running: boundaryRunning, completed: Boolean(boundaryResult) },
    port: { label: '端口辨识', running: portIdentificationRunning, completed: Boolean(portIdentificationResult) },
    external: {
      label: '外部对照',
      running: externalEvidenceRunning,
      completed: Boolean(externalEvidence && crossModelComparison && alignedStepEvidence),
    },
    sienna: { label: '开源复核', running: siennaAuditRunning, completed: Boolean(siennaAudit) },
  }
  const studyIds = Object.keys(studyStates) as ResearchStudyId[]
  const completedStudyCount = studyIds.filter(id => studyStates[id].completed).length
  const activeStudyState = studyStates[activeStudy]
  const studyCardClass = (id: ResearchStudyId, extra: string) => [
    'study-task',
    extra,
    activeStudy === id ? 'selected' : '',
    studyStates[id].completed ? 'completed' : '',
    studyStates[id].running ? 'running' : '',
  ].filter(Boolean).join(' ')
  const studyStatusText = (id: ResearchStudyId) => studyStates[id].running
    ? '计算中'
    : studyStates[id].completed ? '已完成' : '未运行'

  return <main className="average-dq-workbench" data-view={workspaceView}>
    <aside className="panel controls">
      <div className="panel-title"><SlidersHorizontal size={18}/><span>平均值 dq 参数</span></div>
      <p className="scope-note">当前模型包含单台虚拟同步机（VSM）、LCL 滤波器、单条外部 RL 线路和无穷大母线。这里修改的是实际计算参数。</p>
      <div className="parameter-sections">
        <details open>
          <summary><span>运行点与成形控制</span><small>4 项</small></summary>
          <div className="parameter-grid">
            <label>P* <span>/ p.u.</span><input aria-label="有功功率给定" type="number" step="0.05" value={converter.active_power_setpoint_pu} onChange={event => updateConverter('active_power_setpoint_pu', Number(event.target.value))}/></label>
            <label>Q* <span>/ p.u.</span><input aria-label="无功功率给定" type="number" step="0.05" value={converter.reactive_power_setpoint_pu} onChange={event => updateConverter('reactive_power_setpoint_pu', Number(event.target.value))}/></label>
            <label>V* <span>/ p.u.</span><input aria-label="电压幅值给定" type="number" step="0.01" value={converter.voltage_setpoint_pu} onChange={event => updateConverter('voltage_setpoint_pu', Number(event.target.value))}/></label>
            <label>阻尼 D<input aria-label="VSM 阻尼系数" type="number" step="1" value={converter.damping_coefficient_pu} onChange={event => updateConverter('damping_coefficient_pu', Number(event.target.value))}/></label>
          </div>
        </details>
        <details>
          <summary><span>线路、滤波器与下垂</span><small>6 项</small></summary>
          <div className="parameter-grid">
            <label>线路 R <span>/ p.u.</span><input aria-label="线路电阻" type="number" step="0.01" value={line.resistance_pu} onChange={event => updateLine('resistance_pu', Number(event.target.value))}/></label>
            <label>线路 X <span>/ p.u.</span><input aria-label="线路电抗" type="number" step="0.05" value={line.reactance_pu} onChange={event => updateLine('reactance_pu', Number(event.target.value))}/></label>
            <label>滤波器 X1<input aria-label="变流器侧滤波电抗" type="number" step="0.01" value={parameters.converter_side_reactance_pu} onChange={event => updateParameter('converter_side_reactance_pu', Number(event.target.value))}/></label>
            <label>滤波器 Bc<input aria-label="滤波电容电纳" type="number" step="0.01" value={parameters.filter_capacitor_susceptance_pu} onChange={event => updateParameter('filter_capacitor_susceptance_pu', Number(event.target.value))}/></label>
            <label>滤波器 X2<input aria-label="电网侧滤波电抗" type="number" step="0.01" value={parameters.grid_side_reactance_pu} onChange={event => updateParameter('grid_side_reactance_pu', Number(event.target.value))}/></label>
            <label>Q–V 下垂 nq<input aria-label="无功电压下垂系数" type="number" step="0.01" value={parameters.reactive_power_voltage_droop_pu} onChange={event => updateParameter('reactive_power_voltage_droop_pu', Number(event.target.value))}/></label>
          </div>
        </details>
        <details>
          <summary><span>仿真设置</span><small>4 项</small></summary>
          <div className="parameter-grid">
            <label>仿真时长 <span>/ s</span><input aria-label="仿真时长" type="number" step="0.2" value={simulationTime} onChange={event => { setSimulationTime(Number(event.target.value)); invalidateAnalysis() }}/></label>
            <label>输出采样间隔 <span>/ s</span><input aria-label="输出采样间隔" type="number" min="0.0001" max="0.1" step="0.001" value={timeStep} onChange={event => { setTimeStep(Number(event.target.value)); invalidateAnalysis() }}/></label>
            <label>初始相角 <span>/ mrad</span><input aria-label="初始相角扰动" type="number" step="0.05" value={initialAngleRad * 1000} onChange={event => { setInitialAngleRad(Number(event.target.value) / 1000); invalidateAnalysis() }}/></label>
          </div>
          <p className="scope-note">导纳频率网格：{frequencyValues.length} 点，{frequencyValues[0]} 至 {frequencyValues[frequencyValues.length - 1]} Hz。导入与保存会保留完整网格。</p>
          <SectorFrequencyGrid values={frequencyValues} onApply={values => { setFrequencyValues(values); invalidateAnalysis() }}/>
        </details>
      </div>
      <button className="primary-analysis-button" onClick={analyze} disabled={running}><Play size={17} fill="currentColor"/>{running ? '正在求工作点并积分…' : '运行平均值 dq 分析'}</button>
      <button className="quiet-button" data-testid="average-dq-case-save" onClick={saveCase}><Save size={15}/>保存完整案例</button>
      <button className="quiet-button" onClick={() => caseImportRef.current?.click()}><FileUp size={15}/>导入案例</button>
      <input ref={caseImportRef} data-testid="average-dq-case-import" type="file" accept=".json,application/json" hidden onChange={importCase}/>
      {caseNotice && <p className="scope-note" role="status" data-testid="average-dq-case-notice">{caseNotice}</p>}
      <p className="scope-note">参数变化会使旧结果失效。层级扫描使用当前模型，其余研究任务使用各自冻结的锚点。</p>
      {inputModified && <p className="scope-note" role="status" data-testid="average-dq-input-modified">{running ? '参数已修改；当前请求的结果不会用于新参数。请求结束后请重新运行。' : '参数已修改，请重新运行分析。'}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </aside>

    <section className="workspace">
      <div className="workbench-viewbar">
        <div><small>AVERAGE-DQ WORKBENCH</small><b>{workspaceView === 'analysis' ? '模型分析' : '研究验证'}</b></div>
        <div className="view-switch" role="tablist" aria-label="平均值 dq 工作视图">
          <button role="tab" aria-selected={workspaceView === 'analysis'} className={workspaceView === 'analysis' ? 'active' : ''} onClick={() => setWorkspaceView('analysis')}>模型分析</button>
          <button role="tab" aria-selected={workspaceView === 'studies'} className={workspaceView === 'studies' ? 'active' : ''} onClick={() => setWorkspaceView('studies')}>研究验证</button>
        </div>
      </div>
      <div className="study-overview research-navigation">
        <div>
          <small>FIXED STUDY PIPELINE</small>
          <b>选择一项验证任务</b>
          <p>层级扫描使用当前模型参数和预设扫描网格；其余任务使用冻结锚点。选择任务不会触发计算。</p>
        </div>
        <span><strong>{completedStudyCount}</strong> / {studyIds.length} 已完成</span>
      </div>
      <div className="study-launcher" aria-label="固定研究任务">
        <article className={studyCardClass('hierarchy', 'hierarchy-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-hierarchy" aria-pressed={activeStudy === 'hierarchy'} onClick={() => setActiveStudy('hierarchy')}><span>01</span><small>MODEL HIERARCHY</small><em data-testid="study-status-hierarchy">{studyStatusText('hierarchy')}</em></button>
          <h3>D–X 模型层级对照</h3>
          <p>逐点重算42个参数点，比较16状态模型与三状态近似的稳定性分类。</p>
          <div className="study-task-actions">
            <button onClick={scanModelHierarchy} disabled={scanRunning}>{scanRunning ? '正在逐点重算…' : '运行42点扫描'}</button>
            <button className="icon-action" aria-label="导出层级扫描 JSON" disabled={!scanResult} onClick={() => scanResult && download(`${scanResult.run_id}.json`, JSON.stringify(scanResult, null, 2))}><Download size={15}/></button>
          </div>
        </article>
        <article className={studyCardClass('ablation', 'ablation-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-ablation" aria-pressed={activeStudy === 'ablation'} onClick={() => setActiveStudy('ablation')}><span>02</span><small>MODAL ABLATION</small><em data-testid="study-status-ablation">{studyStatusText('ablation')}</em></button>
          <h3>固定19点模态消融</h3>
          <p data-testid="average-dq-ablation-fixed-scope">冻结 D=60、外部线路 X=0.1 p.u.，以固定 19 点追踪控制与LCL参数变化下的候选模态。</p>
          <div className="study-task-actions">
            <button data-testid="average-dq-ablation-run" onClick={runFixedAblation} disabled={ablationRunning}>{ablationRunning ? '正在追踪模态…' : '运行19点消融'}</button>
            <button className="icon-action" aria-label="导出模态消融 JSON" data-testid="average-dq-ablation-export" disabled={!ablationResult} onClick={() => ablationResult && download(`${ablationResult.run_id}.json`, JSON.stringify(ablationResult, null, 2))}><Download size={15}/></button>
          </div>
        </article>
        <article className={studyCardClass('boundary', 'boundary-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-boundary" aria-pressed={activeStudy === 'boundary'} onClick={() => setActiveStudy('boundary')}><span>03</span><small>BOUNDARY TRACE</small><em data-testid="study-status-boundary">{studyStatusText('boundary')}</em></button>
          <h3>四条一维临界边界</h3>
          <p data-testid="average-dq-boundary-fixed-scope">在同一锚点沿四条单因素路径，分别求解附加模态过零与完整模型稳定边界。</p>
          <div className="study-task-actions">
            <button data-testid="average-dq-boundary-run" onClick={runFixedBoundary} disabled={boundaryRunning}>{boundaryRunning ? '正在二分加密…' : '追踪临界边界'}</button>
            <button className="icon-action" aria-label="导出临界边界 JSON" data-testid="average-dq-boundary-export" disabled={!boundaryResult} onClick={() => boundaryResult && download(`${boundaryResult.run_id}.json`, JSON.stringify(boundaryResult, null, 2))}><Download size={15}/></button>
          </div>
        </article>
        <article className={studyCardClass('port', 'port-identification-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-port" aria-pressed={activeStudy === 'port'} onClick={() => setActiveStudy('port')}><span>04</span><small>PORT IDENTIFICATION</small><em data-testid="study-status-port">{studyStatusText('port')}</em></button>
          <h3>三频点端口正弦辨识</h3>
          <p data-testid="average-dq-port-identification-fixed-scope">固定 0.2、2、20 Hz，由非线性 PCC 电压与端口电流相量反演导纳，并与局部线性化逐元素核对。</p>
          <div className="study-task-actions has-two-icons">
            <button data-testid="average-dq-port-identification-run" onClick={runFixedPortIdentification} disabled={portIdentificationRunning}>{portIdentificationRunning ? '正在逐频辨识…' : '运行三频点辨识'}</button>
            <button className="icon-action" aria-label="导出端口辨识 JSON" data-testid="average-dq-port-identification-export" disabled={!portIdentificationResult} onClick={() => portIdentificationResult && download(`${portIdentificationResult.run_id}.json`, JSON.stringify(portIdentificationResult, null, 2))}><Download size={15}/></button>
            <button className="icon-action" aria-label="生成端口辨识报告" data-testid="average-dq-port-identification-report" disabled={!portIdentificationResult || portIdentificationRunning} onClick={openPortIdentificationReport}><BookOpenCheck size={15}/></button>
          </div>
        </article>
        <article className={studyCardClass('external', 'external-evidence-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-external" aria-pressed={activeStudy === 'external'} onClick={() => setActiveStudy('external')}><span>05</span><small>EXTERNAL REFERENCE</small><em data-testid="study-status-external">{studyStatusText('external')}</em></button>
          <h3>MathWorks 固定模型参照</h3>
          <p data-testid="mathworks-external-evidence-fixed-scope">对齐50 Hz阻尼归一化、SCR、X/R与有功工作点，比较外部时域分类和团队16状态模型局部极点。</p>
          <div className="study-task-actions">
            <button data-testid="mathworks-external-evidence-load" onClick={loadExternalEvidence} disabled={externalEvidenceRunning}>{externalEvidenceRunning ? '正在读取并重算…' : '运行外部—团队对照'}</button>
            <button className="icon-action" aria-label="导出跨模型对照 JSON" data-testid="mathworks-team-comparison-export" disabled={!crossModelComparison} onClick={() => crossModelComparison && download(`${crossModelComparison.run_id}.json`, JSON.stringify(crossModelComparison, null, 2))}><Download size={15}/></button>
            <button className="icon-action" aria-label="导出团队非线性阶跃 JSON" data-testid="average-dq-aligned-step-export" disabled={!alignedStepEvidence} onClick={() => alignedStepEvidence && download(`${alignedStepEvidence.study_id}.json`, JSON.stringify(alignedStepEvidence, null, 2))}><Download size={15}/></button>
          </div>
        </article>
        <article className={studyCardClass('sienna', 'external-evidence-task')}>
          <button type="button" className="study-task-heading study-task-select" data-testid="study-select-sienna" aria-pressed={activeStudy === 'sienna'} onClick={() => setActiveStudy('sienna')}><span>06</span><small>OPEN-SOURCE BENCHMARK</small><em data-testid="study-status-sienna">{studyStatusText('sienna')}</em></button>
          <h3>Sienna Test 08 方程复核</h3>
          <p data-testid="sienna-test08-fixed-scope">按固定开源源码独立转写19状态 VSM 方程，重算平衡点残差和全部特征值；不要求本机安装 Julia。</p>
          <div className="study-task-actions">
            <button data-testid="sienna-test08-audit-run" onClick={runSiennaTest08Audit} disabled={siennaAuditRunning}>{siennaAuditRunning ? '正在重算19状态谱…' : '运行开源方程复核'}</button>
            <button className="icon-action" aria-label="导出 Sienna Test 08 复核 JSON" data-testid="sienna-test08-audit-export" disabled={!siennaAudit} onClick={() => siennaAudit && download(`${siennaAudit.benchmark_id}.json`, JSON.stringify(siennaAudit, null, 2))}><Download size={15}/></button>
          </div>
        </article>
      </div>

      <nav className="study-result-nav research-navigation" aria-label="研究结果切换">
        <div><small>RESULT FOCUS</small><b>{completedStudyCount} / {studyIds.length} 项已有结果</b></div>
        <div className="study-result-tabs">
          {studyIds.map(id => <button key={id} type="button" className={activeStudy === id ? 'active' : ''} aria-current={activeStudy === id ? 'page' : undefined} onClick={() => setActiveStudy(id)}>
            <span className={studyStates[id].running ? 'running' : studyStates[id].completed ? 'completed' : ''}/>{studyStates[id].label}
          </button>)}
        </div>
      </nav>
      {!activeStudyState.completed && <div className="panel study-result-empty research-navigation" data-testid="study-result-empty">
        <Activity size={24}/><div><b>{activeStudyState.label}{activeStudyState.running ? '正在计算' : '尚未运行'}</b><p>{activeStudyState.running ? '计算完成后，结果将在这里显示；切换视图不会中止后台请求。' : '从上方对应任务卡启动计算。选择任务只改变结果焦点，不会触发计算。'}</p></div>
      </div>}

      <div className="result-toolbar">
        <div><small>LIVE ANALYSIS</small><b>{result ? '当前结果可追溯' : '等待运行模型'}</b></div>
        <div className="inline-actions">
          <button disabled={!result || !completedInput} title="导出本次计算返回值与完整输入" onClick={() => result && completedInput && download(`${result.run_id}.json`, JSON.stringify({ ...result, analysis_input: completedInput }, null, 2))}><Download size={15}/>结果 JSON</button>
          <button data-testid="average-dq-save-baseline" disabled={!result || !completedInput} onClick={saveBaseline}><Save size={15}/>设为基准</button>
          {baseline && <button data-testid="average-dq-clear-baseline" onClick={() => setBaseline(null)}>清除基准</button>}
          <button disabled={!result || !completedInput} title="按本次成功计算的输入重新生成 HTML 报告" onClick={openReport}><BookOpenCheck size={15}/>分析报告</button>
        </div>
      </div>

      {baseline && <p className="scope-note" data-testid="average-dq-baseline-notice">已保留基准计算：{baseline.result.run_id}。基准仅保存在当前工作区，离开页面前请导出需要的对比记录。</p>}
      {baseline && result && completedInput && <section className="panel provenance-card average-dq-comparison" data-testid="average-dq-comparison">
        <div className="panel-title"><Gauge size={18}/><span>基准与当前方案对照</span><div className="inline-actions"><button data-testid="average-dq-comparison-export" onClick={exportComparison}><Download size={15}/>导出对比记录</button></div></div>
        <div className="table-scroll"><table>
          <thead><tr><th>指标</th><th>基准方案</th><th>当前方案</th></tr></thead>
          <tbody>
            <tr><td>计算标识</td><td data-testid="average-dq-comparison-baseline">{baseline.result.run_id}</td><td data-testid="average-dq-comparison-candidate">{result.run_id}</td></tr>
            <tr><td>闭环特征值参考判断</td><td>{baseline.result.result.stability === 'stable' ? '稳定' : baseline.result.result.stability === 'marginal' ? '临界' : '失稳'}</td><td>{result.result.stability === 'stable' ? '稳定' : result.result.stability === 'marginal' ? '临界' : '失稳'}</td></tr>
            <tr><td>最右特征值实部 / Hz</td><td>{baseline.result.result.dominant_mode.real_hz.toFixed(6)}</td><td>{result.result.dominant_mode.real_hz.toFixed(6)}</td></tr>
            <tr><td>主导振荡频率 / Hz</td><td>{baseline.result.result.dominant_mode.oscillation_frequency_hz.toFixed(6)}</td><td>{result.result.dominant_mode.oscillation_frequency_hz.toFixed(6)}</td></tr>
          </tbody>
        </table></div>
        <p>{inputChanges.length ? `两次输入共有 ${inputChanges.length} 项不同。下表列出前 40 项，导出文件保留全部差异与两次完整计算。` : '两次计算的输入相同，可用于检查重复计算的一致性。'}</p>
        {inputChanges.length > 0 && <div className="table-scroll"><table data-testid="average-dq-comparison-changes">
          <thead><tr><th>参数或设置</th><th>基准值</th><th>当前值</th></tr></thead>
          <tbody>{inputChanges.slice(0, 40).map(change => <tr key={change.field}><td>{change.label}</td><td>{formatCaseInputValue(change.before)}</td><td>{formatCaseInputValue(change.after)}</td></tr>)}</tbody>
        </table></div>}
        <p>此处比较同一平均值模型的两次计算，不代表控制方法优劣，也不将参数变化称为研究创新。</p>
      </section>}

      <div className="panel topology-card">
        <div className="panel-title"><Activity size={18}/><span>16 状态平均值 dq 模型</span><em>团队自建校核模型，不是论文 Fig. 8</em></div>
        <div className="topology">
          <div className="node converter"><span className="node-icon">VSM</span><b>平均调制 + 双闭环</b><small>L1–C–L2 滤波器</small></div>
          <div className="line"><span>PCC</span></div>
          <div className="node bus"><span className="node-icon">RL</span><b>外部并网线路</b><small>R={line.resistance_pu} · X={line.reactance_pu}</small></div>
          <div className="line"></div>
          <div className="node grid"><span className="node-icon">∞</span><b>无限大母线</b><small>{topology.base_values.frequency_hz} Hz</small></div>
        </div>
      </div>

      {result ? <>
        {result.result.port_sectoriality
          ? <PortSectorialityPanel data={result.result.port_sectoriality}/>
          : <p className="scope-note">本次结果未包含扇形性检查，请重启本地平台后重新运行分析。</p>}
        {result.result.decentralized_screening && <section className="panel" data-testid="average-dq-decentralized-screening">
          <h2>论文启发的分散式判据筛查</h2>
          <p className="scope-note">{result.result.decentralized_screening.interpretation}</p>
          <div className="table-scroll"><table>
            <thead><tr><th>表述方式</th><th>有限频点覆盖</th><th>小增益通过</th><th>小相位通过</th><th>未覆盖频点</th><th>待定频点</th><th>最大互联残差</th><th>最高变换条件数</th></tr></thead>
            <tbody>{Object.entries(result.result.decentralized_screening.modes).map(([mode, evidence]) => {
              const screening = evidence.screening
              const diagnostics = result.result.decentralized_screening!.diagnostics
              const names: Record<string, string> = { 'raw-dq': '原始 dq', 'virtual-admittance': '虚拟导纳补偿', 'power-polar': '功率极坐标', 'mixed-dynamic': '混合动态整形' }
              const maxValue = (values: Array<number | null> | undefined) => {
                const finite = values?.filter((value): value is number => value !== null && Number.isFinite(value)) ?? []
                return finite.length ? Math.max(...finite) : null
              }
              const residual = maxValue(diagnostics.interconnection_relative_residual[mode])
              const condition = maxValue(diagnostics.transformation_condition_number[mode])
              const statusLabels: Record<string, string> = {
                'gain-covered-on-grid': '所列频点均由小增益覆盖',
                'covered-on-grid-under-phase-branch-assumption': '在相位分支假设下覆盖所列频点',
                'not-covered-on-grid-under-phase-branch-assumption': '存在未覆盖频点',
                'indeterminate': '数值待定',
                'indeterminate-singular-network-sample': '数值待定',
              }
              const reasonLabels: Record<string, string> = {
                'singular-line-impedance': '线路阻抗奇异',
                'ill-conditioned-line-impedance': '线路阻抗病态',
                'invalid-line-admittance': '线路导纳无效',
                'ill-conditioned-transformation': '变换矩阵病态或奇异',
                'nonfinite-transformation': '变换结果超出数值范围',
                'interconnection-residual': '互联残差超限',
              }
              const unavailable = evidence.unavailable_samples ??
                result.result.decentralized_screening!.singular_network_frequencies_hz
                  .map(frequency_hz => ({ frequency_hz, reason: 'singular-line-impedance' }))
              const status = evidence.sampled_algebra_status
              const total = result.result.decentralized_screening!.frequencies_hz.length
              return <tr key={mode}>
                <th>{names[mode] ?? mode}</th>
                <td>{statusLabels[status] ?? status}
                  {unavailable.map(point => <div key={point.frequency_hz}>
                    {point.frequency_hz} Hz {reasonLabels[point.reason] ?? '频点不可用'}
                  </div>)}
                </td>
                <td>{screening?.counts.gain.pass ?? '—'} / {total}</td>
                <td>{screening?.counts.phase.pass ?? '—'} / {total}</td>
                <td>{screening?.counts.uncovered ?? '—'}</td>
                <td>{screening?.counts.indeterminate_coverage ?? '—'}</td>
                <td>{residual === null ? '—' : residual.toExponential(2)}</td>
                <td>{condition === null ? '—' : condition.toExponential(2)}</td>
              </tr>
            })}</tbody>
          </table></div>
        </section>}
        <div className="metrics four">
          <article className={stable ? 'metric good' : 'metric bad'}>{stable ? <CircleCheck/> : <ShieldAlert/>}<div><small>16 状态闭环极点</small><strong>{result.result.stability === 'stable' ? '参考稳定' : result.result.stability === 'marginal' ? '临界' : '参考失稳'}</strong><p>主导实部 {result.result.dominant_mode.real_hz.toFixed(6)} Hz</p></div></article>
          <article className="metric neutral"><Gauge/><div><small>主导振荡频率</small><strong>{result.result.dominant_mode.oscillation_frequency_hz.toFixed(4)} Hz</strong><p>由直接闭合矩阵得到</p></div></article>
          <article className="metric good"><CircleCheck/><div><small>工作点最大残差</small><strong>{maximumResidual?.toExponential(2)}</strong><p>含代数方程与动态方程</p></div></article>
          <article className="metric good"><CircleCheck/><div><small>端口—线路重组误差</small><strong>{result.result.port_interconnection_max_abs_error.toExponential(2)}</strong><p>独立闭环组装核对</p></div></article>
        </div>
        <div className="panel evidence-strip">
          <div><small>PCC 电流</small><b>{result.operating_point.grid_current_magnitude_pu.toFixed(5)} p.u.</b></div>
          <div><small>内部电压</small><b>{result.operating_point.internal_voltage_magnitude_pu.toFixed(5)} p.u.</b></div>
          <div><small>有功平衡残差</small><b>{result.operating_point.active_power_balance_residual_pu.toExponential(2)}</b></div>
          <div><small>匹配同步模态频率误差</small><b>{result.result.quasisteady_reduction_comparison.oscillation_frequency_relative_error === null ? '不适用' : `${(result.result.quasisteady_reduction_comparison.oscillation_frequency_relative_error * 100).toFixed(2)}%`}</b></div>
        </div>
        <div className="chart-grid">
          <div className="panel chart-card"><div className="panel-title"><Gauge size={18}/><span>闭环极点分布</span><em>虚轴右侧为失稳</em></div><EChart option={poleChart} style={{ height: 320 }}/></div>
          <div className="panel chart-card"><div className="panel-title"><Activity size={18}/><span>非线性—线性相角响应</span><em>小扰动实现核对</em></div><EChart option={responseChart} style={{ height: 320 }}/></div>
        </div>
        <div className="panel chart-card"><div className="panel-title"><Activity size={18}/><span>变流器端口导纳范数</span><em>网络流入变流器为正 · 全局同步 dq 坐标</em></div><EChart option={admittanceChart} style={{ height: 330 }}/></div>
        <div className="panel provenance-card"><div className="panel-title"><BookOpenCheck size={18}/><span>模型说明与适用范围</span></div><p>{result.model_scope.statement}</p><p>{result.result.quasisteady_reduction_comparison.interpretation}</p><dl><div><dt>模型层级</dt><dd>正序平均值 ODE，16 个状态</dd></div><div><dt>工作点同步刚度 Kδ</dt><dd>{result.result.quasisteady_reduction_comparison.synchronizing_stiffness_pu_per_rad.toFixed(5)} p.u./rad</dd></div><div><dt>匹配同步模态衰减率误差</dt><dd>{result.result.quasisteady_reduction_comparison.decay_rate_relative_error === null ? '不适用' : `${(result.result.quasisteady_reduction_comparison.decay_rate_relative_error * 100).toFixed(2)}%`}</dd></div><div><dt>硬件参数拟合</dt><dd>未进行</dd></div></dl></div>
      </> : <div className="panel empty-state"><Activity size={34}/><h2>编辑参数后运行16状态模型</h2><p>平台会先求解工作点并检查功率平衡，再计算闭环极点、端口导纳以及非线性—线性小扰动响应。</p></div>}
      {scanResult && <section className="research-output" data-testid="study-result-hierarchy" hidden={activeStudy !== 'hierarchy'}>
        <div className="panel evidence-strip">
          <div><small>扫描点数</small><b>{scanResult.result.point_count}</b></div>
          <div><small>两层分类一致</small><b>{scanResult.result.counts.agreement}</b></div>
          <div><small>两层分类不一致</small><b>{scanResult.result.counts.disagreement}</b></div>
          <div><small>不可计算点</small><b>{scanResult.result.counts.invalid}</b></div>
        </div>
        <div className="panel chart-card"><div className="panel-title"><ShieldAlert size={18}/><span>16状态—三状态 D–X 层级对照</span><em>逐点重算，不做显示层插值</em></div><EChart option={scanChart} style={{ height: 390 }}/>{firstDisagreement && <div className="evidence-strip"><div><small>首个失配锚点</small><b>D={firstDisagreement.damping_coefficient_pu}，X={firstDisagreement.line_reactance_pu}</b></div><div><small>16状态最右极点实部</small><b>{firstDisagreement.full_dominant_real_per_s?.toFixed(4)} s⁻¹</b></div><div><small>匹配同步模态实部</small><b>{firstDisagreement.matched_full_mode_real_per_s?.toFixed(4)} s⁻¹</b></div><div><small>主要参与状态</small><b>{firstDisagreement.full_dominant_participation?.slice(0, 4).map(item => stateNames[item.state] ?? item.state).join('、')}</b></div></div>}<p className="scope-note">{scanResult.model_scope.interpretation} {scanResult.model_scope.statement}</p></div>
      </section>}
      {ablationResult && <section className="research-output" data-study="ablation" data-testid="average-dq-ablation-results" hidden={activeStudy !== 'ablation'}>
        <div className="panel evidence-strip" data-testid="average-dq-ablation-summary">
          <div><small>固定消融点数</small><b>{ablationResult.result.point_count}</b></div>
          <div><small>整体稳定 / 失稳</small><b>{ablationResult.result.summary.stability_counts.stable} / {ablationResult.result.summary.stability_counts.unstable}</b></div>
          <div><small>额外模态 matched / pending</small><b>{ablationResult.result.summary.extra_mode_tracking_counts.matched} / {ablationResult.result.summary.extra_mode_tracking_counts.pending}</b></div>
        </div>
        <div className="panel chart-card" data-testid="average-dq-ablation-chart">
          <div className="panel-title"><ShieldAlert size={18}/><span>固定 19 点模态消融</span><em>D=60，外部线路 X=0.1 p.u.</em></div>
          <EChart option={ablationChart} style={{ height: 430 }}/>
        </div>
        <div className="panel" data-testid="average-dq-ablation-table" style={{ overflowX: 'auto' }}>
          <div className="panel-title"><BookOpenCheck size={18}/><span>消融工况与模态追踪证据</span></div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr>
              {['工况', '因素', '整体稳定性', '额外模态实部 / s⁻¹', '主要参与组', '追踪状态'].map(label => <th key={label} style={{ padding: '9px 8px', textAlign: 'left', borderBottom: '1px solid #dfe6ea' }}>{label}</th>)}
            </tr></thead>
            <tbody>{ablationResult.result.points.map(point => <tr key={point.scenario_id} data-testid={`average-dq-ablation-row-${point.scenario_id}`}>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{point.scenario_id}</td>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{formatAblationFactors(point.factors)}</td>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{point.stability === 'stable' ? '稳定' : point.stability === 'marginal' ? '临界' : '失稳'}</td>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{point.extra_mode.pole.real_per_s.toFixed(6)}</td>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{leadingParticipationGroup(point.extra_group_participation)}</td>
              <td style={{ padding: '8px', borderBottom: '1px solid #edf1f3' }}>{point.extra_mode.status}</td>
            </tr>)}</tbody>
          </table>
          <p className="scope-note" data-testid="average-dq-ablation-tracking-boundary">{ablationResult.model_scope.tracking_boundary}</p>
        </div>
      </section>}
      {boundaryResult && <section className="research-output" data-study="boundary" data-testid="average-dq-boundary-results" hidden={activeStudy !== 'boundary'}>
        <div className="panel evidence-strip" data-testid="average-dq-boundary-summary">
          <div><small>冻结单因素路径</small><b>{boundaryResult.result.path_count}</b></div>
          <div><small>附加模态 / 整体边界收敛</small><b>{boundaryResult.result.converged_extra_mode_boundaries} / {boundaryResult.result.converged_overall_boundaries}</b></div>
          <div><small>两类边界一致</small><b>{boundaryResult.result.agreeing_boundary_count} / {boundaryResult.result.path_count}</b></div>
        </div>
        <div className="panel chart-card" data-testid="average-dq-boundary-chart">
          <div className="panel-title"><Activity size={18}/><span>四条单因素临界边界</span><em>对数中点二分 · 逐点重建工作点</em></div>
          <EChart option={boundaryChart} style={{ height: 360 }}/>
        </div>
        <div className="panel boundary-table" data-testid="average-dq-boundary-table">
          <div className="panel-title"><BookOpenCheck size={18}/><span>临界倍率与模态交接</span></div>
          <div className="table-scroll">
            <table>
              <thead><tr>{['路径', '筛查端点', '附加模态边界', '整体稳定边界', '一致', '边界后模态交接', '计算点数'].map(label => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{boundaryResult.result.paths.map(path => <tr key={path.path_id} data-testid={`average-dq-boundary-row-${path.factor_name}`}>
                <td>{path.label_zh}</td>
                <td>{path.screening_endpoint_factor.toFixed(3)}</td>
                <td>{path.extra_mode_boundary.factor_value?.toFixed(6) ?? path.extra_mode_boundary.status}</td>
                <td>{path.overall_stability_boundary.factor_value?.toFixed(6) ?? path.overall_stability_boundary.status}</td>
                <td>{path.boundaries_agree === null ? '待定' : path.boundaries_agree ? '是' : '否'}</td>
                <td>{path.mode_handoff_observed ? '观察到' : '未观察到'}</td>
                <td>{path.trial_count}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="average-dq-boundary-interpretation">{boundaryResult.result.interpretation_boundary}</p>
        </div>
      </section>}
      {portIdentificationResult && <section className="research-output" data-study="port" data-testid="average-dq-port-identification-results" hidden={activeStudy !== 'port'}>
        <div className="panel evidence-strip" data-testid="average-dq-port-identification-summary">
          <div><small>三频点判定</small><b>{portIdentificationResult.result.summary.passed ? '全部通过' : '存在未通过点'}</b></div>
          <div><small>最大幅值误差</small><b>{(portIdentificationResult.result.summary.maximum_magnitude_relative_error * 100).toFixed(4)}%</b></div>
          <div><small>最大相位误差</small><b>{portIdentificationResult.result.summary.maximum_phase_error_deg.toFixed(4)}°</b></div>
          <div><small>幅值减半最大变化</small><b>{(portIdentificationResult.result.amplitude_halving_check_at_2hz.maximum_element_relative_difference * 100).toFixed(4)}%</b></div>
        </div>
        <div className="panel port-identification-table" data-testid="average-dq-port-identification-table">
          <div className="panel-title"><Activity size={18}/><span>非线性辨识—端口线性化对照</span><em>固定全局同步 dq · 网络流向设备为正</em></div>
          <div className="table-scroll">
            <table>
              <thead><tr>{['频率 / Hz', '舍弃周期', '求解器', '最大幅值误差', '最大相位误差', '最大残差', 'cond(V)', '判定'].map(label => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{portIdentificationResult.result.points.map(point => <tr key={point.frequency_hz} data-testid={`average-dq-port-identification-row-${point.frequency_hz}`}>
                <td>{point.frequency_hz}</td>
                <td>{point.settling_periods}</td>
                <td>{point.solver_method}</td>
                <td>{(point.maximum_magnitude_relative_error * 100).toFixed(5)}%</td>
                <td>{point.maximum_phase_error_deg.toFixed(5)}°</td>
                <td>{(point.maximum_harmonic_residual_ratio * 100).toFixed(5)}%</td>
                <td>{point.voltage_matrix_condition_number.toFixed(4)}</td>
                <td>{point.passed ? '通过' : '未通过'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="average-dq-port-identification-boundary">{portIdentificationResult.model_scope.statement} 设备开端口矩阵并非渐近稳定，因此采用稳定闭环源电压注入；本结果不评价论文稳定性充分条件。</p>
        </div>
      </section>}
      {externalEvidence && <section className="research-output" data-study="external" data-testid="mathworks-external-evidence-results" hidden={activeStudy !== 'external'}>
        <div className="panel evidence-strip" data-testid="mathworks-external-evidence-summary">
          <div><small>三点 SCR 供应商分类</small><b>{externalEvidence.summary.three_point_vendor_outcomes.join(' / ')}</b></div>
          <div><small>2×4 因子稳定点</small><b>{externalEvidence.summary.factorial_stable_point_count} / {externalEvidence.summary.factorial_point_count}</b></div>
          <div><small>供应商分类过渡区 / p.u.</small><b>[{externalEvidence.summary.vendor_classification_bracket_pu.map(value => value.toFixed(5)).join(', ')}]</b></div>
          <div><small>项目跟踪门已测区间 / p.u.</small><b>[{externalEvidence.summary.project_tracking_observed_bracket_pu.map(value => value.toFixed(4)).join(', ')}] · {externalEvidence.summary.project_tracking_target_achieved ? '目标已达成' : '目标未达成'}</b></div>
        </div>
        <div className="panel external-evidence-panel">
          <div className="panel-title"><BookOpenCheck size={18}/><span>固定版本外部时域参照</span><em>MathWorks {externalEvidence.source.release_tag} · MATLAB R{externalEvidence.source.matlab_release}</em></div>
          <p data-testid="mathworks-external-evidence-boundary">{externalEvidence.scope.statement} 本证据不评价论文稳定性充分条件，也不构成实物或硬件在环确认。</p>
        </div>
        {crossModelComparison && <div className="panel cross-model-comparison" data-testid="mathworks-team-comparison-results">
          <div className="panel-title"><Activity size={18}/><span>外部时域分类—团队局部极点对照</span><em>D_team = 50·D_MW · |Z源| = 1/SCR</em></div>
          <div className="panel evidence-strip" data-testid="mathworks-team-comparison-summary">
            <div><small>固定对齐点</small><b>{crossModelComparison.summary.point_count}</b></div>
            <div><small>分类一致</small><b>{crossModelComparison.summary.classification_agreement_count} / {crossModelComparison.summary.point_count}</b></div>
            <div><small>分类不一致</small><b>{crossModelComparison.summary.classification_disagreement_count}</b></div>
            <div><small>定量过渡位置</small><b>{crossModelComparison.boundary_comparison.quantitative_transition_reproduced ? '已复现' : '未复现'}</b></div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr>{['SCR', 'D_MW / p.u./Hz', 'D_team', '外部时域', '团队 P*=0.6', '团队 P*=0.8', '对照'].map(label => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{crossModelComparison.points.map(point => <tr key={`${point.scr}-${point.damping_mathworks_pu_per_hz}`} data-testid={`mathworks-team-row-${point.scr}-${point.damping_mathworks_pu_per_hz}`}>
                <td>{point.scr}</td>
                <td>{point.damping_mathworks_pu_per_hz}</td>
                <td>{point.damping_team_native_pu_per_pu_frequency.toFixed(3)}</td>
                <td>{point.external_vendor_outcome === 'Stable' ? '稳定' : '失稳'}</td>
                <td>{point.team_pre_step_stability === 'stable' ? '稳定' : point.team_pre_step_stability === 'unstable' ? '失稳' : '临界'}</td>
                <td>{point.team_post_step_stability === 'stable' ? '稳定' : point.team_post_step_stability === 'unstable' ? '失稳' : '临界'}</td>
                <td className={point.classification_agreement ? 'comparison-agree' : 'comparison-disagree'}>{point.classification_agreement ? '一致' : '不一致'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="boundary-comparison-grid" data-testid="mathworks-team-boundary-comparison">
            <div><small>MathWorks 供应商时域分类区间</small><b>[{crossModelComparison.boundary_comparison.external_vendor_classification_bracket_pu_per_hz.map(value => value.toFixed(5)).join(', ')}] p.u./Hz</b></div>
            {crossModelComparison.boundary_comparison.team_local_eigenvalue_boundaries.map(boundary => <div key={boundary.active_power_setpoint_pu}><small>团队局部极点边界 · P*={boundary.active_power_setpoint_pu}</small><b>{boundary.damping_mw_equivalent_pu_per_hz.toFixed(6)} p.u./Hz 等效值</b></div>)}
          </div>
          <p className="scope-note" data-testid="mathworks-team-comparison-boundary">{crossModelComparison.summary.interpretation} {crossModelComparison.scope.statement} 外部供应商时域阈值与团队局部特征根并非同一种证据，差值不命名为预测误差。</p>
        </div>}
        {alignedStepEvidence && <div className="panel cross-model-comparison" data-testid="average-dq-aligned-step-results">
          <div className="panel-title"><Activity size={18}/><span>团队模型三点非线性有功阶跃</span><em>Radau + LSODA · P*=0.6→0.8 p.u.</em></div>
          <div className="panel evidence-strip" data-testid="average-dq-aligned-step-summary">
            <div><small>固定对照点</small><b>{alignedStepEvidence.summary.point_count}</b></div>
            <div><small>双求解器一致</small><b>{alignedStepEvidence.summary.solver_agreement_count} / {alignedStepEvidence.summary.point_count}</b></div>
            <div><small>原分歧点 D=1.056</small><b>{formatStepOutcome(alignedStepEvidence.summary.disagreement_coordinate_outcome)}</b></div>
            <div><small>D=0.6</small><b>{formatStepOutcome(alignedStepEvidence.points[0].study_outcome)}</b></div>
          </div>
          <EChart option={alignedStepChart} style={{ height: 360 }}/>
          <div className="table-scroll">
            <table>
              <thead><tr>{['D_MW / p.u./Hz', '外部分类', '团队局部极点', '团队非线性阶跃', '退出事件', '最大频差 / Hz', '有功整定 / s'].map(label => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{alignedStepEvidence.points.map(point => {
                const solver = point.solver_results.find(item => item.method === 'Radau') ?? point.solver_results[0]
                return <tr key={point.damping_mathworks_pu_per_hz} data-testid={`average-dq-aligned-step-row-${point.damping_mathworks_pu_per_hz}`}>
                  <td>{point.damping_mathworks_pu_per_hz}</td>
                  <td>{point.external_vendor_outcome === 'Stable' ? '稳定' : '失稳'}</td>
                  <td>{point.team_post_step_local_stability === 'stable' ? '稳定' : point.team_post_step_local_stability === 'unstable' ? '失稳' : '临界'}</td>
                  <td className={point.study_outcome === 'converged_within_horizon' ? 'comparison-agree' : 'comparison-disagree'}>{formatStepOutcome(point.study_outcome)}</td>
                  <td>{solver.event_name === 'grid_current_limit' ? '电网侧电流诊断限值' : solver.event_name ?? '无'}</td>
                  <td>{solver.maximum_frequency_deviation_hz?.toFixed(6) ?? '—'}</td>
                  <td>{solver.active_power_settling_time_s?.toFixed(2) ?? '—'}</td>
                </tr>
              })}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="average-dq-aligned-step-boundary">D=1.056 在团队模型中由两种求解器共同确认于8秒内收敛，因此当前分歧不能归结为该团队模型在同一阶跃下的大扰动失稳；后续应优先核对两套模型的内环、滤波、限幅、初始化与分类器差异，但现有证据尚不能唯一归因。D=0.6 只报告“越出团队模型诊断范围”，不等同于物理失稳。该结果不是可信 EMT、硬件确认或论文稳定性充分条件验证。</p>
        </div>}
      </section>}
      {siennaAudit && <section className="research-output panel cross-model-comparison" data-study="sienna" data-testid="sienna-test08-audit-results" hidden={activeStudy !== 'sienna'}>
          <div className="panel-title"><BookOpenCheck size={18}/><span>Sienna Test 08 · 19状态开源方程复核</span><em>PSID v0.16.2 · BSD-3-Clause</em></div>
          <div className="panel evidence-strip" data-testid="sienna-test08-audit-summary">
            <div><small>状态数</small><b>{siennaAudit.model_contract.state_count}</b></div>
            <div><small>平衡点残差</small><b>{siennaAudit.results.initial_residual_inf.toExponential(2)}</b></div>
            <div><small>特征值最大误差 / s⁻¹</small><b>{siennaAudit.results.matched_eigenvalue_max_error_per_s.toExponential(2)}</b></div>
            <div><small>冻结谱基频</small><b>{siennaAudit.model_contract.system_frequency_hz_used_by_frozen_result} Hz</b></div>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-common-lcl-summary">
            <div><small>共有 LCL 状态</small><b>{siennaAudit.common_lcl_isomorphism.common_layer.state_count}</b></div>
            <div><small>状态矩阵最大差 / s⁻¹</small><b>{siennaAudit.common_lcl_isomorphism.results.state_matrix_max_abs_difference_per_s.toExponential(2)}</b></div>
            <div><small>输入矩阵最大差 / s⁻¹</small><b>{siennaAudit.common_lcl_isomorphism.results.input_matrix_max_abs_difference_per_s.toExponential(2)}</b></div>
            <div><small>1% Xg 错配反例 / s⁻¹</small><b>{siennaAudit.common_lcl_isomorphism.results.counterfactual.state_matrix_max_abs_difference_per_s.toFixed(3)}</b></div>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-inner-control-summary">
            <div><small>双 PI 状态换元</small><b>{siennaAudit.inner_control_mapping.pi_state_mapping.status === 'passed' ? '通过' : '失败'}</b></div>
            <div><small>参数对齐后补偿残差</small><b>{siennaAudit.inner_control_mapping.compensation_mapping.parameter_only_aligned_max_abs_difference.toFixed(3)}</b></div>
            <div><small>完整内环同构</small><b>{siennaAudit.inner_control_mapping.scope.test08_and_team_complete_inner_controls_isomorphic ? '是' : '否'}</b></div>
            <div><small>未闭合结构项</small><b>R<sub>f</sub>i<sub>f</sub></b></div>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-common-inner-loop-summary">
            <div><small>共有内环状态</small><b>{siennaAudit.common_inner_loop.common_model.state_count}</b></div>
            <div><small>双路径方程门</small><b>{siennaAudit.common_inner_loop.status === 'passed' ? '通过' : '失败'}</b></div>
            <div><small>最大匹配谱位移 / s⁻¹</small><b>{siennaAudit.common_inner_loop.structural_choice_sensitivity.maximum_matched_eigenvalue_displacement_per_s.toFixed(3)}</b></div>
            <div><small>两路径固定输入分类</small><b>{siennaAudit.common_inner_loop.variants.both_omit_resistive_drop_feedforward.stable_by_eigenvalues ? '稳定' : '失稳'} / {siennaAudit.common_inner_loop.variants.both_include_resistive_drop_feedforward.stable_by_eigenvalues ? '稳定' : '失稳'}</b></div>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-active-damping-summary">
            <div><small>共有有源阻尼状态</small><b>{siennaAudit.common_active_damping.active_damping_contract.filter_state_count}</b></div>
            <div><small>关闭 Rfif 路径 α 变化 / s⁻¹</small><b>{siennaAudit.common_active_damping.variants.both_omit_resistive_drop_feedforward.spectral_abscissa_change_per_s.toFixed(3)}</b></div>
            <div><small>加入 Rfif 路径 α 变化 / s⁻¹</small><b>{siennaAudit.common_active_damping.variants.both_include_resistive_drop_feedforward.spectral_abscissa_change_per_s.toFixed(3)}</b></div>
            <div><small>“仅缺有源阻尼”假设</small><b>{siennaAudit.common_active_damping.hypothesis_test.supported_for_both_structural_paths ? '支持' : '不支持'}</b></div>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-modal-fingerprint-summary">
            <div><small>10状态命名支路频率</small><b>{siennaAudit.common_inner_loop_modal_fingerprint.variants['10_state_omit_rfif'].baseline_named_branch.eigenvalue.oscillation_frequency_hz.toFixed(2)} Hz</b></div>
            <div><small>网侧滤波电流参与度</small><b>{(100 * siennaAudit.common_inner_loop_modal_fingerprint.variants['10_state_omit_rfif'].baseline_named_branch.group_participation_frozen_coordinates.grid_side_filter_current).toFixed(1)}%</b></div>
            <div><small>局部实部灵敏度首项</small><b>X2（滤波器）</b></div>
            <div><small>电气—控制相互作用假设</small><b>{siennaAudit.common_inner_loop_modal_fingerprint.hypothesis_test.consistent_in_all_four_variants ? '有界支持' : '不支持'}</b></div>
          </div>
          <div className="table-scroll" data-testid="sienna-team-modal-fingerprint-table">
            <table>
              <thead><tr><th>中间模型</th><th>频率 / Hz</th><th>网侧滤波电流</th><th>电压 PI</th><th>局部灵敏度首项</th><th>最大实部位移 / s⁻¹</th></tr></thead>
              <tbody>{Object.entries(siennaAudit.common_inner_loop_modal_fingerprint.variants).map(([variantName, variant]) => {
                const topSensitivity = variant.sensitivity_ranking[0]
                const participation = variant.baseline_named_branch.group_participation_frozen_coordinates
                return <tr key={variantName}>
                  <td>{variantName.replace('_state_', '状态 · ').replace('omit_rfif', '关闭 Rfif').replace('include_rfif', '加入 Rfif')}</td>
                  <td>{variant.baseline_named_branch.eigenvalue.oscillation_frequency_hz.toFixed(3)}</td>
                  <td>{(100 * participation.grid_side_filter_current).toFixed(1)}%</td>
                  <td>{(100 * participation.voltage_pi).toFixed(1)}%</td>
                  <td>{topSensitivity.factor_name === 'grid_side_filter_reactance' ? 'X2（网侧滤波电抗）' : topSensitivity.factor_name}</td>
                  <td>{topSensitivity.maximum_absolute_real_shift_per_s.toFixed(3)}</td>
                </tr>
              })}</tbody>
            </table>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-common-outer-loop-summary">
            <div><small>共有外环中间模型</small><b>{siennaAudit.common_outer_loop.model_contract.state_count} 状态</b></div>
            <div><small>电容端测量谱横坐标 / s⁻¹</small><b>{siennaAudit.common_outer_loop.variants.filter_capacitor.spectral_abscissa_per_s.toFixed(3)}</b></div>
            <div><small>PCC 测量谱横坐标 / s⁻¹</small><b>{siennaAudit.common_outer_loop.variants.pcc.spectral_abscissa_per_s.toFixed(3)}</b></div>
            <div><small>混用功率端口反例 / s⁻¹</small><b>{siennaAudit.common_outer_loop.counterexample.state_matrix_max_abs_difference_per_s.toFixed(1)}</b></div>
          </div>
          <div className="table-scroll" data-testid="sienna-team-common-outer-loop-table">
            <table>
              <thead><tr><th>双方共同功率测量端口</th><th>平衡点残差</th><th>方程矩阵差 / s⁻¹</th><th>低频支路 / Hz</th><th>宽频支路 / Hz</th><th>固定输入分类</th></tr></thead>
              <tbody>{Object.entries(siennaAudit.common_outer_loop.variants).map(([port, variant]) => {
                const lowMode = variant.oscillatory_modes.find(mode => mode.frequency_hz > 2 && mode.frequency_hz < 5)
                const wideMode = variant.oscillatory_modes.find(mode => mode.frequency_hz > 90 && mode.frequency_hz < 130)
                return <tr key={port}>
                  <td>{port === 'filter_capacitor' ? '滤波电容端' : 'PCC'}</td>
                  <td>{variant.equilibrium_residual_inf.toExponential(2)}</td>
                  <td>{variant.state_matrix_max_abs_difference_per_s.toExponential(2)}</td>
                  <td>{lowMode?.frequency_hz.toFixed(3) ?? '—'}</td>
                  <td>{wideMode?.frequency_hz.toFixed(3) ?? '—'}</td>
                  <td>{variant.stable_by_eigenvalues ? '稳定' : '失稳'}</td>
                </tr>
              })}</tbody>
            </table>
          </div>
          <div className="panel evidence-strip" data-testid="sienna-team-active-power-delay-summary">
            <div><small>共同延迟模型</small><b>{siennaAudit.common_active_power_measurement_delay.model_contract.state_count} 状态</b></div>
            <div><small>两种端口扫描点</small><b>{Object.values(siennaAudit.common_active_power_measurement_delay.variants).reduce((total, variant) => total + variant.points.length, 0)}</b></div>
            <div><small>低频支路位移更显著</small><b>{siennaAudit.common_active_power_measurement_delay.hypothesis_test.supported_in_both_port_conventions ? '有界支持' : '不支持'}</b></div>
            <div><small>混用功率端口反例 / s⁻¹</small><b>{siennaAudit.common_active_power_measurement_delay.counterexample.state_matrix_max_abs_difference_per_s.toFixed(1)}</b></div>
          </div>
          <div className="table-scroll" data-testid="sienna-team-active-power-delay-table">
            <table>
              <thead><tr><th>共同功率测量端口</th><th>T<sub>m</sub> / s</th><th>低频支路实部 / s⁻¹</th><th>低频 / Hz</th><th>宽频支路实部 / s⁻¹</th><th>宽频 / Hz</th><th>谱横坐标 / s⁻¹</th></tr></thead>
              <tbody>{Object.entries(siennaAudit.common_active_power_measurement_delay.variants).flatMap(([port, variant]) => variant.points.map(point => <tr key={`${port}-${point.active_power_time_constant_s}`}>
                <td>{port === 'filter_capacitor' ? '滤波电容端' : 'PCC'}</td>
                <td>{point.active_power_time_constant_s.toFixed(3)}</td>
                <td>{point.low_frequency_mode.pole.real_per_s.toFixed(3)}</td>
                <td>{point.low_frequency_mode.pole.frequency_hz.toFixed(3)}</td>
                <td>{point.wide_frequency_mode.pole.real_per_s.toFixed(3)}</td>
                <td>{point.wide_frequency_mode.pole.frequency_hz.toFixed(3)}</td>
                <td>{point.spectral_abscissa_per_s.toFixed(3)}</td>
              </tr>))}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="sienna-team-active-power-delay-boundary">两种共同端口约定下，低频命名支路均在已测 T<sub>m</sub>=0.025～0.05 s 之间穿越虚轴；约 112 Hz 的宽频支路在扫描起点已经失稳，且位移很小。因此这里得到的是“有功功率测量延迟主要牵动同步低频支路”的有界数值证据，不是整机 Hopf 稳定裕度，也没有比较调制、PLL 或外部网络动态。</p>
          <div className="panel evidence-strip" data-testid="sienna-team-common-pll-summary">
            <div><small>共同 PLL 中间模型</small><b>{siennaAudit.common_pll_measurement.model_contract.state_count} 状态</b></div>
            <div><small>方程门</small><b>{siennaAudit.common_pll_measurement.hypothesis_tests.four_common_equations_match ? '四组通过' : '存在失败'}</b></div>
            <div><small>关闭阻尼负对照</small><b>{siennaAudit.common_pll_measurement.hypothesis_tests.damping_off_is_structural_negative_control ? '通过' : '失败'}</b></div>
            <div><small>测量位置效应结论</small><b>{siennaAudit.common_pll_measurement.hypothesis_tests.named_modes_resolved ? '已解析' : '模态待定'}</b></div>
          </div>
          <div className="table-scroll" data-testid="sienna-team-common-pll-table">
            <table>
              <thead><tr><th>PLL 电压测量点</th><th>VSM—PLL 阻尼</th><th>低频支路实部 / s⁻¹</th><th>低频 / Hz</th><th>低频追踪</th><th>宽频实部 / s⁻¹</th><th>全谱分类</th></tr></thead>
              <tbody>{Object.entries(siennaAudit.common_pll_measurement.cases).map(([caseId, studyCase]) => <tr key={caseId}>
                <td>{studyCase.pll_voltage_port === 'filter_capacitor' ? '滤波电容端' : 'PCC'}</td>
                <td>{studyCase.damping_gain === 0 ? '关闭' : `开启（kd=${studyCase.damping_gain.toFixed(0)}）`}</td>
                <td>{studyCase.low_frequency_mode.pole.real_per_s.toFixed(3)}</td>
                <td>{studyCase.low_frequency_mode.pole.frequency_hz.toFixed(3)}</td>
                <td>{studyCase.continuation?.status === 'pending' ? '待定（实轴过渡）' : studyCase.low_frequency_mode.tracking.status === 'anchor' ? '锚点' : '已追踪'}</td>
                <td>{studyCase.wide_frequency_mode.pole.real_per_s.toFixed(3)}</td>
                <td>{studyCase.stable_by_eigenvalues ? '稳定' : '失稳'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="sienna-team-common-pll-boundary">四个18状态算例把 PLL 电压测量位置与 VSM—PLL 阻尼开关分开。关闭阻尼时，PLL 到原14状态变流器子系统的反馈严格为零，构成负对照；开启阻尼后，电容端低频支路可经自适应加密追踪到 0.743 Hz，而 PCC 支路在接近实轴时触发既有拒绝门，故测量位置效应暂列“模态待定”，不以端点最近根替代连续模态身份。所有算例仍保留原有宽频失稳支路，因此不是整机稳定裕度。</p>
          <div className="panel evidence-strip" data-testid="sienna-team-modulation-delay-summary">
            <div><small>局部 dq 惯性环节方程门</small><b>{siennaAudit.common_modulation_delay.status === 'passed' ? '通过' : '失败'}</b></div>
            <div><small>物理坐标换元误差 / s⁻¹</small><b>{siennaAudit.physical_modulation_lag.maximum_state_matrix_difference_per_s.toExponential(2)}</b></div>
            <div><small>错误混同反例 / s⁻¹</small><b>{siennaAudit.physical_modulation_lag.minimum_local_dq_vs_physical_matrix_difference_per_s.toFixed(1)}</b></div>
            <div><small>Padé 阶次敏感性</small><b>{siennaAudit.delay_approximation.band_summary.phase_error_decreases_through_order_three ? '通过' : '失败'}</b></div>
          </div>
          <div className="table-scroll" data-testid="sienna-team-delay-realization-table">
            <table>
              <thead><tr><th>命名支路</th><th>频率 / Hz</th><th>ωT</th><th>局部 dq 滞后幅值</th><th>局部 dq 滞后相位误差</th><th>一阶 Padé 相位误差</th><th>三阶 Padé 相位误差</th></tr></thead>
              <tbody>{Object.entries(siennaAudit.delay_approximation.named_frequency_comparison).map(([mode, point]) => <tr key={mode}>
                <td>{mode === 'low_frequency_mode' ? '低频同步支路' : '宽频内环—LCL 支路'}</td>
                <td>{point.frequency_hz.toFixed(3)}</td>
                <td>{point.dimensionless_omega_delay.toFixed(3)}</td>
                <td>{point.local_dq_first_order_lag.magnitude.toFixed(4)}</td>
                <td>{point.local_dq_first_order_lag.phase_error_deg_against_exact.toFixed(4)}°</td>
                <td>{point.pade['1'].phase_error_deg_against_exact.toFixed(4)}°</td>
                <td>{point.pade['3'].phase_error_deg_against_exact.toExponential(2)}°</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="sienna-team-delay-realization-boundary">这里依次区分三种对象：控制器局部 dq 分量的一阶惯性环节、物理固定坐标系中的一阶惯性环节，以及单位幅值的纯时延与 Padé 有理近似。前两者已经分别建立坐标换元检验；纯时延与 Padé 当前只比较 0～200 Hz 频率响应，没有把 Padé 附加极点解释为物理模态，也没有声称完成含精确纯时延的闭环特征根分析。1 ms 下，低频支路的各实现近似重合，而宽频支路的局部 dq 一阶惯性环节出现明显幅值衰减，因此不能把它直接写成“PWM 纯时延”。</p>
          <div className="panel evidence-strip" data-testid="average-dq-external-line-summary">
            <div><small>动态线路端口重组</small><b>{siennaAudit.external_line_dynamics.hypothesis_tests.h1_dynamic_reassembly_passed ? '通过' : '失败'}</b></div>
            <div><small>固定线路 X/R</small><b>{siennaAudit.external_line_dynamics.model_contract.line_x_over_r.toFixed(0)}</b></div>
            <div><small>基准同步支路实部变化 / s⁻¹</small><b>{siennaAudit.external_line_dynamics.hypothesis_tests.h2_baseline_dynamic_low_mode_moves_right.dynamic_minus_static_real_per_s.toFixed(4)}</b></div>
            <div><small>位移随 X 单调增大</small><b>{siennaAudit.external_line_dynamics.hypothesis_tests.h3_low_mode_shift_magnitude_increases_with_reactance.result === 'supported-in-bounded-study' ? '有界支持' : '不支持'}</b></div>
          </div>
          <div className="table-scroll" data-testid="average-dq-external-line-table">
            <table>
              <thead><tr><th>线路 X / p.u.</th><th>静态线路谱横坐标 / s⁻¹</th><th>动态 RL 线路谱横坐标 / s⁻¹</th><th>静态/动态分类</th><th>动态端中频支路 / Hz</th><th>同步支路实部变化 / s⁻¹</th><th>内环—LCL 支路追踪</th></tr></thead>
              <tbody>{siennaAudit.external_line_dynamics.cases.map(studyCase => {
                const staticPoint = studyCase.points.find(point => point.line_dynamics_fraction === 0)!
                const dynamicPoint = studyCase.points.find(point => point.line_dynamics_fraction === 1)!
                return <tr key={studyCase.line_reactance_pu}>
                  <td>{studyCase.line_reactance_pu.toFixed(2)}</td>
                  <td>{staticPoint.spectral_abscissa_per_s.toFixed(4)}</td>
                  <td>{dynamicPoint.spectral_abscissa_per_s.toFixed(4)}</td>
                  <td>{staticPoint.stable_by_eigenvalues ? '稳定' : '失稳'} / {dynamicPoint.stable_by_eigenvalues ? '稳定' : '失稳'}</td>
                  <td>{dynamicPoint.intermediate_frequency_mode.pole.frequency_hz.toFixed(3)}</td>
                  <td>{studyCase.dynamic_minus_static_low_mode_real_per_s.toFixed(4)}</td>
                  <td>{studyCase.wide_frequency_mode_resolved ? '已追踪' : '模态待定'}</td>
                </tr>
              })}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="average-dq-external-line-boundary">本对照在团队平均值 dq 单机无穷大母线模型中保持设备16状态、加载工作点和线路工频阻抗不变，只改变外部线路电磁暂态的保留程度；中间 α 值仅用于模态连续追踪，不是实际线路参数。X=0.2 p.u. 时静态线路为稳定、动态 RL 线路为失稳，决定谱横坐标的是约 6.89 Hz 的中频振荡支路；该支路是在全谱分类差异出现后增加的事后诊断量，不进入预注册 H2/H3。X=0.5 p.u. 的内环—LCL 支路靠近静态端时触发特征值距离门，保留为模态待定。结果不是 Sienna 或 Chatterjee—Geng 算例复现，也不证明静态线路一般会高估 Hopf 稳定裕度。</p>
          <div className="panel evidence-strip" data-testid="sienna-test08-run-readiness-summary">
            <div><small>上游固定基线</small><b>{siennaAudit.third_party_run_readiness.decisions.source_only_julia_baseline_may_be_run ? '可独立复跑' : '尚不可复跑'}</b></div>
            <div><small>原始整机逐根比较</small><b>{siennaAudit.third_party_run_readiness.decisions.root_by_root_cross_model_eigenvalue_comparison_ready ? '已就绪' : '未就绪'}</b></div>
            <div><small>状态维数</small><b>{siennaAudit.third_party_run_readiness.state_count_pair.sienna_test08} / {siennaAudit.third_party_run_readiness.state_count_pair.team_average_dq}</b></div>
            <div><small>未闭合研究门</small><b>{siennaAudit.third_party_run_readiness.blocking_conditions.length}</b></div>
            <div><small>静态网络中间层</small><b>{siennaAudit.static_network_mapping.status === 'passed' ? '方程门通过' : '方程门失败'}</b></div>
            <div><small>加载静态网络中间算例</small><b>{siennaAudit.common_static_network.status === 'passed' ? '方程门通过' : '方程门失败'}</b></div>
            <div><small>双路径矩阵差 / s⁻¹</small><b>{siennaAudit.common_static_network.verification_summary.maximum_state_matrix_difference_per_s.toExponential(2)}</b></div>
          </div>
          <p className="scope-note" data-testid="sienna-test08-run-readiness-boundary">M3.4 就绪性审计区分“复跑上游固定基线”与“验证团队模型”两件事。现阶段可以在隔离环境复跑 Sienna Test 08，以确认其固定19状态基线。经系统基值到设备基值换算并反转端口电流正方向后，双方共有的零状态静态两母线网络电压—电流映射已经通过方程门；在此基础上，两种共同功率测量端口的13状态加载中间算例也已重新求解平衡点并通过双路径状态矩阵核验。它们均存在右半平面特征根，只用于方程核验，不作为稳定参照。团队原始模型采用动态 RL 线路，上述中间层等价不能替代原始外部网络同构。原始完整内环、功率测量端口、加载整机工作点、外部网络方程和状态维数仍未同时闭合，故16状态团队模型与19状态 Test 08 尚不具备逐根特征值比较的科学前提。本审计没有检测或安装 Julia，也没有运行 PSCAD。</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>最右侧计算极点实部 / s⁻¹</th><th>虚部 / s⁻¹</th><th>频率 / Hz</th></tr></thead>
              <tbody>{siennaAudit.results.computed_eigenvalues.slice(-5).reverse().map((pole, index) => <tr key={`${pole.real_per_s}-${pole.imag_per_s}-${index}`}>
                <td>{pole.real_per_s.toFixed(6)}</td><td>{pole.imag_per_s.toFixed(6)}</td><td>{pole.oscillation_frequency_hz.toFixed(6)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="scope-note" data-testid="sienna-test08-audit-boundary">该复核按固定源码独立转写方程，并在 60 Hz 下重现上游冻结初值与19个特征值；同时确认两套方程共有的六状态 LCL 层在坐标旋转后等价，1% 网侧滤波电抗错配会被反例门检出。双 PI 的四个积分状态可通过 η=Kᵢξ 严格换元，但原始完整内环仍未同构：即使对齐 Sienna 暴露的前馈与有源阻尼开关，团队电压指令中的 Rfif 电阻压降前馈仍无 Test 08 对应增益。软件因此保留两个不改动原始基线的10状态中间算例，分别让双方同时关闭或同时加入该项；两条路径均通过方程门，在 PCC 电压与参考电压固定时都呈现内环特征根失稳。再向双方同时加入 Test 08 的两状态有源阻尼后，两条路径仍失稳，谱横坐标反而分别增加约 4.877 与 4.678 s⁻¹；因此“仅缺有源阻尼即可改变分类”的假设在本中间模型中不受支持，但这不是对有源阻尼一般作用的否定。进一步的模态指纹表明，在冻结的团队坐标基下，约 100 Hz 命名支路主要集中于网侧滤波电流状态，并具有可辨识的电压 PI 参与；X2 是已测 ±20% 单因素范围内最强的局部实部灵敏度项。这里的 X2 是 LCL 网侧滤波电抗，不是外部电网电抗或 SCR；参与度也不对未来任意状态重缩放保持不变。该结果只为电气—控制相互作用提供有界数值支持，不构成唯一机理、连续稳定边界或因果证明。共有 VSM 与 Q–V 外环现已在加载平衡点闭合，但原始两套模型的功率测量位置不同：Sienna Test 08 位于滤波电容端，团队模型位于 PCC。软件分别建立“双方都在电容端测量”和“双方都在 PCC 测量”的13状态中间算例；两者都出现约 3.4 Hz 低频支路并保留约 112 Hz 宽频失稳支路。混用原始端口会产生约 500 s⁻¹ 的状态矩阵差，故这是结构差异而非参数误差。随后建立两套14状态中间算例，在每种端口约定内为双方加入相同的一阶有功功率测量延迟；已测范围内，低频支路在 Tm=0.025～0.05 s 之间过零，而既有宽频失稳支路几乎不移动。这支持延迟主要作用于同步低频支路的有界假设，但不是整机稳定裕度。四个18状态共同 PLL 算例进一步分离了电压测量位置与阻尼开关；方程门和关闭阻尼负对照均通过，但 PCC 低频支路发生实轴过渡，当前方法将其保留为模态待定。调制部分现已分别比较局部 dq 一阶惯性环节与物理固定坐标系一阶惯性环节，并完成纯时延及一至三阶 Padé 近似的频率响应核验；仍未完成含精确纯时延的闭环谱。外部线路部分已在团队平均值 dq 模型内比较静态代数线路与动态 RL 线路，但尚未建立与 Sienna 网络方程的跨模型同构，因此仍不能逐根比较16状态与19状态整机特征值。这里没有运行 Julia 或 PSCAD，也没有评价 MathWorks模型或论文稳定性充分条件。</p>
      </section>}
    </section>
  </main>
}
