"""Screen four sampled loop representations of one AverageDQ model."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from backend.core.average_dq_model import AverageDQModel, _device_current_global, external_line_impedance
from backend.core.sampled_decentralized_screening import evaluate_sampled_decentralized_condition


CONDITION_LIMIT = 1e12
RESIDUAL_LIMIT = 1e-10


@dataclass(frozen=True)
class LoopShapingSettings:
    """Analysis weights, independent of converter control parameters."""

    cutoff_hz: float = 0.5
    virtual_resistance_pu: float = 0.01
    virtual_reactance_pu: float = 0.1

    def __post_init__(self) -> None:
        values = (self.cutoff_hz, self.virtual_resistance_pu, self.virtual_reactance_pu)
        if not all(np.isfinite(value) and value > 0 for value in values):
            raise ValueError("Loop shaping settings must be finite and strictly positive.")


def _condition_number(matrix: np.ndarray) -> float | None:
    if not np.all(np.isfinite(matrix)):
        return None
    try:
        value = float(np.linalg.cond(matrix))
    except np.linalg.LinAlgError:
        return None
    return value if np.isfinite(value) else None


def evaluate_average_dq_loop_shaping(
    model: AverageDQModel, frequencies_hz, *, port_admittance=None,
    settings: LoopShapingSettings = LoopShapingSettings(),
) -> dict:
    """Compare four transformations on one linearized plant and grid."""
    frequencies = np.asarray(frequencies_hz, dtype=float)
    raw = model.port_admittance(frequencies) if port_admittance is None else port_admittance
    op = model.operating_point
    vd, vq = op.pcc_voltage_global
    id_, iq = _device_current_global(op.state)
    power_e = np.array([[vd, vq], [vq, -vd]])
    power_c = np.array([[id_, iq], [-iq, id_]])
    # The author's script uses relative voltage-magnitude perturbations.
    power_f = np.array([[-vq, vd], [vd, vq]])

    identity = np.eye(2, dtype=complex)
    zero = np.zeros_like(identity)
    base_hz = model.topology.base_values.frequency_hz
    network = np.zeros_like(raw)
    line_reasons: list[str | None] = []
    line_conditions: list[float | None] = []
    power_condition = _condition_number(power_e)
    inverse_e = None
    if power_condition is not None and power_condition <= CONDITION_LIMIT:
        try:
            inverse_e = np.linalg.solve(power_e, identity)
        except np.linalg.LinAlgError:
            pass

    for index, frequency in enumerate(frequencies):
        impedance = external_line_impedance(model.line, float(frequency), base_hz)
        condition = _condition_number(impedance)
        if model.line.resistance_pu == 0.0 and frequency == base_hz:
            reason = "singular-line-impedance"
            condition = None
        elif condition is None or condition > CONDITION_LIMIT:
            reason = "ill-conditioned-line-impedance"
        else:
            try:
                network[index] = np.linalg.solve(impedance, identity)
                reason = None if np.all(np.isfinite(network[index])) else "invalid-line-admittance"
            except np.linalg.LinAlgError:
                reason = "singular-line-impedance"
        line_conditions.append(condition)
        line_reasons.append(reason)

    modes = {}
    residuals = {}
    condition_numbers = {}
    rv = settings.virtual_resistance_pu
    xv = settings.virtual_reactance_pu
    cutoff = settings.cutoff_hz
    weight_scale = np.hypot(rv, xv)
    for mode in ("raw-dq", "virtual-admittance", "power-polar", "mixed-dynamic"):
        converter_shaped = np.zeros_like(raw)
        network_shaped = np.zeros_like(raw)
        residual = [None] * frequencies.size
        conditions = [None] * frequencies.size
        reasons = line_reasons.copy()

        for index, frequency in enumerate(frequencies):
            if reasons[index] is not None:
                continue
            if mode == "raw-dq":
                e, c, fmat = identity, zero, identity
            elif mode == "power-polar":
                e, c, fmat = power_e, power_c, power_f
            else:
                # In the released script inv(Yv) is the normalized impedance.
                diagonal = rv + 1j * (frequency / base_hz) * xv
                weight = np.array([[diagonal, -xv], [xv, diagonal]]) / weight_scale
                if mode == "virtual-admittance":
                    e, c, fmat = identity, zero, weight
                else:
                    if inverse_e is None:
                        reasons[index] = "ill-conditioned-transformation"
                        continue
                    low = cutoff / (cutoff + 1j * frequency)
                    high = 1j * frequency / (cutoff + 1j * frequency)
                    e, c = power_e, low * power_c
                    fmat = low * power_f + high * (weight @ inverse_e)

            condition = _condition_number(fmat)
            conditions[index] = condition
            if condition is None or condition > CONDITION_LIMIT:
                reasons[index] = "ill-conditioned-transformation"
                continue

            shaped_converter = (e @ raw[index] + c) @ fmat
            shaped_network = (e @ network[index] - c) @ fmat
            expected = e @ (raw[index] + network[index]) @ fmat
            actual = shaped_converter + shaped_network
            scale = max(
                np.linalg.norm(shaped_converter, "fro"),
                np.linalg.norm(shaped_network, "fro"),
                np.linalg.norm(expected, "fro"),
                np.finfo(float).tiny,
            )
            error = float(np.linalg.norm(actual - expected, "fro") / scale)
            if not np.isfinite(error) or not np.isfinite(scale):
                reasons[index] = "nonfinite-transformation"
                continue
            residual[index] = error
            if error > RESIDUAL_LIMIT:
                reasons[index] = "interconnection-residual"
                continue
            converter_shaped[index] = shaped_converter
            network_shaped[index] = shaped_network

        available = np.array([reason is None for reason in reasons], dtype=bool)
        screening = evaluate_sampled_decentralized_condition(
            frequencies, converter_shaped[None, ...], network_shaped, [model.converter.id],
            condition_limit=CONDITION_LIMIT, available_samples=available,
        )
        modes[mode] = {
            "screening": screening,
            "sampled_algebra_status": screening["sampled_band_status"],
            "indeterminate_frequencies_hz": frequencies[~available].tolist(),
            "unavailable_samples": [
                {"frequency_hz": float(frequency), "reason": reason}
                for frequency, reason in zip(frequencies, reasons, strict=True)
                if reason is not None
            ],
            "theorem_status": screening["theorem_status"],
        }
        residuals[mode] = residual
        condition_numbers[mode] = conditions

    return {
        "schema_version": "average-dq-loop-shaping/1.1",
        "frequencies_hz": frequencies.tolist(),
        "modes": modes,
        "diagnostics": {
            "interconnection_relative_residual": residuals,
            "transformation_condition_number": condition_numbers,
            "line_impedance_condition_number": line_conditions,
            "condition_limit": CONDITION_LIMIT,
            "interconnection_residual_limit": RESIDUAL_LIMIT,
            "mixed_cutoff_hz": cutoff,
            "mixed_virtual_resistance_pu": rv,
            "mixed_virtual_reactance_pu": xv,
        },
        "singular_network_frequencies_hz": [
            float(frequency)
            for frequency, reason in zip(frequencies, line_reasons, strict=True)
            if reason == "singular-line-impedance"
        ],
        "physical_closed_loop_poles_per_s": [
            {"real": float(p.real), "imag": float(p.imag)} for p in model.poles_per_s
        ],
        "interpretation": (
            "四种表述共用同一工作点和物理闭环极点。筛查限于所列频点，"
            "相位分支采用最近邻假设，遇到缺失频点后不再续接。"
            "判据未覆盖不等于闭环失稳。论文定理的动力学前提及连续全频条件尚未核验。"
        ),
        "provenance": {
            "paper": "Cifelli and Anta, arXiv:2510.20544v1",
            "author_code": "dec_conditions_inf_bus.m, v1.0.0, cases 1 through 4",
        },
    }
