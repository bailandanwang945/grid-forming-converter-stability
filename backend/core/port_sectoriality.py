"""Finite-frequency numerical-range checks for actual custom dq port models.

The sampled boundary is for display only. Classification uses the rotated
Hermitian lower/upper bounds, independently of that drawing.
"""
from __future__ import annotations

from collections import Counter
import numpy as np

from backend.core.fig8_kernel import classify_numerical_range
from backend.domain.network_models import ACLine


CLASSIFICATIONS = ('strict-sectorial', 'non-sectorial', 'boundary', 'degenerate', 'indeterminate')
SCOPE = (
    '逐频率检查当前模型的变流器导纳 Yc 与外部网络阻抗 Znet 的数值域。'
    '仅覆盖所列采样频点，不推断频点之间的分类或连续全频结论。'
    '扇形性是相位判据的前提之一，不等于闭环稳定；非扇形不等于失稳。'
    '边界与数值待定均不自动归为准扇形或半扇形。'
    '本项未执行论文动态整形或完整小增益—小相位充分条件。'
)


def check_port_matrix(matrix: np.ndarray) -> dict:
    """Return scale-invariant evidence and a normalized numerical-range sketch."""
    matrix = np.asarray(matrix, dtype=complex)
    if matrix.shape != (2, 2) or not np.all(np.isfinite(matrix)):
        raise ValueError('端口扇形性检查需要有限的2×2复矩阵。')
    # Normalize in two stages to avoid overflow/underflow in norm evaluation.
    maximum = float(np.max(np.abs(np.r_[matrix.real.ravel(), matrix.imag.ravel()])))
    if maximum == 0.0:
        return dict(classification='degenerate', normalized_lower_bound=0.,
                    normalized_upper_bound=0., normalized_tolerance=0.,
                    separation_angle_rad=None, angle_count=0,
                    numerical_range=[[0., 0.]])
    normalized = matrix / maximum
    normalized /= np.linalg.norm(normalized, 2)
    angle_count = 1440
    evidence = classify_numerical_range(normalized, num_angles=angle_count)
    if evidence['classification'] == 'indeterminate':
        angle_count = 5760
        evidence = classify_numerical_range(normalized, num_angles=angle_count)
    boundary = []
    for angle in np.linspace(-np.pi, np.pi, 97):
        rotated = np.exp(-1j * angle) * normalized
        hermitian = (rotated + rotated.conj().T) / 2
        _, vectors = np.linalg.eigh(hermitian)
        vector = vectors[:, -1]
        point = np.vdot(vector, normalized @ vector)
        boundary.append([float(point.real), float(point.imag)])
    return {
        'classification': evidence['classification'],
        'normalized_lower_bound': evidence['lower_bound'],
        'normalized_upper_bound': evidence['upper_bound'],
        'normalized_tolerance': evidence['tolerance'],
        'separation_angle_rad': evidence['theta'],
        'angle_count': angle_count,
        'numerical_range': boundary,
    }


def evaluate_port_sectoriality(frequencies_hz, admittance, line: ACLine, base_frequency_hz: float) -> dict:
    frequencies = np.asarray(frequencies_hz, dtype=float)
    matrices = np.asarray(admittance, dtype=complex)
    if (frequencies.ndim != 1 or frequencies.size == 0
            or not np.all(np.isfinite(frequencies)) or np.any(frequencies < 0)
            or np.any(np.diff(frequencies) <= 0)
            or matrices.shape != (frequencies.size, 2, 2)
            or not np.isfinite(base_frequency_hz) or base_frequency_hz <= 0):
        raise ValueError('扇形性频率网格或端口矩阵维度无效。')
    points = []
    rotation = np.array([[0., -1.], [1., 0.]])
    for frequency, matrix in zip(frequencies, matrices, strict=True):
        # Construct Z directly: inversion of Ynet would fail for an ideal
        # lossless line at base frequency. Z itself remains a valid matrix.
        impedance = ((line.resistance_pu + 1j * line.reactance_pu * frequency / base_frequency_hz)
                     * np.eye(2) + line.reactance_pu * rotation)
        points.append({
            'frequency_hz': float(frequency),
            'converter': check_port_matrix(matrix),
            'network_impedance': check_port_matrix(impedance),
        })
    counts = {}
    for key in ('converter', 'network_impedance'):
        counter = Counter(point[key]['classification'] for point in points)
        counts[key] = {name: counter[name] for name in CLASSIFICATIONS}
    return {
        'schema_version': 'dq-port-sectoriality/1.0',
        'scope': SCOPE,
        'matrix_convention': 'Yc: network-to-device-positive; Znet: port-to-network-positive; global-synchronous-dq',
        'network_impedance_formula': 'Znet=(R+j*f/fbase*X)I+X[[0,-1],[1,0]]',
        'normalization': '每个矩阵分别除以其谱范数；绘图和分离裕度均为归一化值。',
        'classification_method': 'rotated-Hermitian-separation-with-global-angular-upper-bound',
        'boundary_drawing_only': True,
        'counts': counts,
        'points': points,
    }
