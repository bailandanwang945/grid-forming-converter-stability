import networkExample from '../../../examples/sienna-test08/platform-cases/01-network.json'
import averageDQExample from '../../../examples/sienna-test08/platform-cases/02-average-dq.json'

export type CaseWorkspace = 'model' | 'average-dq'
export type IncomingCase = { name: string; value: unknown }

export const exampleCases: Record<CaseWorkspace, IncomingCase> = {
  model: { name: 'Sienna Test08 · 低频网络', value: networkExample },
  'average-dq': { name: 'Sienna Test08 · 平均值 dq', value: averageDQExample },
}

export async function readCaseFile(file: File): Promise<IncomingCase> {
  if (!/\.json$/i.test(file.name)) {
    throw new Error('请选择平台保存的 JSON 案例文件。')
  }
  if (file.size > 2 * 1024 * 1024) throw new Error('案例文件超过 2 MiB。')
  const content = (await file.text()).replace(/^\uFEFF/, '')
  if (!content.trim()) throw new Error('案例文件为空。')
  try {
    return { name: file.name, value: JSON.parse(content) }
  } catch {
    throw new Error('JSON 格式错误。请重新导出案例，或检查引号、括号和逗号。')
  }
}

export function caseWorkspace(value: unknown): CaseWorkspace {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('案例文件应包含一个 JSON 对象。')
  }
  const input = value as Record<string, unknown>
  const version = input.schema_version
  if (version === 'AverageDQCase/1.0'
    || (version === undefined && 'topology' in input && 'parameters' in input)) {
    return 'average-dq'
  }
  if (version === '1.0' || version === 'gfm-reduced-order-case/1.0'
    || version === 'gfm-reduced-order-case/1.1' || version === 'gfm-reduced-order-case/1.2') {
    return 'model'
  }
  if ('result' in input || 'run_id' in input || ('baseline' in input && 'candidate' in input)) {
    throw new Error('这是分析结果。请用“保存案例”或“保存完整案例”导出的文件。')
  }
  throw new Error(typeof version === 'string'
    ? `暂不支持案例版本（schema_version）：${version}。`
    : '未识别到案例格式。请选择平台保存的网络案例或平均值 dq 案例。')
}

export function checkCaseWorkspace(value: unknown, expected: CaseWorkspace) {
  const target = caseWorkspace(value)
  if (target === expected) return
  throw new Error(target === 'model'
    ? '这是网络案例。请进入“网络建模”导入，或从任务总览导入。'
    : '这是平均值 dq 案例。请进入“设备与控制”导入，或从任务总览导入。')
}
