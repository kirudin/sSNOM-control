import math
from pathlib import Path
import sys
import threading
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from api_server import SpectrumAddonState
from measurement_safety import SafetyError
from xy_motion import inside_scan, scan_context


class XYTests(unittest.TestCase):
    def fixture(self):
        owner = SpectrumAddonState(); owner.connected = True
        g = {'x_center_um':0., 'y_center_um':0., 'x_range_um':8., 'y_range_um':4., 'angle_deg':30.}
        scan = {'id':'scan1','geometry':g,'scanner':'test scanner'}
        vs = owner.vistascan = Mock()
        vs.IsScannerScanning.return_value = False
        vs.GetCurrentScanner.return_value = scan['scanner']
        vs.GetScanParameter_Area.return_value = {'centerX':0.,'centerY':0.,'width':8e-6}
        vs.GetScanParameter_Angle.return_value = math.radians(30.)
        vs.GetScannerPosition.return_value = {'x':0.,'y':0.}
        def move(p):
            vs.GetScannerPosition.return_value = dict(p)
            return p
        vs.SetScannerPosition.side_effect = move
        owner.xy.settling_s = .001
        plan = {'positions':[{'x_um':1.,'y_um':.5}]}
        return owner, scan, plan, vs

    def test_selected_move_converts_units_and_confirms_readback(self):
        o,s,p,v = self.fixture()
        prepared = o.xy.prepare(s,p,0)
        result = o.xy.execute(prepared['token'],s,True)
        self.assertEqual(result['phase'],'done')
        self.assertEqual(result['position'],p['positions'][0])
        v.SetScannerPosition.assert_called_once_with({'x':1e-6,'y':.5e-6})
        self.assertFalse(o.xy.unconfirmed)
        with self.assertRaises(SafetyError): o.xy.execute(prepared['token'],s,True)
        self.assertEqual(v.SetScannerPosition.call_count,1)

    def test_angle_is_radians_and_rotated_bounds_are_not_axis_aligned(self):
        o,s,p,v = self.fixture()
        context = o.xy.context(s)
        self.assertEqual(context['raw_to_um'],1e6)
        self.assertFalse(inside_scan(s['geometry'],{'x_um':4.,'y_um':2.}))
        self.assertTrue(inside_scan(s['geometry'],{'x_um':1.,'y_um':.5}))
        v.GetScanParameter_Angle.return_value = 30.  # degrees in this API would be a mismatch
        with self.assertRaises(SafetyError): o.xy.context(s)

    def test_unknown_changed_or_invalid_context_blocks_before_set(self):
        for changed in ('scanner','area','angle','position','scanning'):
            with self.subTest(changed=changed):
                o,s,p,v = self.fixture()
                if changed=='scanner': v.GetCurrentScanner.return_value='another scanner'
                if changed=='area': v.GetScanParameter_Area.return_value={'centerX':0.,'centerY':0.,'width':9e-6}
                if changed=='angle': v.GetScanParameter_Angle.return_value=math.radians(45.)
                if changed=='position': v.GetScannerPosition.return_value={'x':float('nan'),'y':0.}
                if changed=='scanning': v.IsScannerScanning.return_value=True
                with self.assertRaises(SafetyError): o.xy.prepare(s,p,0)
                v.SetScannerPosition.assert_not_called()

    def test_target_outside_saved_scan_is_blocked(self):
        o,s,p,v=self.fixture(); p['positions'][0]={'x_um':4.,'y_um':2.}
        with self.assertRaises(SafetyError): o.xy.prepare(s,p,0)
        v.SetScannerPosition.assert_not_called()

    def test_outside_readback_is_observable_without_unlocking(self):
        o,s,p,v=self.fixture()
        s['filename']='test.txt'
        o.xy.unconfirmed=True
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        context=o.xy.context(s)
        self.assertFalse(context['inside_scan'])
        self.assertEqual(context['position'],{'x_um':20.,'y_um':0.})
        self.assertTrue(o.xy.unconfirmed)
        v.SetScannerPosition.assert_not_called()

    def test_target_check_does_not_restrict_entry_to_first_point(self):
        o,s,p,v=self.fixture()
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        p['positions'].append({'x_um':0.,'y_um':0.})
        prepared=o.xy.prepare(s,p,1)
        self.assertTrue(prepared['entry_from_outside'])
        result=o.xy.execute(prepared['token'],s,True)
        self.assertEqual(result['phase'],'done')
        self.assertFalse(o.xy.unconfirmed)
        v.SetScannerPosition.assert_called_once()

    def test_entry_does_not_bypass_configured_hardware_limits(self):
        o,s,p,v=self.fixture()
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        with patch.dict('os.environ',{'DELAYLIM_SCANNER_LIMITS_UM':'{"x_min":-10,"x_max":10,"y_min":-10,"y_max":10}'}):
            with self.assertRaisesRegex(SafetyError,'configured scanner travel limits'): o.xy.prepare(s,p,0)
        v.SetScannerPosition.assert_not_called()

    def test_entry_without_arrival_stays_locked(self):
        o,s,p,v=self.fixture(); o.xy.timeout_s=.01
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        v.SetScannerPosition.side_effect=lambda target: target
        prepared=o.xy.prepare(s,p,0)
        with self.assertRaises(SafetyError): o.xy.execute(prepared['token'],s,True)
        self.assertTrue(o.xy.unconfirmed)

    def test_stop_after_prepare_is_not_cleared_by_execute(self):
        o,s,p,v=self.fixture(); prepared=o.xy.prepare(s,p,0)
        o.request_stop()
        with self.assertRaises(SafetyError): o.xy.execute(prepared['token'],s,True)
        v.SetScannerPosition.assert_not_called()
        self.assertFalse(o.xy.unconfirmed)

    def test_rotated_boundary_allows_interior_targets_despite_envelope(self):
        o,s,p,v=self.fixture()
        g={'x_center_um':0.,'y_center_um':0.,'x_range_um':8.,'y_range_um':2.,'angle_deg':45.}
        a,b={'x_um':-2.,'y_um':-2.},{'x_um':2.,'y_um':2.}
        self.assertTrue(inside_scan(g,a)); self.assertTrue(inside_scan(g,b))
        self.assertFalse(inside_scan(g,{'x_um':a['x_um'],'y_um':b['y_um']}))
        s['geometry']=g
        v.GetScanParameter_Angle.return_value=math.radians(45.)
        v.GetScannerPosition.return_value={'x':-2e-6,'y':-2e-6}
        p['positions']=[b]
        prepared=o.xy.prepare(s,p,0)
        result=o.xy.execute(prepared['token'],s,True)
        self.assertEqual(result['phase'],'done')
        self.assertEqual(result['position'],b)
        v.SetScannerPosition.assert_called_once_with({'x':2e-6,'y':2e-6})

    def test_confirm_expiry_changed_scan_or_current_position_blocks(self):
        for changed in ('confirm','expiry','scan','current'):
            with self.subTest(changed=changed):
                o,s,p,v=self.fixture(); prepared=o.xy.prepare(s,p,0)
                if changed=='expiry': o.xy.prepared['expires']=0
                if changed=='scan': s={**s,'id':'scan2'}
                if changed=='current': v.GetScannerPosition.return_value={'x':.2e-6,'y':0.}
                with self.assertRaises(SafetyError): o.xy.execute(prepared['token'],s,changed!='confirm')
                v.SetScannerPosition.assert_not_called()

    def test_nonarrival_latches_and_verify_sends_no_move(self):
        o,s,p,v=self.fixture(); o.xy.timeout_s=.01
        v.SetScannerPosition.side_effect=lambda p:p  # accepted command is not arrival
        prepared=o.xy.prepare(s,p,0)
        with self.assertRaises(SafetyError): o.xy.execute(prepared['token'],s,True)
        self.assertTrue(o.xy.unconfirmed)
        with self.assertRaises(SafetyError): o.xy.prepare(s,p,0)
        o.xy.verify(s,True)
        self.assertFalse(o.xy.unconfirmed)
        self.assertEqual(v.SetScannerPosition.call_count,1)

    def test_command_timeout_blocks_retries_and_verification_until_return(self):
        o,s,p,v=self.fixture(); release=threading.Event()
        o.vista_read.timeout_s=.01
        o.xy.command_timeout_s=.01
        v.SetScannerPosition.side_effect=lambda p: release.wait()
        prepared=o.xy.prepare(s,p,0)
        try:
            with self.assertRaisesRegex(SafetyError, 'XY move command response'): o.xy.execute(prepared['token'],s,True)
            self.assertTrue(o.xy.unconfirmed)
            with self.assertRaises(SafetyError): o.xy.verify(s,True)
            self.assertEqual(v.SetScannerPosition.call_count,1)
        finally: release.set()

    def test_move_response_has_separate_budget_without_slowing_reads(self):
        o,s,p,v = self.fixture()
        o.vista_read.timeout_s = .05
        o.xy.command_timeout_s = .5
        def slow_move(position):
            time.sleep(.15)
            v.GetScannerPosition.return_value = dict(position)
        v.SetScannerPosition.side_effect = slow_move
        prepared = o.xy.prepare(s,p,0)
        self.assertEqual(o.xy.execute(prepared['token'],s,True)['phase'], 'done')
        self.assertFalse(o.xy.unconfirmed)
        self.assertEqual(o.vista_read.timeout_s, .05)
        v.SetScannerPosition.assert_called_once()

    def test_verify_rejects_active_operations_and_requires_explicit_request(self):
        for blocked in ('confirm', 'xy', 'acquiring', 'plan', 'stop'):
            with self.subTest(blocked=blocked):
                o,s,p,v = self.fixture()
                o.xy.unconfirmed = True
                if blocked == 'xy': o.xy.running = True
                if blocked == 'acquiring': o.acquiring = True
                if blocked == 'plan': o.plan.running = True
                if blocked == 'stop': o.stop_unconfirmed = True
                with self.assertRaises(SafetyError): o.xy.verify(s, blocked != 'confirm')
                self.assertTrue(o.xy.unconfirmed)
                v.GetScannerPosition.assert_not_called()
                v.SetScannerPosition.assert_not_called()

    def test_failed_verification_preserves_latch(self):
        for blocked in ('scanning', 'unknown', 'nonfinite', 'drift'):
            with self.subTest(blocked=blocked):
                o,s,p,v = self.fixture()
                o.xy.unconfirmed = True
                if blocked == 'scanning': v.IsScannerScanning.return_value = True
                if blocked == 'unknown': v.IsScannerScanning.return_value = None
                if blocked == 'nonfinite': v.GetScannerPosition.return_value = {'x':float('nan'),'y':0.}
                if blocked == 'drift':
                    v.GetScannerPosition.side_effect = [{'x':0.,'y':0.}, {'x':.1e-6,'y':0.}]
                with self.assertRaises(SafetyError): o.xy.verify(s, True)
                self.assertTrue(o.xy.unconfirmed)
                v.SetScannerPosition.assert_not_called()


if __name__=='__main__': unittest.main()
