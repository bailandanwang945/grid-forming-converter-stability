"""Sampled paper-inspired loop transformations for the local AverageDQ model."""
from __future__ import annotations

import numpy as np

from backend.core.average_dq_model import AverageDQModel, AverageDQModelError, external_line_admittance
from backend.core.sampled_decentralized_screening import evaluate_sampled_decentralized_condition


def evaluate_average_dq_loop_shaping(model: AverageDQModel, frequencies_hz) -> dict:
    """Compare four coordinate and weighting choices on one linearized plant."""
    frequencies = np.asarray(frequencies_hz, dtype=float)
    raw = model.port_admittance(frequencies)
    op = model.operating_point
    voltage = np.asarray(op.pcc_voltage_global, dtype=float)
    # The network-to-device port current is the negative of line current.
    state = op.state
    delta = float(state[0])
    rotation = np.array([[np.cos(delta), -np.sin(delta)], [np.sin(delta), np.cos(delta)]])
    current = -rotation @ state[8:10]
    vd, vq = voltage
    id_, iq = current
    magnitude = float(np.hypot(vd, vq))
    if magnitude <= np.finfo(float).tiny:
        raise ValueError("功率极坐标变换要求非零PCC工作电压。")
    E = np.array([[vd, vq], [vq, -vd]], dtype=float)
    C0 = np.array([[id_, iq], [-iq, id_]], dtype=float)
    F0 = np.array([[-vq, vd], [vd, vq]], dtype=float)

    base_omega = 2 * np.pi * model.topology.base_values.frequency_hz
    cutoff_omega = 2 * np.pi * 0.5
    s = 1j * 2 * np.pi * frequencies
    low = cutoff_omega / (s + cutoff_omega)
    high = 1 - low
    rv, xv = 0.01, 0.1
    lv = xv / base_omega
    norm = float(np.hypot(rv, xv))

    modes = {}
    residuals = {}
    condition_numbers = {}
    line = model.line
    network_points = []
    singular_network_frequencies = []
    for frequency in frequencies:
        try:
            network_points.append(external_line_admittance(
                line, float(frequency), model.topology.base_values.frequency_hz
            ))
        except AverageDQModelError:
            network_points.append(None)
            singular_network_frequencies.append(float(frequency))
    for mode in ("raw-dq", "virtual-admittance", "power-polar", "mixed-dynamic"):
        converter_shaped = np.empty_like(raw)
        network_shaped = np.full_like(raw, np.nan + 1j * np.nan)
        residual: list[float | None] = []
        conditions = []
        for index, frequency in enumerate(frequencies):
            if network_points[index] is None:
                residual.append(None)
                conditions.append(float(np.linalg.cond(np.eye(2))))
                continue
            network_matrix = network_points[index]
            if mode == "raw-dq":
                e, c, fmat = np.eye(2), np.zeros((2, 2)), np.eye(2)
            elif mode == "power-polar":
                e, c, fmat = E, C0, F0
            else:
                zdiag = 1j * 2 * np.pi * frequency * lv + rv
                # The authors define Yv as the inverse of the normalized
                # virtual impedance. Their weighting is inv(Yv) = Zv.
                weighting = np.array([[zdiag, -xv], [xv, zdiag]], dtype=complex) / norm
                if mode == "virtual-admittance":
                    e, c, fmat = np.eye(2), np.zeros((2, 2)), weighting
                else:
                    e = E
                    c = low[index] * C0
                    high_factor = np.linalg.solve(E.T, weighting.T).T
                    fmat = low[index] * F0 + high[index] * high_factor
            converter_shaped[index] = (e @ raw[index] + c) @ fmat
            network_shaped[index] = (e @ network_matrix - c) @ fmat
            expected = e @ (raw[index] + network_matrix) @ fmat
            actual = converter_shaped[index] + network_shaped[index]
            residual.append(float(np.linalg.norm(actual - expected, "fro") /
                                  max(np.linalg.norm(expected, "fro"), 1.0)))
            conditions.append(float(np.linalg.cond(fmat)))
        valid = np.isfinite(converter_shaped).all(axis=(1, 2)) & np.isfinite(network_shaped).all(axis=(1, 2))
        if not np.all(valid):
            # Keep failed transformation points explicitly indeterminate instead of
            # allowing NaN values to enter the screening contract.
            screening = None
        else:
            screening = evaluate_sampled_decentralized_condition(
                frequencies, converter_shaped[None, ...], network_shaped, ["gfm-1"]
            )
        modes[mode] = {
            "screening": screening,
            "sampled_algebra_status": (
                "indeterminate-singular-network-sample" if singular_network_frequencies
                else "indeterminate" if screening is None else screening["sampled_band_status"]
            ),
            "indeterminate_frequencies_hz": singular_network_frequencies,
            "theorem_status": "not-evaluated-by-sampled-api",
        }
        residuals[mode] = residual
        condition_numbers[mode] = conditions

    return {
        "schema_version": "average-dq-loop-shaping/1.0",
        "frequencies_hz": frequencies.tolist(),
        "modes": modes,
        "diagnostics": {
            "interconnection_relative_residual": residuals,
            "transformation_condition_number": condition_numbers,
            "mixed_cutoff_hz": 0.5,
            "mixed_virtual_resistance_pu": rv,
            "mixed_virtual_reactance_pu": xv,
        },
        "singular_network_frequencies_hz": singular_network_frequencies,
        "physical_closed_loop_poles_per_s": [
            {"real": float(p.real), "imag": float(p.imag)} for p in model.poles_per_s
        ],
        "interpretation": (
            "所有模式作用于同一工作点和端口模型，仅改变判据表述，不改变闭环物理极点。"
            "频率网格筛查不验证论文定理的动力学前提、端点或连续全频覆盖；"
            "判据未覆盖不等于闭环失稳。"
        ),
        "provenance": {
            "paper": "Cifelli et al., Decentralized Small Gain and Phase Stability Conditions for Grid-Forming Converters: Limitations and Extensions, arXiv:2510.20544v1",
            "author_code": "dec_conditions_inf_bus.m; transformation cases 1 through 4",
            "implementation": "local sampled adaptation; formulas independently checked against archived author v1 code",
        },
    }
