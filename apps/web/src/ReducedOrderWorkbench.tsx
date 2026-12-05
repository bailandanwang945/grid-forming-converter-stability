import { ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts/core'
import { HeatmapChart, LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import {
  Activity,
  CircleCheck,
  Download,
  FileUp,
  Gauge,
  Network,
  Play,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
  Undo2,
  Redo2,
} from 'lucide-react'
import {
  ACLine,
  Bus,
  DQNetworkCompileResult,
  GridFormingConverter,
  NetworkTopology,
  ReducedOrderAnalysisInput,
  ReducedOrderAnalysisResult,
  ReducedOrderContingencyResult,
  ReducedOrderPreset,
  ReducedOrderPresetId,
  ReducedOrderScanResult,
  compileDQNetwork,
  getReducedOrderReportHtml,
  getReducedOrderPresets,
  runReducedOrderAnalysis,
  runReducedOrderContingency,
  runReducedOrderScan,
} from './api'
import EChart from './EChart'
import NetworkGraphEditor, { DiagramLayout, emptyDiagramLayout, parseDiagramLayout, type PlacementKind, type PlacementRequest } from './NetworkGraphEditor'
import { parseNetworkTopology } from './averageDQCase'
import { checkCaseWorkspace, readCaseFile, type IncomingCase } from './caseImport'
import { summarizeTopology } from './networkTopologyChecks'
import { reconnectNetworkLine } from './networkEditorOperations'
import { compileIdealConnections, parseIdealConnections, type IdealConnection } from './networkIdealConnections'
import { appendConnectionInputBinding, type ConnectionInputBinding } from './networkConnectionReport'

echarts.use([
  LineChart,
  ScatterChart,
  HeatmapChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
])

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
const stabilityText = { stable: '稳定', marginal: '临界', unstable: '失稳' }

type EditorSnapshot = {
  topology: NetworkTopology
  layout: DiagramLayout
  idealConnections: IdealConnection[]
}

const sameSnapshot = (left: EditorSnapshot, right: EditorSnapshot) => JSON.stringify(left) === JSON.stringify(right)

type SimulationSettings = Pick<ReducedOrderAnalysisInput, 'simulation_time_s' | 'time_step_s' | 'initial_angle_perturbation_rad'>

const simulationDefaults: SimulationSettings = {
  simulation_time_s: 20, time_step_s: 0.02, initial_angle_perturbation_rad: 0.001,
}

function parseSimulationSettings(value: unknown): SimulationSettings {
  if (value === undefined) return { ...simulationDefaults }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('仿真设置必须是对象。')
  const settings = value as Record<string, unknown>
  const defaults = simulationDefaults
  for (const key of Object.keys(settings)) {
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) throw new Error(`不支持的仿真设置：${key}。`)
  }
  const result = { ...defaults }
  for (const key of Object.keys(defaults) as (keyof SimulationSettings)[]) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      const number = settings[key]
      if (typeof number !== 'number' || !Number.isFinite(number)) throw new Error(`仿真设置 ${key} 必须是有限数值。`)
      result[key] = number
    }
  }
  if (result.simulation_time_s <= 0 || result.simulation_time_s > 300) throw new Error('仿真时长必须大于0且不超过300秒。')
  if (result.time_step_s < 0.001 || result.time_step_s > 1) throw new Error('仿真步长必须在0.001～1秒范围内。')
  if (Math.abs(result.initial_angle_perturbation_rad) > 0.1) throw new Error('初始相角扰动必须在±0.1 rad范围内。')
  if (Math.ceil(result.simulation_time_s / result.time_step_s) + 1 > 5001) throw new Error('时域响应采样点数超过上限5001。')
  return result
}

function downloadText(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function downloadJson(filename: string, value: unknown) {
  downloadText(filename, JSON.stringify(value, null, 2), 'application/json')
}

function csvCell(value: unknown) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function estimateResponseFrequency(result: ReducedOrderAnalysisResult | null) {
  if (!result) return null
  const response = result.result.time_response
  const angleIndex = response.state_labels.findIndex(label => label.startsWith('delta_rad:'))
  if (angleIndex < 0 || response.time_s.length < 10) return null
  const start = Math.floor(response.time_s.length * 0.2)
  const samples = response.states.slice(start).map(row => row[angleIndex])
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
  const crossings: number[] = []
  for (let index = start + 1; index < response.time_s.length; index += 1) {
    const left = response.states[index - 1][angleIndex] - mean
    const right = response.states[index][angleIndex] - mean
    if (left <= 0 && right > 0) {
      const ratio = left === right ? 0 : -left / (right - left)
      crossings.push(response.time_s[index - 1] + ratio * (response.time_s[index] - response.time_s[index - 1]))
    }
  }
  if (crossings.length < 2) return null
  const periods = crossings.slice(1).map((value, index) => value - crossings[index]).filter(value => value > 0)
  periods.sort((a, b) => a - b)
  const period = periods[Math.floor(periods.length / 2)]
  return period > 0 ? 1 / period : null
}

function numeric(value: string, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function linspace(start: number, end: number, count: number) {
  if (count <= 1) return [start]
  return Array.from({ length: count }, (_, index) => start + (end - start) * index / (count - 1))
}

function logspace(startExponent: number, endExponent: number, count: number) {
  return linspace(startExponent, endExponent, count).map(value => 10 ** value)
}

export default function ReducedOrderWorkbench({ incomingCase }: { incomingCase?: IncomingCase | null }) {
  const [presets, setPresets] = useState<ReducedOrderPreset[]>([])
  const [selectedPreset, setSelectedPreset] = useState<ReducedOrderPresetId>('reduced-smib-stable')
  const [topology, setTopology] = useState<NetworkTopology | null>(null)
  const [diagramLayout, setDiagramLayout] = useState<DiagramLayout>(emptyDiagramLayout())
  const [idealConnections, setIdealConnections] = useState<IdealConnection[]>([])
  const [placementRequest, setPlacementRequest] = useState<PlacementRequest | null>(null)
  const [editorResetRevision, setEditorResetRevision] = useState(0)
  const [modelView, setModelView] = useState<'editor' | 'results'>('editor')
  const [editorExpanded, setEditorExpanded] = useState(false)
  const [customized, setCustomized] = useState(false)
  const [result, setResult] = useState<ReducedOrderAnalysisResult | null>(null)
  const [completedInput, setCompletedInput] = useState<ReducedOrderAnalysisInput | null>(null)
  const [completedConnectionBinding, setCompletedConnectionBinding] = useState<ConnectionInputBinding | null>(null)
  const [simulationTime, setSimulationTime] = useState(20)
  const [timeStep, setTimeStep] = useState(0.02)
  const [initialAngleMrad, setInitialAngleMrad] = useState(1)
  const [running, setRunning] = useState(false)
  const [scanResult, setScanResult] = useState<ReducedOrderScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [contingencyResult, setContingencyResult] = useState<ReducedOrderContingencyResult | null>(null)
  const [contingencyRunning, setContingencyRunning] = useState(false)
  const [dqNetworkResult, setDqNetworkResult] = useState<DQNetworkCompileResult | null>(null)
  const [dqNetworkRunning, setDqNetworkRunning] = useState(false)
  const [reportRunning, setReportRunning] = useState(false)
  const [scanDMin, setScanDMin] = useState(0.05)
  const [scanDMax, setScanDMax] = useState(70)
  const [scanXMin, setScanXMin] = useState(0.08)
  const [scanXMax, setScanXMax] = useState(0.6)
  const [scanAxisCount, setScanAxisCount] = useState(21)
  const [scanTargetVsmId, setScanTargetVsmId] = useState('')
  const [scanTargetLineId, setScanTargetLineId] = useState('')
  const [error, setError] = useState('')
  const [editorMessage, setEditorMessage] = useState('')
  const importRef = useRef<HTMLInputElement>(null)
  const undoStack = useRef<EditorSnapshot[]>([])
  const redoStack = useRef<EditorSnapshot[]>([])
  const [, setHistoryRevision] = useState(0)
  const mounted = useRef(true)
  const presetRequest = useRef(0)
  const importRequest = useRef(0)
  const layoutRevision = useRef(0)
  const analysisRevision = useRef(0)
  const modelRevision = useRef(0)
  const scanRevision = useRef(0)
  const analysisRequest = useRef(0)
  const scanRequest = useRef(0)
  const contingencyRequest = useRef(0)
  const dqNetworkRequest = useRef(0)
  const reportRequest = useRef(0)
  const analysisBusy = useRef(false)
  const scanBusy = useRef(false)
  const contingencyBusy = useRef(false)
  const dqNetworkBusy = useRef(false)
  const reportBusy = useRef(false)

  useEffect(() => {
    mounted.current = true
    const request = ++presetRequest.current
    const revision = analysisRevision.current
    getReducedOrderPresets()
      .then(payload => {
        if (!mounted.current || request !== presetRequest.current) return
        setPresets(payload.presets)
        const initial = payload.presets.find(item => item.id === selectedPreset) ?? payload.presets[0]
        if (initial && revision === analysisRevision.current) setTopology(clone(initial.topology))
      })
      .catch(reason => {
        if (mounted.current && request === presetRequest.current && revision === analysisRevision.current) {
          setError(reason instanceof Error ? reason.message : '无法读取预设')
        }
      })
    return () => {
      mounted.current = false
      presetRequest.current += 1
      importRequest.current += 1
      analysisRequest.current += 1
      scanRequest.current += 1
      contingencyRequest.current += 1
      dqNetworkRequest.current += 1
      reportRequest.current += 1
    }
  }, [])

  useEffect(() => {
    if (incomingCase) {
      try { applyIncomingCase(incomingCase) }
      catch (reason) { setError(reason instanceof Error ? reason.message : '案例导入失败。') }
    }
  }, [incomingCase])

  useEffect(() => {
    if (!topology) return
    if (!topology.grid_forming_converters.some(item => item.id === scanTargetVsmId)) {
      setScanTargetVsmId(topology.grid_forming_converters[0]?.id ?? '')
      invalidateScan()
    }
    if (!topology.lines.some(item => item.id === scanTargetLineId && item.in_service !== false)) {
      setScanTargetLineId(topology.lines.find(item => item.in_service !== false)?.id ?? '')
      invalidateScan()
    }
  }, [topology, scanTargetVsmId, scanTargetLineId])

  function invalidateAnalysis() {
    analysisRevision.current += 1
    reportRequest.current += 1
    setResult(null)
    setCompletedInput(null)
    setCompletedConnectionBinding(null)
    setModelView('editor')
    setError('')
  }

  function invalidateScan() {
    scanRevision.current += 1
    setScanResult(null)
    setError('')
  }

  function invalidateModel() {
    modelRevision.current += 1
    invalidateAnalysis()
    invalidateScan()
    setContingencyResult(null)
    setDqNetworkResult(null)
  }

  function updateDiagramLayout(update: DiagramLayout | ((current: DiagramLayout) => DiagramLayout)) {
    layoutRevision.current += 1
    setDiagramLayout(update)
  }

  function choosePreset(id: ReducedOrderPresetId) {
    setPlacementRequest(null)
    setEditorResetRevision(value => value + 1)
    setSelectedPreset(id)
    const preset = presets.find(item => item.id === id)
    if (preset) setTopology(clone(preset.topology))
    setDiagramLayout(emptyDiagramLayout())
    setIdealConnections([])
    undoStack.current = []
    redoStack.current = []
    setHistoryRevision(value => value + 1)
    setCustomized(false)
    invalidateModel()
    setEditorMessage('')
  }

  function checkpoint() {
    if (!topology) return
    const snapshot = clone({ topology, layout: diagramLayout, idealConnections })
    const previous = undoStack.current[undoStack.current.length - 1]
    if (!previous || !sameSnapshot(previous, snapshot)) {
      undoStack.current = [...undoStack.current.slice(-49), snapshot]
    }
    redoStack.current = []
    setHistoryRevision(value => value + 1)
  }

  function prepareCustomTopology(value: NetworkTopology) {
    const draft = clone(value)
    draft.id = `custom-${draft.id.replace(/^custom-/, '')}`.slice(0, 64)
    draft.name = draft.name.replace(/（自定义）$/, '') + '（自定义）'
    return draft
  }

  function commitTopology(value: NetworkTopology, message = '', connections = idealConnections) {
    checkpoint()
    setTopology(prepareCustomTopology(value))
    const busIds = new Set(value.buses.map(bus => bus.id))
    setIdealConnections(connections.filter(wire => busIds.has(wire.from_bus_id) && busIds.has(wire.to_bus_id)))
    setCustomized(true)
    invalidateModel()
    if (message) setEditorMessage(message)
  }

  function commitDiagramEdit(value: NetworkTopology, layout: DiagramLayout, message: string) {
    commitTopology(value, message)
    updateDiagramLayout(layout)
  }

  function commitIdealConnections(connections: IdealConnection[], message: string) {
    if (!topology) return
    checkpoint()
    setIdealConnections(connections)
    setTopology(prepareCustomTopology(topology))
    setCustomized(true)
    invalidateModel()
    setEditorMessage(message)
  }

  function requestPlacement(kind: PlacementKind) {
    setPlacementRequest(current => ({ kind, sequence: (current?.sequence ?? 0) + 1 }))
  }

  function restoreSnapshot(snapshot: EditorSnapshot) {
    const modelChanged = JSON.stringify(snapshot.topology) !== JSON.stringify(topology)
      || JSON.stringify(snapshot.idealConnections) !== JSON.stringify(idealConnections)
    setTopology(clone(snapshot.topology))
    setIdealConnections(clone(snapshot.idealConnections))
    updateDiagramLayout(clone(snapshot.layout))
    if (modelChanged) {
      setCustomized(true)
      invalidateModel()
    }
  }

  function undoEditorChange() {
    if (!topology || undoStack.current.length === 0) return
    const current = clone({ topology, layout: diagramLayout, idealConnections })
    while (undoStack.current.length && sameSnapshot(undoStack.current[undoStack.current.length - 1], current)) {
      undoStack.current = undoStack.current.slice(0, -1)
    }
    if (undoStack.current.length === 0) {
      setHistoryRevision(value => value + 1)
      return
    }
    const previous = undoStack.current[undoStack.current.length - 1]
    undoStack.current = undoStack.current.slice(0, -1)
    redoStack.current = [...redoStack.current.slice(-49), current]
    restoreSnapshot(previous)
    setEditorMessage('已撤销上一步编辑。')
    setHistoryRevision(value => value + 1)
  }

  function redoEditorChange() {
    if (!topology || redoStack.current.length === 0) return
    const current = clone({ topology, layout: diagramLayout, idealConnections })
    while (redoStack.current.length && sameSnapshot(redoStack.current[redoStack.current.length - 1], current)) {
      redoStack.current = redoStack.current.slice(0, -1)
    }
    if (redoStack.current.length === 0) {
      setHistoryRevision(value => value + 1)
      return
    }
    const next = redoStack.current[redoStack.current.length - 1]
    redoStack.current = redoStack.current.slice(0, -1)
    undoStack.current = [...undoStack.current.slice(-49), current]
    restoreSnapshot(next)
    setEditorMessage('已重做上一步编辑。')
    setHistoryRevision(value => value + 1)
  }

  function handleEditorKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return
    const key = event.key.toLowerCase()
    if (key === 'z') {
      event.preventDefault()
      if (event.shiftKey) redoEditorChange()
      else undoEditorChange()
    } else if (key === 'y') {
      event.preventDefault()
      redoEditorChange()
    }
  }

  function changeTopology(mutator: (draft: NetworkTopology) => void, connections = idealConnections) {
    if (!topology) return
    const draft = clone(topology)
    mutator(draft)
    commitTopology(draft, '', connections)
  }

  function renameLayoutNode(kind: 'bus' | 'gfm' | 'grid', oldId: string, newId: string | undefined) {
    if (!newId || oldId === newId) return
    setDiagramLayout(current => {
      const oldKey = `${kind}:${oldId}`
      const hasPosition = !!current.node_positions[oldKey]
      const hasWidth = kind === 'bus' && current.bus_widths?.[oldId] !== undefined
      if (!hasPosition && !hasWidth) return current
      const nextPositions = { ...current.node_positions }
      if (hasPosition) nextPositions[`${kind}:${newId}`] = current.node_positions[oldKey]
      delete nextPositions[oldKey]
      const nextWidths = hasWidth ? { ...current.bus_widths, [newId]: current.bus_widths![oldId] } : current.bus_widths
      if (hasWidth) delete nextWidths![oldId]
      return { ...current, node_positions: nextPositions, ...(nextWidths ? { bus_widths: nextWidths } : {}) }
    })
  }

  function updateBus(index: number, patch: Partial<Bus>) {
    const oldLayoutId = topology?.buses[index]?.id
    const nextConnections = oldLayoutId && patch.id !== undefined && oldLayoutId !== patch.id
      ? idealConnections.map(wire => ({ ...wire,
        from_bus_id: wire.from_bus_id === oldLayoutId ? patch.id! : wire.from_bus_id,
        to_bus_id: wire.to_bus_id === oldLayoutId ? patch.id! : wire.to_bus_id })) : idealConnections
    changeTopology(draft => {
      const oldId = draft.buses[index].id
      Object.assign(draft.buses[index], patch)
      const newId = draft.buses[index].id
      if (oldId !== newId) {
        draft.lines.forEach(line => {
          if (line.from_bus_id === oldId) line.from_bus_id = newId
          if (line.to_bus_id === oldId) line.to_bus_id = newId
        })
        draft.grid_forming_converters.forEach(gfm => { if (gfm.bus_id === oldId) gfm.bus_id = newId })
        draft.infinite_buses.forEach(grid => { if (grid.bus_id === oldId) grid.bus_id = newId })
        draft.loads.forEach(load => { if (load.bus_id === oldId) load.bus_id = newId })
        if (draft.reference_bus_id === oldId) draft.reference_bus_id = newId
      }
    }, nextConnections)
    if (oldLayoutId) renameLayoutNode('bus', oldLayoutId, patch.id)
  }

  function updateLine(index: number, patch: Partial<ACLine>) {
    if (!topology || !topology.lines[index]) return
    if (patch.from_bus_id !== undefined || patch.to_bus_id !== undefined) {
      const line = topology.lines[index]
      const outcome = reconnectNetworkLine(topology, line.id,
        patch.from_bus_id ?? line.from_bus_id, patch.to_bus_id ?? line.to_bus_id)
      if (!outcome.ok) {
        setEditorMessage(`${outcome.message}原线路保持不变。`)
        return
      }
      Object.assign(outcome.line, patch)
      commitTopology(outcome.topology)
      return
    }
    changeTopology(draft => Object.assign(draft.lines[index], patch))
  }

  function updateGfm(index: number, patch: Partial<GridFormingConverter>) {
    if (!topology || !topology.grid_forming_converters[index]) return
    const current = topology.grid_forming_converters[index]
    if (patch.bus_id !== undefined && patch.bus_id !== current.bus_id) {
      if (!topology.buses.some(bus => bus.id === patch.bus_id)) {
        setEditorMessage('接入母线不存在，VSM 原接线保持不变。')
        return
      }
      if (topology.infinite_buses.some(grid => grid.bus_id === patch.bus_id)
        || topology.grid_forming_converters.some((other, otherIndex) => otherIndex !== index && other.bus_id === patch.bus_id)) {
        setEditorMessage('当前低频模型不支持 VSM 与理想等值电源或其他 VSM 共用同一节点，原接线保持不变。')
        return
      }
    }
    const oldLayoutId = current.id
    changeTopology(draft => Object.assign(draft.grid_forming_converters[index], patch))
    if (oldLayoutId) renameLayoutNode('gfm', oldLayoutId, patch.id)
  }

  function updateInfiniteBus(index: number, patch: Partial<NetworkTopology['infinite_buses'][number]>) {
    const oldLayoutId = topology?.infinite_buses[index]?.id
    changeTopology(draft => {
      const oldBusId = draft.infinite_buses[index].bus_id
      Object.assign(draft.infinite_buses[index], patch)
      const newBusId = draft.infinite_buses[index].bus_id
      if (oldBusId !== newBusId && draft.reference_bus_id === oldBusId) {
        draft.reference_bus_id = newBusId
      }
    })
    if (oldLayoutId) renameLayoutNode('grid', oldLayoutId, patch.id)
  }

  function addBus() {
    requestPlacement('bus')
  }

  function removeBus(index: number) {
    if (!topology || topology.buses.length <= 2) return
    const busId = topology.buses[index].id
    if (topology.infinite_buses.length === 1 && topology.infinite_buses[0].bus_id === busId) {
      setError('当前低频模型至少需要保留一个无限大母线；请先新增或迁移无限大母线。')
      return
    }
    changeTopology(draft => {
      draft.buses.splice(index, 1)
      draft.lines = draft.lines.filter(line => line.from_bus_id !== busId && line.to_bus_id !== busId)
      draft.grid_forming_converters = draft.grid_forming_converters.filter(gfm => gfm.bus_id !== busId)
      draft.infinite_buses = draft.infinite_buses.filter(grid => grid.bus_id !== busId)
      draft.loads = draft.loads.filter(load => load.bus_id !== busId)
      if (draft.reference_bus_id === busId) {
        draft.reference_bus_id = draft.infinite_buses[0]?.bus_id ?? draft.buses[0].id
      }
    })
  }

  function addLine() {
    requestPlacement('line')
  }

  function addWire() {
    requestPlacement('wire')
  }

  function addGfm() {
    requestPlacement('gfm')
  }

  function addInfiniteBus() {
    requestPlacement('grid')
  }

  function removeInfiniteBus(index: number) {
    if (!topology) return
    if (topology.infinite_buses.length <= 1) {
      setError('当前低频模型至少需要保留一个无限大母线。')
      return
    }
    const removedBusId = topology.infinite_buses[index].bus_id
    changeTopology(draft => {
      draft.infinite_buses.splice(index, 1)
      if (draft.reference_bus_id === removedBusId) {
        draft.reference_bus_id = draft.infinite_buses[0]?.bus_id ?? draft.buses[0].id
      }
    })
  }

  async function analyze() {
    if (!topology || analysisBusy.current) return
    if (!checkLowFrequencyApplicability()) return
    try {
      parseSimulationSettings({
        simulation_time_s: simulationTime,
        time_step_s: timeStep,
        initial_angle_perturbation_rad: initialAngleMrad / 1000,
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '仿真设置无效。')
      return
    }
    const snapshot = clone(requestPayload())
    const connectionBinding = idealConnections.length && connectionCompilation?.ok ? clone({
      sourceTopologyId: topology.id, sourceTopologyName: topology.name,
      originalBusIds: topology.buses.map(bus => bus.id), idealConnections,
      busMap: connectionCompilation.busMap,
    }) : null
    const revision = analysisRevision.current
    const request = ++analysisRequest.current
    analysisBusy.current = true
    reportRequest.current += 1
    setRunning(true)
    setError('')
    setResult(null)
    setCompletedInput(null)
    setCompletedConnectionBinding(null)
    try {
      const nextResult = await runReducedOrderAnalysis(snapshot)
      if (!mounted.current || request !== analysisRequest.current || revision !== analysisRevision.current) return
      setResult(nextResult)
      setCompletedInput(snapshot)
      setCompletedConnectionBinding(connectionBinding)
      setModelView('results')
    } catch (reason) {
      if (mounted.current && request === analysisRequest.current && revision === analysisRevision.current) {
        setError(reason instanceof Error ? reason.message : '分析失败')
      }
    } finally {
      analysisBusy.current = false
      if (mounted.current && request === analysisRequest.current) setRunning(false)
    }
  }

  function requestPayload(): ReducedOrderAnalysisInput {
    if (!topology) throw new Error('拓扑尚未加载。')
    const calculationTopology = effectiveTopology()
    const common = {
      simulation_time_s: simulationTime,
      time_step_s: timeStep,
      initial_angle_perturbation_rad: initialAngleMrad / 1000,
    }
    return customized || idealConnections.length ? { ...common, topology: calculationTopology } : { ...common, preset_id: selectedPreset }
  }

  async function openPrintableReport() {
    if (!completedInput || !result || reportBusy.current) return
    const snapshot = clone(completedInput)
    const revision = analysisRevision.current
    const analysis = analysisRequest.current
    const request = ++reportRequest.current
    reportBusy.current = true
    setReportRunning(true)
    setError('')
    const reportWindow = window.open('', '_blank')
    try {
      const html = appendConnectionInputBinding(await getReducedOrderReportHtml(snapshot), completedConnectionBinding)
      if (!mounted.current || request !== reportRequest.current || analysis !== analysisRequest.current || revision !== analysisRevision.current) {
        reportWindow?.close()
        return
      }
      const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
      if (reportWindow) {
        reportWindow.location.href = blobUrl
      } else {
        window.open(blobUrl, '_blank', 'noopener,noreferrer')
      }
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000)
    } catch (reason) {
      reportWindow?.close()
      if (mounted.current && request === reportRequest.current && analysis === analysisRequest.current && revision === analysisRevision.current) {
        setError(reason instanceof Error ? reason.message : '报告生成失败')
      }
    } finally {
      reportBusy.current = false
      if (mounted.current) setReportRunning(false)
    }
  }

  function applyIncomingCase(incoming: IncomingCase) {
    checkCaseWorkspace(incoming.value, 'model')
    const parsed = incoming.value as Record<string, unknown>
    let importedTopology: NetworkTopology
    let importedLayout = emptyDiagramLayout()
    let importedConnections: IdealConnection[] = []
    const importedSettings = parseSimulationSettings(parsed.simulation_settings)
    if (parsed.schema_version === 'gfm-reduced-order-case/1.0' || parsed.schema_version === 'gfm-reduced-order-case/1.1'
      || parsed.schema_version === 'gfm-reduced-order-case/1.2') {
      importedTopology = parseNetworkTopology(parsed.topology)
      if (parsed.schema_version !== 'gfm-reduced-order-case/1.0' && parsed.diagram_layout !== undefined) {
        importedLayout = parseDiagramLayout(parsed.diagram_layout)
      }
      if (parsed.schema_version !== 'gfm-reduced-order-case/1.2' && importedLayout.schema_version === 'gfm-network-diagram-layout/1.1') {
        throw new Error('含母线长度的图形版面须使用案例版本 1.2，不能混入旧版本。')
      }
      for (const busId of Object.keys(importedLayout.bus_widths ?? {})) {
        if (!importedTopology.buses.some(bus => bus.id === busId)) throw new Error(`母线长度引用了不存在的母线 ${busId}。`)
      }
      if (parsed.schema_version === 'gfm-reduced-order-case/1.2') {
        importedConnections = parseIdealConnections(parsed.ideal_connections, importedTopology)
      } else if (parsed.ideal_connections !== undefined) {
        throw new Error('普通导线须使用案例版本 1.2，不能在旧版本中静默忽略。')
      }
    } else if (parsed.schema_version === '1.0') {
      importedTopology = parseNetworkTopology(parsed)
    } else {
      throw new Error(`不支持的案例版本：${String(parsed.schema_version ?? '缺失')}`)
    }
    // All fields are accepted before committing any part of the imported case.
    setPlacementRequest(null)
    setEditorResetRevision(value => value + 1)
    setTopology(importedTopology)
    setIdealConnections(importedConnections)
    updateDiagramLayout(importedLayout)
    setSimulationTime(importedSettings.simulation_time_s)
    setTimeStep(importedSettings.time_step_s)
    setInitialAngleMrad(importedSettings.initial_angle_perturbation_rad * 1000)
    undoStack.current = []
    redoStack.current = []
    setHistoryRevision(value => value + 1)
    setCustomized(true)
    invalidateModel()
    setEditorMessage(`案例已载入「${incoming.name}」。${parsed.simulation_settings === undefined ? '已采用默认仿真设置。' : '已恢复所保存的仿真设置。'}`)
  }

  async function importCase(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    const request = ++importRequest.current
    const revision = analysisRevision.current
    const layout = layoutRevision.current
    try {
      const incoming = await readCaseFile(file)
      if (!mounted.current || request !== importRequest.current) return
      if (revision !== analysisRevision.current || layout !== layoutRevision.current) {
        setEditorMessage('案例读取期间输入已修改，未覆盖当前编辑，请重新导入。')
        return
      }
      applyIncomingCase(incoming)
    } catch (reason) {
      if (mounted.current && request === importRequest.current && revision === analysisRevision.current && layout === layoutRevision.current) {
        setError(reason instanceof Error ? `案例文件无法读取：${reason.message}` : '案例文件无法读取')
      }
    }
  }

  function exportCase() {
    if (!topology) return
    downloadJson(`${topology.id}.gfm-case.json`, {
      schema_version: idealConnections.length || diagramLayout.schema_version === 'gfm-network-diagram-layout/1.1'
        ? 'gfm-reduced-order-case/1.2' : 'gfm-reduced-order-case/1.1',
      analysis_mode: 'low-frequency-angle-frequency-active-power-reduced-order',
      topology,
      diagram_layout: diagramLayout,
      ...(idealConnections.length || diagramLayout.schema_version === 'gfm-network-diagram-layout/1.1'
        ? { ideal_connections: idealConnections } : {}),
      simulation_settings: {
        simulation_time_s: simulationTime,
        time_step_s: timeStep,
        initial_angle_perturbation_rad: initialAngleMrad / 1000,
      },
      model_scope: 'low-frequency-reduced-order-model-only',
    })
  }

  function exportCsv() {
    if (!result) return
    const poleRows = [
      ['pole_index', 'real_per_s', 'imag_per_s', 'real_hz', 'imag_hz'],
      ...result.result.poles.map((pole, index) => [index, pole.real_per_s, pole.imag_per_s, pole.real_hz, pole.imag_hz]),
    ]
    const response = result.result.time_response
    const timeRows = [
      ['time_s', ...response.state_labels],
      ...response.time_s.map((time, index) => [time, ...response.states[index]]),
    ]
    downloadText(`${result.run_id}-poles.csv`, poleRows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8')
    window.setTimeout(() => downloadText(`${result.run_id}-time-response.csv`, timeRows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8'), 150)
  }

  async function runParameterScan() {
    if (!topology || scanBusy.current) return
    if (!checkLowFrequencyApplicability()) return
    const targetVsm = topology.grid_forming_converters.find(item => item.id === scanTargetVsmId)
    const targetLine = topology.lines.find(item => item.id === scanTargetLineId)
    if (!targetVsm || !targetLine || targetLine.in_service === false) {
      setError('D–X 扫描至少需要一台 VSM 和一条投运交流线路。')
      return
    }
    const count = Math.max(2, Math.min(50, Math.round(scanAxisCount)))
    const snapshot = clone({
      topology: effectiveTopology(),
      target_vsm_id: targetVsm.id,
      target_line_id: targetLine.id,
      damping_values_pu: linspace(scanDMin, scanDMax, count),
      reactance_values_pu: linspace(scanXMin, scanXMax, count),
    })
    const revision = scanRevision.current
    const request = ++scanRequest.current
    scanBusy.current = true
    setScanning(true)
    setScanResult(null)
    setError('')
    try {
      const nextResult = await runReducedOrderScan(snapshot)
      if (mounted.current && request === scanRequest.current && revision === scanRevision.current) setScanResult(nextResult)
    } catch (reason) {
      if (mounted.current && request === scanRequest.current && revision === scanRevision.current) {
        setError(reason instanceof Error ? reason.message : '参数扫描失败')
      }
    } finally {
      scanBusy.current = false
      if (mounted.current && request === scanRequest.current) setScanning(false)
    }
  }

  async function runContingencyStudy() {
    if (!topology || contingencyBusy.current) return
    if (!checkLowFrequencyApplicability()) return
    const snapshot = clone(effectiveTopology())
    const revision = modelRevision.current
    const request = ++contingencyRequest.current
    contingencyBusy.current = true
    setContingencyRunning(true)
    setContingencyResult(null)
    setError('')
    try {
      const nextResult = await runReducedOrderContingency(snapshot)
      if (mounted.current && request === contingencyRequest.current && revision === modelRevision.current) setContingencyResult(nextResult)
    } catch (reason) {
      if (mounted.current && request === contingencyRequest.current && revision === modelRevision.current) {
        setError(reason instanceof Error ? reason.message : 'N−1 支路停运重算失败')
      }
    } finally {
      contingencyBusy.current = false
      if (mounted.current && request === contingencyRequest.current) setContingencyRunning(false)
    }
  }

  async function runDQNetworkCompilation() {
    if (!topology || dqNetworkBusy.current) return
    if (!connectionCompilation?.ok) {
      setError(connectionCompilation && !connectionCompilation.ok ? connectionCompilation.issues.join(' ') : '接线尚未加载。')
      return
    }
    const snapshot = clone(effectiveTopology())
    const revision = modelRevision.current
    const request = ++dqNetworkRequest.current
    dqNetworkBusy.current = true
    setDqNetworkRunning(true)
    setDqNetworkResult(null)
    setError('')
    try {
      const nextResult = await compileDQNetwork(snapshot, logspace(-2, 3, 80))
      if (mounted.current && request === dqNetworkRequest.current && revision === modelRevision.current) setDqNetworkResult(nextResult)
    } catch (reason) {
      if (mounted.current && request === dqNetworkRequest.current && revision === modelRevision.current) {
        setError(reason instanceof Error ? reason.message : 'dq 网络编译失败')
      }
    } finally {
      dqNetworkBusy.current = false
      if (mounted.current && request === dqNetworkRequest.current) setDqNetworkRunning(false)
    }
  }

  function exportScanCsv() {
    if (!scanResult) return
    const rows = [
      ['damping_D_pu', 'line_reactance_X_pu', 'stability', 'dominant_real_per_s', 'dominant_real_hz', 'oscillation_frequency_hz'],
      ...scanResult.scan.rows.flat().map(point => [
        point.damping_coefficient_pu,
        point.line_reactance_pu,
        point.stability,
        point.dominant_real_per_s,
        point.dominant_real_hz,
        point.oscillation_frequency_hz,
      ]),
    ]
    downloadText(`${scanResult.run_id}.csv`, rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8')
  }

  const poleChart = useMemo(() => {
    if (!result) return {}
    return {
      animationDuration: 400,
      grid: { left: 62, right: 25, top: 32, bottom: 50 },
      tooltip: { formatter: (params: { data: number[] }) => `实部 ${params.data[0].toFixed(5)} Hz<br/>虚部 ${params.data[1].toFixed(5)} Hz` },
      xAxis: { type: 'value', name: '实部 / Hz', nameLocation: 'middle', nameGap: 32 },
      yAxis: { type: 'value', name: '虚部 / Hz' },
      series: [{
        type: 'scatter', symbolSize: 11, itemStyle: { color: '#667d84' },
        data: result.result.poles.map(pole => [pole.real_hz, pole.imag_hz]),
        markLine: { silent: true, symbol: 'none', lineStyle: { color: '#9b6654', type: 'dashed' }, data: [{ xAxis: 0, name: '稳定边界' }] },
      }],
    }
  }, [result])

  const timeChart = useMemo(() => {
    if (!result) return {}
    const response = result.result.time_response
    const angleIndices = response.state_labels
      .map((label, index) => label.startsWith('delta_rad:') ? index : -1)
      .filter(index => index >= 0)
    return {
      animationDuration: 400,
      grid: { left: 65, right: 25, top: 38, bottom: 50 },
      tooltip: { trigger: 'axis' },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      xAxis: { type: 'value', name: '时间 / s', nameLocation: 'middle', nameGap: 31 },
      yAxis: { type: 'value', name: '相角偏差 / mrad' },
      series: angleIndices.map(index => ({
        name: response.state_labels[index].split(':')[1],
        type: 'line', symbol: 'none',
        data: response.time_s.map((time, sample) => [time, response.states[sample][index] * 1000]),
      })),
    }
  }, [result])

  const scanChart = useMemo(() => {
    if (!scanResult) return {}
    const scan = scanResult.scan
    const classification = { stable: -1, marginal: 0, unstable: 1 }
    const data = scan.rows.flatMap((row, dIndex) => row.map((point, xIndex) => [
      xIndex,
      dIndex,
      classification[point.stability],
      point.dominant_real_hz,
      point.oscillation_frequency_hz,
    ]))
    return {
      animationDuration: 350,
      grid: { left: 72, right: 115, top: 28, bottom: 58 },
      tooltip: {
        formatter: (params: { data: number[] }) => {
          const [xIndex, dIndex, status, realPart, frequency] = params.data
          const label = status < 0 ? '稳定' : status > 0 ? '失稳' : '临界'
          return `D = ${scan.axes.damping_values_pu[dIndex].toFixed(4)}<br/>X = ${scan.axes.reactance_values_pu[xIndex].toFixed(4)} p.u.<br/>${label}<br/>主导实部 ${realPart.toExponential(3)} Hz<br/>振荡频率 ${frequency.toFixed(4)} Hz`
        },
      },
      xAxis: { type: 'category', name: '目标线路电抗 X / p.u.', nameLocation: 'middle', nameGap: 38, data: scan.axes.reactance_values_pu.map(value => value.toFixed(3)), axisLabel: { interval: Math.max(0, Math.floor(scan.axes.reactance_values_pu.length / 7) - 1) } },
      yAxis: { type: 'category', name: 'VSM 阻尼 D / p.u.', data: scan.axes.damping_values_pu.map(value => value.toFixed(3)), axisLabel: { interval: Math.max(0, Math.floor(scan.axes.damping_values_pu.length / 7) - 1) } },
      visualMap: {
        type: 'piecewise', right: 8, top: 45, dimension: 2,
        pieces: [
          { value: -1, label: '稳定', color: '#718b82' },
          { value: 0, label: '临界', color: '#a88a68' },
          { value: 1, label: '失稳', color: '#9b6654' },
        ],
      },
      series: [{ type: 'heatmap', data, emphasis: { itemStyle: { borderColor: '#29312f', borderWidth: 1 } } }],
    }
  }, [scanResult])

  const dqNetworkChart = useMemo(() => {
    if (!dqNetworkResult) return {}
    const network = dqNetworkResult.network
    return {
      animationDuration: 350,
      grid: { left: 58, right: 22, top: 38, bottom: 52 },
      tooltip: { trigger: 'axis' },
      legend: { top: 4, data: ['最大奇异值', '最小奇异值'] },
      xAxis: { type: 'log', name: '频率 / Hz', nameLocation: 'middle', nameGap: 34, min: 0.01, max: 1000 },
      yAxis: { type: 'log', name: '端口导纳奇异值' },
      series: [
        { name: '最大奇异值', type: 'line', showSymbol: false, data: network.frequencies_hz.map((frequency, index) => [frequency, network.singular_values.maximum[index]]), lineStyle: { color: '#657481', width: 1.8 } },
        { name: '最小奇异值', type: 'line', showSymbol: false, data: network.frequencies_hz.map((frequency, index) => [frequency, network.singular_values.minimum[index]]), lineStyle: { color: '#169b9b', width: 2.1 } },
      ],
    }
  }, [dqNetworkResult])

  const statusClass = result?.result.stability === 'stable'
    ? 'good'
    : result?.result.stability === 'marginal' ? 'warn' : 'bad'
  const responseFrequency = estimateResponseFrequency(result)
  const modalFrequency = result?.result.dominant_mode.oscillation_frequency_hz ?? null
  const frequencyDifference = responseFrequency !== null && modalFrequency !== null
    ? Math.abs(responseFrequency - modalFrequency)
    : null
  const connectionCompilation = useMemo(() => topology ? compileIdealConnections(topology, idealConnections) : null, [topology, idealConnections])
  const topologyChecks = useMemo(() => connectionCompilation?.ok ? summarizeTopology(connectionCompilation.topology) : null, [connectionCompilation])

  function effectiveTopology(): NetworkTopology {
    if (!connectionCompilation?.ok) throw new Error(connectionCompilation && !connectionCompilation.ok ? connectionCompilation.issues.join(' ') : '接线尚未加载。')
    return connectionCompilation.topology
  }

  function checkLowFrequencyApplicability() {
    if (topologyChecks?.lowFrequencyApplicable) return true
    setError(connectionCompilation && !connectionCompilation.ok ? connectionCompilation.issues.join(' ')
      : [...(topologyChecks?.wiringIssues ?? []), ...(topologyChecks?.lowFrequencyIssues ?? [])].join(' '))
    return false
  }

  if (!topology) return <main><div className="panel empty-state">
    <h2>{error ? '网络模型尚未载入' : '正在加载独立模型预设'}</h2>
    {error && <p className="error" role="alert">{error}</p>}
    <button type="button" onClick={() => importRef.current?.click()}><FileUp size={16}/>导入案例</button>
    <input ref={importRef} className="hidden-input" type="file" accept="application/json,.json" onChange={importCase}/>
  </div></main>

  return <main className="model-main" data-view={modelView} data-editor-expanded={editorExpanded ? 'true' : 'false'}>
    <aside className="panel controls model-controls">
      <div className="panel-title"><Network size={18}/><span>独立模型输入</span></div>
      <label>解析校核预设
        <select value={customized ? '' : selectedPreset} onChange={event => choosePreset(event.target.value as ReducedOrderPresetId)}>
          {customized && <option value="" disabled>当前为自定义网络</option>}
          {presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
        </select>
      </label>
      <div className="case-description">
        <span>{customized ? '当前输入' : '预设性质'}</span>
        <strong>{customized ? topology.name : '团队定义的解析校核算例'}</strong>
        <p>本页不调用论文 Fig. 8 夹具；所有结论仅适用于下方声明的低频降阶模型。</p>
      </div>
      <div className="compact-fields three">
        <label>时长 / s<input aria-label="低频模型仿真时长" type="number" min="0.1" max="300" step="1" value={simulationTime} onChange={event => { setSimulationTime(numeric(event.target.value, 20)); invalidateAnalysis() }}/></label>
        <label>步长 / s<input aria-label="低频模型仿真步长" type="number" min="0.001" max="1" step="0.01" value={timeStep} onChange={event => { setTimeStep(numeric(event.target.value, 0.02)); invalidateAnalysis() }}/></label>
        <label>扰动 / mrad<input aria-label="低频模型初始相角扰动" type="number" min="-100" max="100" step="0.5" value={initialAngleMrad} onChange={event => { setInitialAngleMrad(numeric(event.target.value, 1)); invalidateAnalysis() }}/></label>
      </div>
      <button onClick={analyze} disabled={running || !topologyChecks?.lowFrequencyApplicable} title={connectionCompilation && !connectionCompilation.ok ? connectionCompilation.issues.join(' ') : topologyChecks?.lowFrequencyIssues.join(' ')}><Play size={17} fill="currentColor"/>{running ? '正在建立状态空间…' : '验证拓扑并分析'}</button>
      <div className="button-row">
        <button className="secondary-button" onClick={exportCase}><Save size={16}/>保存案例</button>
        <button className="secondary-button" onClick={() => importRef.current?.click()}><FileUp size={16}/>导入案例</button>
      </div>
      <input ref={importRef} className="hidden-input" type="file" accept="application/json,.json" onChange={importCase}/>
      {result && <button className="secondary-button" onClick={() => downloadJson(`${result.run_id}.json`, result)}><Download size={16}/>导出分析结果</button>}
      {result && <button className="secondary-button" onClick={exportCsv}><Download size={16}/>导出极点与响应 CSV</button>}
      {result && completedInput && <button className="secondary-button" onClick={openPrintableReport} disabled={reportRunning}><FileUp size={16}/>生成分析报告</button>}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="scope-note">模型采用平坦电压工作点的 1/X 同步刚度，接地无限大母线并对无动态母线作 Kron 消元；暂不包含无功—电压耦合、内环、限幅与电磁暂态。</p>
    </aside>

    <section className="workspace">
      <div className="model-viewbar">
        <div><small>REDUCED-ORDER WORKBENCH</small><b>{modelView === 'editor' ? '网络建模与拓扑校核' : '分析结果'}</b></div>
        <div className="view-switch" role="tablist" aria-label="低频模型工作视图">
          <button data-testid="reduced-view-editor" role="tab" aria-selected={modelView === 'editor'} className={modelView === 'editor' ? 'active' : ''} onClick={() => setModelView('editor')}>模型编辑</button>
          <button data-testid="reduced-view-results" role="tab" aria-selected={modelView === 'results'} className={modelView === 'results' ? 'active' : ''} disabled={!result} onClick={() => setModelView('results')}>分析结果</button>
        </div>
      </div>
      <div className="panel model-editor" hidden={modelView !== 'editor'} onKeyDown={handleEditorKeyboard}>
        <div className="panel-title"><Network size={18}/><span>网络建模与拓扑校核</span><em>电气模型与图形版面分离</em></div>
        <div className="editor-toolbar">
          <div><b>{topology.name}</b><small>{topology.buses.length} 母线段 · {idealConnections.length} 普通导线 · {topology.lines.filter(line => line.in_service !== false).length}/{topology.lines.length} 阻抗线路投运 · {topology.grid_forming_converters.length} 台 VSM</small></div>
          <div className="inline-actions">
            <button onClick={addBus} title="选择后在画布点击放置母线"><Plus size={14}/>母线</button><button onClick={addWire} title="普通导线只表示直接电气连接，不添加线路阻抗"><Plus size={14}/>导线</button><button onClick={addLine} title="选择两条母线并建立带电阻、电抗的线路"><Plus size={14}/>阻抗线路</button><button onClick={addGfm} title="选择后在目标母线或空白处放置"><Plus size={14}/>VSM</button><button onClick={addInfiniteBus} title="选择后在目标母线或空白处放置"><Plus size={14}/>等值电源</button>
            <span className="toolbar-separator"/>
            <button data-testid="network-undo" title="撤销（Ctrl+Z；输入框内保留文本撤销）" disabled={undoStack.current.length === 0} onClick={undoEditorChange}><Undo2 size={14}/>撤销</button>
            <button data-testid="network-redo" title="重做（Ctrl+Shift+Z 或 Ctrl+Y）" disabled={redoStack.current.length === 0} onClick={redoEditorChange}><Redo2 size={14}/>重做</button>
            <button data-testid="network-expand-editor" aria-pressed={editorExpanded} onClick={() => setEditorExpanded(value => !value)}>{editorExpanded ? '恢复布局' : '扩大画布'}</button>
            {editorExpanded && <>
              <button data-testid="network-editor-save" onClick={exportCase}><Save size={14}/>保存案例</button>
              <button data-testid="network-editor-import" onClick={() => importRef.current?.click()}><FileUp size={14}/>导入案例</button>
              <button data-testid="network-editor-analyze" onClick={analyze} disabled={running || !topologyChecks?.lowFrequencyApplicable}><Play size={14}/>{running ? '分析中…' : '验证拓扑并分析'}</button>
            </>}
          </div>
        </div>
        <NetworkGraphEditor
          topology={topology}
          idealConnections={idealConnections}
          onIdealConnectionsChange={commitIdealConnections}
          layout={diagramLayout}
          onLayoutChange={updateDiagramLayout}
          onLayoutCheckpoint={checkpoint}
          onTopologyChange={next => commitTopology(next)}
          onDiagramChange={commitDiagramEdit}
          placementRequest={placementRequest}
          resetRevision={editorResetRevision}
          onMessage={setEditorMessage}
        />
        {idealConnections.length > 0 && connectionCompilation?.ok && <p className="scope-note" data-testid="network-calculation-node-map">图中保留 {topology.buses.length} 个母线段；普通导线连接的母线在计算时合并为 {connectionCompilation.topology.buses.length} 个电气节点。{connectionCompilation.groups.filter(group => group.length > 1).map(group => `${group.join('、')} → ${connectionCompilation.busMap[group[0]]}`).join('；')}。该转换不增加新的分析模型。</p>}
        {editorMessage && <p className="editor-message" role="status">{editorMessage}</p>}

        <details open><summary>系统基值与参考条件</summary><div className="editable-table">
          <div className="edit-row system-row">
            <label>容量基值 / VA<input type="number" min="1" value={topology.base_values.apparent_power_va} onChange={event => changeTopology(draft => { draft.base_values.apparent_power_va = numeric(event.target.value, draft.base_values.apparent_power_va) })}/></label>
            <label>电压基值 / V<input type="number" min="1" value={topology.base_values.voltage_v} onChange={event => changeTopology(draft => { draft.base_values.voltage_v = numeric(event.target.value, draft.base_values.voltage_v) })}/></label>
            <label>基频 / Hz<input type="number" min="1" value={topology.base_values.frequency_hz} onChange={event => changeTopology(draft => { draft.base_values.frequency_hz = numeric(event.target.value, draft.base_values.frequency_hz) })}/></label>
            <label>参考母线<select value={topology.reference_bus_id} disabled={topology.infinite_buses.length === 0} onChange={event => changeTopology(draft => { draft.reference_bus_id = event.target.value })}>{topology.infinite_buses.map(grid => <option key={grid.id} value={grid.bus_id}>{grid.bus_id}</option>)}</select></label>
          </div>
          {topology.infinite_buses.map((grid, index) => <div className="edit-row grid-row" key={`${grid.id}-${index}`}>
            <label>无限大母线 ID<input value={grid.id} onChange={event => updateInfiniteBus(index, { id: event.target.value })}/></label>
            <label>名称<input value={grid.name} onChange={event => updateInfiniteBus(index, { name: event.target.value })}/></label>
            <label>连接母线<select value={grid.bus_id} onChange={event => updateInfiniteBus(index, { bus_id: event.target.value })}>{topology.buses.filter(bus => bus.id === grid.bus_id || (!topology.grid_forming_converters.some(gfm => gfm.bus_id === bus.id) && !topology.infinite_buses.some((other, otherIndex) => otherIndex !== index && other.bus_id === bus.id))).map(bus => <option key={bus.id}>{bus.id}</option>)}</select></label>
            <label>电压 / pu<input type="number" min="0.5" max="1.5" step="0.01" value={grid.voltage_magnitude_pu ?? 1} onChange={event => updateInfiniteBus(index, { voltage_magnitude_pu: numeric(event.target.value, 1) })}/></label>
            <button className="icon-button" disabled={topology.infinite_buses.length <= 1} title={topology.infinite_buses.length <= 1 ? '至少保留一个无限大母线' : '删除无限大母线'} onClick={() => removeInfiniteBus(index)}><Trash2 size={15}/></button>
          </div>)}
        </div></details>

        <details><summary>母线参数 <small>{topology.buses.length} 个节点</small></summary><div className="editable-table">
          {topology.buses.map((bus, index) => <div className="edit-row bus-row" key={`${bus.id}-${index}`}>
            <label>ID<input value={bus.id} onChange={event => updateBus(index, { id: event.target.value })}/></label>
            <label>名称<input value={bus.name} onChange={event => updateBus(index, { name: event.target.value })}/></label>
            <label>标称电压 / V<input type="number" value={bus.nominal_voltage_v} onChange={event => updateBus(index, { nominal_voltage_v: numeric(event.target.value, bus.nominal_voltage_v) })}/></label>
            <button className="icon-button" disabled={topology.buses.length <= 2 || (topology.infinite_buses.length === 1 && topology.infinite_buses[0].bus_id === bus.id)} onClick={() => removeBus(index)} title={topology.infinite_buses.length === 1 && topology.infinite_buses[0].bus_id === bus.id ? '至少保留一个无限大母线节点' : '删除母线'}><Trash2 size={15}/></button>
          </div>)}
        </div></details>

        <details><summary>线路参数 <small>{topology.lines.length} 条支路</small></summary><div className="editable-table">
          {topology.lines.map((line, index) => <div className="edit-row line-row" key={`${line.id}-${index}`}>
            <label>状态<select aria-label={`线路 ${line.id} 运行状态`} value={line.in_service === false ? 'off' : 'on'} onChange={event => updateLine(index, { in_service: event.target.value === 'on' })}><option value="on">投运</option><option value="off">停运</option></select></label>
            <label>ID<input value={line.id} onChange={event => updateLine(index, { id: event.target.value })}/></label>
            <label>首端<select value={line.from_bus_id} onChange={event => updateLine(index, { from_bus_id: event.target.value })}>{topology.buses.map(bus => <option key={bus.id}>{bus.id}</option>)}</select></label>
            <label>末端<select value={line.to_bus_id} onChange={event => updateLine(index, { to_bus_id: event.target.value })}>{topology.buses.map(bus => <option key={bus.id}>{bus.id}</option>)}</select></label>
            <label>R / pu<input type="number" min="0" step="0.01" value={line.resistance_pu} onChange={event => updateLine(index, { resistance_pu: numeric(event.target.value, line.resistance_pu) })}/></label>
            <label>X / pu<input type="number" min="0.0001" step="0.01" value={line.reactance_pu} onChange={event => updateLine(index, { reactance_pu: numeric(event.target.value, line.reactance_pu) })}/></label>
            <button className="icon-button" onClick={() => changeTopology(draft => draft.lines.splice(index, 1))}><Trash2 size={15}/></button>
          </div>)}
        </div></details>

        <section className="contingency-panel" data-testid="reduced-n-minus-one-panel">
          <div className="panel-title"><ShieldAlert size={18}/><span>N−1 支路停运重算</span><em>逐条停运当前投运线路，并重新建立低频状态矩阵</em></div>
          <div className="contingency-actions">
            <button data-testid="reduced-n-minus-one-run" onClick={runContingencyStudy} disabled={contingencyRunning || !topologyChecks?.lowFrequencyApplicable || topology.lines.every(line => line.in_service === false)}>{contingencyRunning ? '逐项重算中…' : '开始逐线停运分析'}</button>
            {contingencyResult && <button className="outline-button" onClick={() => downloadJson(`${contingencyResult.run_id}.json`, contingencyResult)}><Download size={14}/>导出 JSON</button>}
          </div>
          {contingencyResult ? <>
            <div className="contingency-summary" data-testid="reduced-n-minus-one-summary">
              <span>停运工况 <b>{contingencyResult.study.counts.total}</b></span>
              <span>完成模态重算 <b>{contingencyResult.study.counts.analyzed}</b></span>
              <span className={contingencyResult.study.counts.islanding ? 'unstable-count' : 'stable-count'}>形成孤岛 <b>{contingencyResult.study.counts.islanding}</b></span>
              <span>稳定性分类改变 <b>{contingencyResult.study.counts.stability_changed}</b></span>
            </div>
            <div className="contingency-table-wrap"><table className="contingency-table"><thead><tr><th>停运线路</th><th>结构结果</th><th>闭环分类</th><th>谱横坐标变化 / s⁻¹</th><th>主导振荡频率 / Hz</th></tr></thead><tbody>
              {contingencyResult.study.cases.map(item => <tr key={item.line_id}>
                <td><b>{item.line_name}</b><small>{item.line_id}</small></td>
                <td>{item.outcome === 'islanding' ? `形成孤岛：${item.disconnected_bus_ids.join('、')}` : '网络保持连通'}</td>
                <td>{item.stability ? stabilityText[item.stability] : '不作模态求解'}</td>
                <td>{item.spectral_abscissa_shift_per_s === null ? '—' : item.spectral_abscissa_shift_per_s.toExponential(4)}</td>
                <td>{item.oscillation_frequency_hz === null ? '—' : item.oscillation_frequency_hz.toFixed(5)}</td>
              </tr>)}
            </tbody></table></div>
            <p className="scan-boundary">{contingencyResult.model_scope.statement}</p>
          </> : <p className="contingency-empty">用于识别桥接线路、孤岛风险，以及连通停运工况下闭环主导模态的变化。其结论不等同于交流潮流、热稳定、电压偏差或大扰动安全校核。</p>}
        </section>

        <section className="contingency-panel dq-network-panel" data-testid="dq-network-panel">
          <div className="panel-title"><Network size={18}/><span>网络 dq 端口编译</span><em>支路分块装配、无限大母线接地与 Kron 约简</em></div>
          <div className="contingency-actions">
            <button data-testid="dq-network-run" onClick={runDQNetworkCompilation} disabled={dqNetworkRunning}>{dqNetworkRunning ? '网络编译中…' : '生成端口导纳'}</button>
            {dqNetworkResult && <button className="outline-button" onClick={() => downloadJson(`${dqNetworkResult.run_id}.json`, dqNetworkResult)}><Download size={14}/>导出 JSON</button>}
          </div>
          {dqNetworkResult ? <>
            <div className="contingency-summary" data-testid="dq-network-summary">
              <span>频率样点 <b>{dqNetworkResult.network.frequencies_hz.length}</b></span>
              <span>端口母线 <b>{dqNetworkResult.network.port_bus_order.join('、')}</b></span>
              <span>接地母线 <b>{dqNetworkResult.network.grounded_bus_ids.join('、')}</b></span>
              <span>消去内部母线 <b>{dqNetworkResult.network.eliminated_bus_ids.length}</b></span>
            </div>
            <EChart option={dqNetworkChart} style={{height: 300}}/>
            <p className="scan-boundary">{dqNetworkResult.model_scope.statement}</p>
          </> : <p className="contingency-empty">将当前投运线路按统一的全局同步 dq 坐标逐支路装配，并把无源内部母线约简为构网型变流器端口导纳。该步骤只编译无源网络，不与变流器闭环结论混同。</p>}
        </section>

        <details><summary>VSM 控制参数 <small>{topology.grid_forming_converters.length} 台设备</small></summary><div className="editable-table">
          {topology.grid_forming_converters.map((gfm, index) => <div className="edit-row gfm-row" key={`${gfm.id}-${index}`}>
            <label>ID<input value={gfm.id} onChange={event => updateGfm(index, { id: event.target.value })}/></label>
            <label>接入母线<select value={gfm.bus_id} onChange={event => updateGfm(index, { bus_id: event.target.value })}>{topology.buses.filter(bus => bus.id === gfm.bus_id || (!topology.infinite_buses.some(grid => grid.bus_id === bus.id) && !topology.grid_forming_converters.some((other, otherIndex) => otherIndex !== index && other.bus_id === bus.id))).map(bus => <option key={bus.id}>{bus.id}</option>)}</select></label>
            <label>惯量 M / s<input type="number" min="0.001" step="0.1" value={gfm.virtual_inertia_s} onChange={event => updateGfm(index, { virtual_inertia_s: numeric(event.target.value, gfm.virtual_inertia_s) })}/></label>
            <label>阻尼 D / pu<input type="number" min="0.0001" step="0.05" value={gfm.damping_coefficient_pu} onChange={event => updateGfm(index, { damping_coefficient_pu: numeric(event.target.value, gfm.damping_coefficient_pu) })}/></label>
            <label>有功测量 Tₚ / s<input type="number" min="0.001" step="0.01" value={gfm.active_power_measurement_time_constant_s} onChange={event => updateGfm(index, { active_power_measurement_time_constant_s: numeric(event.target.value, gfm.active_power_measurement_time_constant_s) })}/></label>
            <button className="icon-button" disabled={topology.grid_forming_converters.length <= 1} onClick={() => changeTopology(draft => draft.grid_forming_converters.splice(index, 1))}><Trash2 size={15}/></button>
          </div>)}
        </div></details>
      </div>

      <section className="model-result-stage" hidden={modelView !== 'results'}>
      {result ? <>
        <div className="metrics four">
          <article className={`metric ${statusClass}`}>{result.result.stability === 'stable' ? <CircleCheck/> : <ShieldAlert/>}<div><small>闭环极点分类</small><strong>{stabilityText[result.result.stability]}</strong><p>容差 {result.result.stability_tolerance_per_s.toExponential(1)} s⁻¹</p></div></article>
          <article className="metric neutral"><Activity/><div><small>主导极点实部</small><strong>{result.result.dominant_mode.real_hz.toFixed(6)} Hz</strong><p>{result.result.dominant_mode.real_per_s.toFixed(6)} s⁻¹</p></div></article>
          <article className="metric neutral"><Gauge/><div><small>主导振荡频率</small><strong>{result.result.dominant_mode.oscillation_frequency_hz.toFixed(6)} Hz</strong><p>由极点虚部换算</p></div></article>
          <article className="metric neutral"><Network/><div><small>同步刚度矩阵</small><strong>{result.result.synchronous_stiffness_matrix.length} × {result.result.synchronous_stiffness_matrix.length}</strong><p>Kron 消元后</p></div></article>
        </div>
        <div className="panel evidence-strip reduced-evidence">
          <div><small>输入契约</small><b>{result.input_validation.network_contract} · {result.input_validation.status}</b></div>
          <div><small>极点—响应频率自检</small><b>{responseFrequency === null ? '响应周期不足，无法估计' : `${responseFrequency.toFixed(6)} Hz · 差 ${frequencyDifference?.toExponential(2)} Hz`}</b></div>
          <div><small>计算边界</small><b>降阶闭环极点，不评价论文定理</b></div>
        </div>
        <div className="chart-grid">
          <div className="panel chart-card"><div className="panel-title"><Gauge size={18}/><span>闭环极点分布</span><em>虚轴右侧为失稳</em></div><EChart option={poleChart} style={{height: 320}}/></div>
          <div className="panel chart-card"><div className="panel-title"><Activity size={18}/><span>线性自由响应</span><em>初始相角扰动，不是大扰动仿真</em></div><EChart option={timeChart} style={{height: 320}}/></div>
        </div>
        <div className="panel scan-panel">
          <div className="panel-title"><Network size={18}/><span>D–X 参数平面</span><em>逐点重建状态矩阵，不做显示层插值</em></div>
          <div className="scan-toolbar">
            <label>目标 VSM<select value={scanTargetVsmId} onChange={event => { setScanTargetVsmId(event.target.value); invalidateScan() }}>{topology.grid_forming_converters.map(gfm => <option key={gfm.id}>{gfm.id}</option>)}</select></label>
            <label>目标线路<select value={scanTargetLineId} onChange={event => { setScanTargetLineId(event.target.value); invalidateScan() }}>{topology.lines.filter(line => line.in_service !== false).map(line => <option key={line.id}>{line.id}</option>)}</select></label>
            <label>D 最小<input type="number" min="0.0001" step="0.05" value={scanDMin} onChange={event => { setScanDMin(numeric(event.target.value, 0.05)); invalidateScan() }}/></label>
            <label>D 最大<input type="number" min="0.0001" step="1" value={scanDMax} onChange={event => { setScanDMax(numeric(event.target.value, 70)); invalidateScan() }}/></label>
            <label>X 最小 / pu<input type="number" min="0.0001" step="0.02" value={scanXMin} onChange={event => { setScanXMin(numeric(event.target.value, 0.08)); invalidateScan() }}/></label>
            <label>X 最大 / pu<input type="number" min="0.0001" step="0.02" value={scanXMax} onChange={event => { setScanXMax(numeric(event.target.value, 0.6)); invalidateScan() }}/></label>
            <label>每轴点数<input type="number" min="2" max="50" step="1" value={scanAxisCount} onChange={event => { setScanAxisCount(numeric(event.target.value, 21)); invalidateScan() }}/></label>
            <button onClick={runParameterScan} disabled={scanning || !topologyChecks?.lowFrequencyApplicable}>{scanning ? '扫描中…' : '重算参数平面'}</button>
            {scanResult && <button className="outline-button" onClick={exportScanCsv}><Download size={14}/>导出 CSV</button>}
          </div>
          {scanResult ? <>
            <div className="scan-summary">
              <span>总点数 <b>{scanResult.scan.point_count}</b></span>
              <span className="stable-count">稳定 <b>{scanResult.scan.stability_counts.stable}</b></span>
              <span className="marginal-count">临界 <b>{scanResult.scan.stability_counts.marginal}</b></span>
              <span className="unstable-count">失稳 <b>{scanResult.scan.stability_counts.unstable}</b></span>
              <span>目标 <b>{scanResult.scan.target_vsm_id} × {scanResult.scan.target_line_id}</b></span>
            </div>
            <EChart option={scanChart} style={{height: 430}}/>
            <p className="scan-boundary">{scanResult.model_scope.line_reactance_interpretation} {scanResult.model_scope.statement}</p>
          </> : <div className="scan-empty">设置阻尼和目标线路电抗范围后，可生成稳定、临界与失稳分区。这里的 X 是选定线路的标幺电抗，不自动改称短路比 SCR。</div>}
        </div>
        <div className="panel provenance-card"><div className="panel-title"><ShieldAlert size={18}/><span>模型假设与适用范围</span></div><p>{result.model_scope.statement}</p><div className="assumption-grid">{result.model_scope.assumptions.map(item => <span key={item}>{item}</span>)}</div></div>
      </> : <div className="panel empty-state"><Network size={34}/><h2>编辑网络后运行分析</h2><p>后端先校验实体 ID、连接关系、标称电压、控制参数与参考条件，再构造同步刚度、状态矩阵、闭环极点和线性自由响应。</p></div>}
      </section>
    </section>
  </main>
}
