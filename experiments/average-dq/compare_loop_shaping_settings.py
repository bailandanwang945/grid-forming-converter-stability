"""Compare analysis-only loop shaping settings on fixed single-machine models."""
from __future__ import annotations

import json
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.core.average_dq_loop_shaping import (  # noqa: E402
    LoopShapingSettings,
    evaluate_average_dq_loop_shaping,
)
from backend.core.average_dq_model import build_average_dq_model  # noqa: E402
from backend.core.average_dq_presets import build_average_dq_verification_case  # noqa: E402
from backend.domain.average_dq_models import AverageDQGFMParameters  # noqa: E402
from backend.domain.network_models import NetworkTopology  # noqa: E402


def compare(topology, parameters):
    model = build_average_dq_model(topology, parameters)
    # Two nested grids exercise sensitivity without interpolating responses.
    dense = np.unique(np.append(np.geomspace(0.1, 1000.0, 129), topology.base_values.frequency_hz))
    coarse = np.unique(np.append(np.geomspace(0.1, 1000.0, 65), topology.base_values.frequency_hz))
    settings = {
        "reference": LoopShapingSettings(),
        "lower-cutoff": LoopShapingSettings(cutoff_hz=0.25),
        "higher-cutoff": LoopShapingSettings(cutoff_hz=1.0),
        "lower-r-over-x": LoopShapingSettings(virtual_resistance_pu=0.005),
        "higher-r-over-x": LoopShapingSettings(virtual_resistance_pu=0.02),
    }
    grids = {}
    for name, grid in (("coarse", coarse), ("dense", dense)):
        port = model.port_admittance(grid)
        trials = {}
        for trial, config in settings.items():
            run = evaluate_average_dq_loop_shaping(
                model, grid, port_admittance=port, settings=config,
            )
            mixed = run["modes"]["mixed-dynamic"]
            screening = mixed["screening"]
            trials[trial] = {
                "settings": {
                    "cutoff_hz": config.cutoff_hz,
                    "virtual_resistance_pu": config.virtual_resistance_pu,
                    "virtual_reactance_pu": config.virtual_reactance_pu,
                },
                "counts": screening["counts"],
                "coverage": screening["frequency_scan"]["coverage"],
                "unavailable_samples": mixed["unavailable_samples"],
                "sampled_status": screening["sampled_band_status"],
                "theorem_status": screening["theorem_status"],
            }
        grids[name] = {"frequencies_hz": grid.tolist(), "trials": trials}
    return {
        "topology": topology.model_dump(mode="json"),
        "parameters": parameters.model_dump(mode="json"),
        "closed_loop_reference": model.stability.value,
        "rightmost_pole_real_per_s": float(max(model.poles_per_s.real)),
        "grids": grids,
    }


def main():
    case_path = ROOT / "examples/sienna-test08/platform-cases/02-average-dq.json"
    case = json.loads(case_path.read_text(encoding="utf-8"))["input"]
    sienna = (
        NetworkTopology.model_validate(case["topology"]),
        AverageDQGFMParameters.model_validate(case["parameters"]),
    )
    evidence = {
        "scope": "Finite-grid sensitivity for two fixed single-machine models. "
                 "No continuous-frequency or optimality claim.",
        "preset": compare(*build_average_dq_verification_case()),
        "sienna_adaptation": compare(*sienna),
    }
    print(json.dumps(evidence, indent=2, ensure_ascii=True, allow_nan=False))


if __name__ == "__main__":
    main()
