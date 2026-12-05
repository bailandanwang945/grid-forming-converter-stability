import json
import unittest

import numpy as np
from fastapi.testclient import TestClient

from backend.api.app import app
from backend.core.average_dq_model import build_average_dq_model, external_line_admittance
from backend.core.average_dq_presets import build_average_dq_verification_case
from backend.core.port_sectoriality import check_port_matrix, evaluate_port_sectoriality
from backend.core.average_dq_loop_shaping import evaluate_average_dq_loop_shaping
from backend.core.reporting import render_average_dq_report
from backend.domain.network_models import ACLine


class PortSectorialityTest(unittest.TestCase):
    def test_virtual_admittance_compensation_uses_impedance_weight_at_base_frequency(self):
        topology, parameters = build_average_dq_verification_case()
        model = build_average_dq_model(topology, parameters)
        base_hz = topology.base_values.frequency_hz
        response = evaluate_average_dq_loop_shaping(model, [base_hz])
        scan = response['modes']['virtual-admittance']['screening']['frequency_scan']
        # The dq rotation diagonalizes in the circular basis. At the base
        # frequency the two impedances have diagonal values R and R+j2X.
        basis = np.array([[1, 1], [1j, -1j]]) / np.sqrt(2)
        resistance, reactance = 0.01, 0.1
        weights = np.diag([resistance, resistance + 2j * reactance])
        weights /= np.hypot(resistance, reactance)
        converter = model.port_admittance([base_hz])[0]
        network = external_line_admittance(model.line, base_hz, base_hz)
        network_floor = np.linalg.svd(network @ basis @ weights, compute_uv=False)[-1]
        converter_gain = np.linalg.svd(converter @ basis @ weights, compute_uv=False)[0]
        self.assertAlmostEqual(scan['gain_margin'][0], network_floor - converter_gain)

    def test_paper_transformations_preserve_interconnection_and_physical_poles(self):
        topology, parameters = build_average_dq_verification_case()
        model = build_average_dq_model(topology, parameters)
        frequencies = np.array([0.1, 0.5, 1.0, 10.0, 50.0])
        result = evaluate_average_dq_loop_shaping(model, frequencies)
        self.assertEqual(set(result['modes']), {
            'raw-dq', 'virtual-admittance', 'power-polar', 'mixed-dynamic'
        })
        self.assertEqual(result['physical_closed_loop_poles_per_s'], [
            {'real': float(p.real), 'imag': float(p.imag)} for p in model.poles_per_s
        ])
        for mode in result['modes']:
            self.assertEqual(result['modes'][mode]['theorem_status'], 'not-evaluated-by-sampled-api')
            self.assertLess(max(result['diagnostics']['interconnection_relative_residual'][mode]), 1e-10)
            self.assertTrue(all(np.isfinite(value) for value in result['diagnostics']['transformation_condition_number'][mode]))
            self.assertIn('不等于', result['interpretation'])
        self.assertNotEqual(
            result['modes']['raw-dq']['screening']['frequency_scan']['gain_margin'],
            result['modes']['mixed-dynamic']['screening']['frequency_scan']['gain_margin'],
        )

    def test_singular_lossless_network_sample_is_indeterminate_not_analysis_failure(self):
        topology, parameters = build_average_dq_verification_case()
        topology.lines[0].resistance_pu = 0.0
        model = build_average_dq_model(topology, parameters)
        result = evaluate_average_dq_loop_shaping(model, [topology.base_values.frequency_hz])
        for mode in result['modes'].values():
            self.assertIsNone(mode['screening'])
            self.assertEqual(mode['sampled_algebra_status'], 'indeterminate-singular-network-sample')
            self.assertEqual(mode['indeterminate_frequencies_hz'], [topology.base_values.frequency_hz])
        json.dumps(result, allow_nan=False)

    def test_analytic_disk_encloses_origin_and_positive_definite_excludes_it(self):
        positive = check_port_matrix(np.diag([1., 2.]))
        self.assertEqual(positive['classification'], 'strict-sectorial')
        self.assertGreater(positive['normalized_lower_bound'], .49)
        # W([[0,1],[0,0]]) is the radius-1/2 disk centred at zero.
        disk = check_port_matrix(np.array([[0., 1.], [0., 0.]]))
        self.assertEqual(disk['classification'], 'non-sectorial')
        self.assertLessEqual(disk['normalized_lower_bound'], -.5 + 1e-12)
        self.assertGreaterEqual(disk['normalized_upper_bound'], -.5)
        np.testing.assert_allclose(np.linalg.norm(disk['numerical_range'], axis=1), .5, atol=1e-12)

    def test_scaling_rotation_and_unresolved_origin_boundary(self):
        for scale in (1e-250, 1., 1e250):
            evidence = check_port_matrix(scale * np.exp(1j * .317) * np.diag([1., 2.]))
            self.assertEqual(evidence['classification'], 'strict-sectorial')
            self.assertAlmostEqual(evidence['normalized_lower_bound'], .5, places=9)
        boundary = check_port_matrix(np.diag([0., 1.]))
        self.assertIn(boundary['classification'], ('boundary', 'indeterminate'))
        self.assertEqual(check_port_matrix(np.zeros((2, 2)))['classification'], 'degenerate')
        json.dumps(boundary, allow_nan=False)
        with self.assertRaises(ValueError):
            check_port_matrix(np.array([[float('nan'), 0], [0, 1]]))

    def test_lossless_network_at_base_frequency_does_not_invert_singular_admittance(self):
        line = ACLine(id='line', name='lossless', from_bus_id='a', to_bus_id='b', resistance_pu=0, reactance_pu=.2)
        payload = evaluate_port_sectoriality([0., 50., 100.], np.repeat(np.eye(2)[None], 3, axis=0), line, 50.)
        self.assertNotEqual(payload['points'][1]['network_impedance']['classification'], 'strict-sectorial')
        self.assertEqual(payload['points'][2]['network_impedance']['classification'], 'strict-sectorial')
        self.assertEqual(payload['counts']['converter']['strict-sectorial'], 3)
        json.dumps(payload, allow_nan=False)

    def test_custom_api_checks_actual_matrices_and_preserves_poles_and_report(self):
        topology, parameters = build_average_dq_verification_case()
        topology.grid_forming_converters[0].active_power_setpoint_pu = .4
        input_data = dict(topology=topology.model_dump(mode='json'), parameters=parameters.model_dump(mode='json'),
                          simulation_time_s=.02, time_step_s=.002, frequency_values_hz=[.1, 1., 100.])
        with TestClient(app) as client:
            response = client.post('/api/average-dq/analyze', json=input_data)
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        evidence = payload['result']['port_sectoriality']
        self.assertEqual(len(evidence['points']), 3)
        model = build_average_dq_model(topology, parameters)
        self.assertEqual(payload['result']['stability'], model.stability.value)
        for index, matrix in enumerate(model.port_admittance(input_data['frequency_values_hz'])):
            self.assertEqual(evidence['points'][index]['converter'], check_port_matrix(matrix))
        for counts in evidence['counts'].values():
            self.assertEqual(sum(counts.values()), 3)
        report = render_average_dq_report(payload)
        self.assertIn('端口导纳扇形性检验', report)
        self.assertIn('分散式小增益—小相位有限频点筛查', report)
        self.assertIn('非扇形不等于失稳', report)
        self.assertIn('频点之间', report)
        self.assertIn('Yc裕度包络', report)
        json.dumps(payload, allow_nan=False)


if __name__ == '__main__':
    unittest.main()
