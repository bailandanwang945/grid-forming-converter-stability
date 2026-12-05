export type SectorClassification = 'strict-sectorial' | 'non-sectorial' | 'boundary' | 'degenerate' | 'indeterminate'

export const sectorLabels: Record<SectorClassification, string> = {
  'strict-sectorial': '严格扇形', 'non-sectorial': '非扇形',
  boundary: '边界', degenerate: '退化', indeterminate: '数值待定',
}

export interface PortMatrixSectoriality {
  classification: SectorClassification
  normalized_lower_bound: number
  normalized_upper_bound: number
  normalized_tolerance: number
  separation_angle_rad: number | null
  angle_count: number
  numerical_range: number[][]
}

export interface PortSectorialityResult {
  schema_version: string
  scope: string
  matrix_convention: string
  normalization: string
  counts: Record<'converter' | 'network_impedance', Record<SectorClassification, number>>
  points: Array<{ frequency_hz: number; converter: PortMatrixSectoriality; network_impedance: PortMatrixSectoriality }>
}

export function parseSectorFrequencyGrid(text: string): number[] {
  const values = text.trim().split(/[,，;；\s]+/).filter(Boolean).map(Number)
  if (!values.length || values.length > 200 || values.some(value => !Number.isFinite(value) || value < 0)
      || values.some((value, index) => index > 0 && value <= values[index - 1])) {
    throw new Error('请输入1～200个严格递增的非负频率，用逗号或空格分隔。')
  }
  return values
}
