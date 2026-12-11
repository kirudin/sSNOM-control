import copy
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
import http.client
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import api_server as api
from measurement_safety import BoundedRead, ScanInterlock, SafetyError, validate_plan, stage_status_safe


class GuardTests(unittest.TestCase):
    def test_large_grid_and_line_limits_include_every_serpentine_position(self):
        scan={'id':'dense','geometry':{'x_center_um':0.,'y_center_um':0.,'x_range_um':8.,'y_range_um':4.,'angle_deg':0.}}
        grid={'type':'grid','a':{'u':0.,'v':0.},'b':{'u':1.,'v':1.},'nx':256,'ny':256}
        payload={'scan_id':'dense','shapes':[grid]}
        result=validate_plan(scan,payload)
        self.assertEqual(result['point_count'],65536)
        self.assertEqual(result['positions'][0],{'x_um':-4.,'y_um':2.})
        self.assertEqual(result['positions'][255],{'x_um':4.,'y_um':2.})
        self.assertEqual(result['positions'][256]['x_um'],4.)
        self.assertEqual(result['positions'][-1],{'x_um':-4.,'y_um':-2.})
        line={'type':'line','a':grid['a'],'b':grid['b'],'count':500}
        self.assertEqual(validate_plan(scan,{**payload,'shapes':[line]})['point_count'],500)
        for shapes in ([{**line,'count':501}],[{**grid,'nx':257}], [grid,{'type':'point','a':grid['a']}]):
            with self.assertRaises(SafetyError): validate_plan(scan,{**payload,'shapes':shapes})

    def test_scan_true_unknown_error_block(self):
        for reader in (lambda: True, lambda: None, lambda: 0, Mock(side_effect=RuntimeError('offline'))):
            with self.subTest(reader=reader):
                gate = ScanInterlock(reader)
                with self.assertRaises(SafetyError):
                    gate.require_idle(force=True)

    def test_idle_is_fresh_and_stale_snapshot_blocks(self):
        gate = ScanInterlock(lambda: False, max_age_s=.01)
        gate.require_idle(force=True)
        self.assertTrue(gate.snapshot()['allowed'])
        time.sleep(.02)
        self.assertFalse(gate.snapshot()['allowed'])

    def test_timeout_late_safe_response_is_not_published(self):
        release = threading.Event()
        calls = []
        def reader():
            calls.append(1); release.wait(); return False
        gate = ScanInterlock(reader, timeout_s=.01)
        self.assertFalse(gate.check(True)['allowed'])
        self.assertFalse(gate.check(True)['allowed'])
        self.assertEqual(len(calls), 1)
        release.set(); time.sleep(.02)
        self.assertFalse(gate.snapshot()['allowed'])
        gate.require_idle(force=True)

    def test_bounded_sdk_read_times_out_without_more_workers(self):
        release = threading.Event()
        read = BoundedRead(.01)
        with self.assertRaises(SafetyError): read.call(lambda: release.wait())
        second = Mock()
        with self.assertRaises(SafetyError): read.call(second)
        second.assert_not_called(); release.set()

    def test_bad_stage_status(self):
        ctrl = FakeController()
        for status in (None, 0, 3, 17, 33, 9):
            with self.subTest(status=status), self.assertRaises(SafetyError):
                stage_status_safe(ctrl, status, require_idle=True)
        stage_status_safe(ctrl, 5, require_idle=True)

    def test_rotated_plan_limits_and_identity(self):
        scan = {'id':'a', 'geometry': {'x_center_um': 10., 'y_center_um': 20., 'x_range_um': 8., 'y_range_um':4., 'angle_deg':90.}}
        plan = {'scan_id':'a', 'shapes':[{'type':'grid','a':{'u':0.,'v':0.},'b':{'u':1.,'v':1.},'nx':3,'ny':2}]}
        result = validate_plan(scan, plan, {'x_min':8.,'x_max':12.,'y_min':16.,'y_max':24.})
        self.assertEqual(result['point_count'], 6)
        self.assertAlmostEqual(result['positions'][0]['x_um'], 8.)
        self.assertAlmostEqual(result['positions'][0]['y_um'], 16.)
        self.assertFalse(validate_plan(scan, plan)['limits_verified'])
        for bad in ({**plan,'scan_id':'b'}, {**plan,'shapes':[]}, {**plan,'shapes':[{'type':'point','a':{'u':float('nan'),'v':.5}}]}):
            with self.assertRaises(SafetyError): validate_plan(scan, bad)
        with self.assertRaises(SafetyError): validate_plan(scan, plan, {'x_min':9.,'x_max':12.,'y_min':16.,'y_max':24.})


class FakeController:
    def __init__(self):
        self.pos = 1000; self.target = 1020; self.moving = False
        self.moves = 0; self.stops = 0; self.configs = 0
        self.failure = False
    decode_status_bits = api.LimotionController.decode_status_bits
    is_moving_status = api.LimotionController.is_moving_status
    def validate_motion_raw(self, *args): pass
    def configure_motion_raw(self, ser, **kw): self.target = kw['fin_pos']; self.configs += 1
    def read_pos(self, ser): return self.pos
    def safe_read_pos(self, ser):
        if self.moving:
            self.pos = min(self.target, self.pos + 10)
            self.moving = self.pos != self.target
        return self.pos
    def safe_read_status(self, ser): return 9 if self.moving else 5
    def move_to_fin(self, ser): self.moves += 1; self.moving = True
    def move_to_ini(self, ser): self.move_to_fin(ser)
    def stop(self, ser):
        self.stops += 1
        if self.failure: raise RuntimeError('stop transport failed')
        self.moving = False


class AcquisitionTests(unittest.TestCase):
    def fixture(self, scan=False):
        state = api.SpectrumAddonState(); state.connected = True
        state.vistascan = Mock()
        state.vistascan.IsScannerScanning.return_value = scan
        state.vistascan.ReadChannel.return_value = 1.
        state._get_save_context_unlocked = Mock(return_value={'base':'test'})
        state._read_mvi_position_snapshot = Mock(return_value={})
        state.save_spectrum = Mock(return_value={'filename':'test.txt'})
        ctrl = FakeController()
        app = Mock(); app.lock = threading.RLock(); app.last_motion = {}
        app._require_connection.return_value = (ctrl, None)
        app._read_motion_snapshot.return_value = {'ini_pos':1000,'fin_pos':1020,'vel':100,'acc':10}
        app._motion_snapshot_is_valid.return_value = True
        app.is_connected.return_value = True
        payload = {'channels':['R'], 'settings':{'a':1000,'b':1020,'start':1000,'end':1020,'points':3,'velocity':100,'accel':10}}
        return state, ctrl, app, payload

    def test_scanning_rejected_before_any_stage_access(self):
        s,c,a,p = self.fixture(True)
        with self.assertRaises(SafetyError): s.acquire_spectrum(a,p)
        a._require_connection.assert_not_called(); self.assertFalse(s.acquiring)

    def test_success_reaches_target_and_saves(self):
        s,c,a,p = self.fixture()
        result = s.acquire_spectrum(a,p)
        self.assertEqual(result['actual_points'],3)
        self.assertFalse(result['incomplete']); self.assertFalse(c.moving); self.assertFalse(s.acquiring)
        self.assertEqual(c.moves,1)

    def test_new_scan_mid_sweep_stops_and_preserves_partial(self):
        s,c,a,p = self.fixture()
        s.scan_interlock.max_age_s = 0
        s.vistascan.IsScannerScanning.side_effect = lambda: c.moves > 0
        result = s.acquire_spectrum(a,p)
        self.assertTrue(result['incomplete']); self.assertTrue(result['stopped'])
        self.assertEqual(result['actual_points'],1); self.assertGreater(c.stops,0)
        self.assertFalse(c.moving); self.assertFalse(s.stop_unconfirmed)
        self.assertTrue(s.save_spectrum.call_args.args[0]['settings']['incomplete'])

    def test_completed_sweep_with_fewer_samples_is_warning_not_failure(self):
        s,c,a,p = self.fixture()
        p['settings']['points'] = 240
        result = s.acquire_spectrum(a,p)
        self.assertLess(result['actual_points'],240)
        self.assertGreater(result['actual_points'],0)
        self.assertFalse(result['stopped'])
        self.assertFalse(result['incomplete'])
        self.assertTrue(result['sampling_shortfall'])
        self.assertIn('240 requested points',result['warning'])
        self.assertEqual(len(result['rows']),result['actual_points'])
        self.assertFalse(c.moving)
        self.assertTrue(s.save_spectrum.call_args.args[0]['settings']['sampling_shortfall'])

    def test_sampling_capacity_measures_cycle_without_changing_request(self):
        s,c,a,p = self.fixture()
        p['settings'].update(b=1200,end=1200,points=240)
        result = s.acquire_spectrum(a,p)
        estimate = s.acquisition_status()['sampling_estimate']
        self.assertFalse(result['incomplete'])
        self.assertEqual(result['requested_points'],240)
        self.assertEqual(estimate['channels'],['R'])
        self.assertGreaterEqual(estimate['sample_count'],5)
        self.assertGreater(estimate['cycle_s'],0)
        self.assertEqual(estimate['basis'],'capture_cycle_p90')

    def test_failed_stop_latches_and_does_not_restore(self):
        s,c,a,p = self.fixture(); c.failure = True
        s.scan_interlock.max_age_s = 0
        s.vistascan.IsScannerScanning.side_effect = lambda: c.moves > 0
        result = s.acquire_spectrum(a,p)
        self.assertTrue(result['stop_unconfirmed']); self.assertEqual(c.configs,1)
        with self.assertRaises(SafetyError): s.acquire_spectrum(a,p)

    def test_partial_fallback_when_primary_save_fails(self):
        s,c,a,p = self.fixture(); s.scan_interlock.max_age_s = 0
        s.vistascan.IsScannerScanning.side_effect = lambda: c.moves > 0
        s.save_spectrum.side_effect = RuntimeError('disk unavailable')
        with tempfile.TemporaryDirectory() as tmp, patch.dict(api.os.environ, {'LOCALAPPDATA':tmp}):
            result = s.acquire_spectrum(a,p)
            record = json.loads(Path(result['recovery_path']).read_text(encoding='utf-8'))
            self.assertTrue(record['settings']['incomplete']); self.assertEqual(len(record['rows']),1)

    def test_position_mismatch_is_not_motion_completion(self):
        s,c,a,p = self.fixture()
        result = s._wait_motion_publish(c,None,'preparing',.001,.01,target=1020)
        self.assertTrue(result['timeout'])

    def test_stop_command_waits_for_confirmation(self):
        s,c,a,p = self.fixture(); c.moving = True
        c.safe_read_status = lambda _: 9
        with self.assertRaises(SafetyError): s._stop_delay_confirmed(c,None,timeout_s=.01)
        self.assertTrue(s.stop_unconfirmed)


class HttpGuardTests(unittest.TestCase):
    def test_busy_commands_are_rejected_not_queued_and_stop_is_available(self):
        app, spectrum = Mock(), Mock()
        spectrum.stop_unconfirmed = False
        spectrum.xy.unconfirmed = False
        spectrum.acquiring = True
        spectrum.request_stop.return_value = {'acquiring':True,'stop_requested':True}
        with patch.object(api,'APP',app), patch.object(api,'SPECTRUM',spectrum):
            server = api.ThreadingHTTPServer(('127.0.0.1',0),api.ApiHandler)
            thread = threading.Thread(target=server.serve_forever,daemon=True); thread.start()
            api.COMMAND_LOCK.acquire()
            owns_lock = True
            def post(route, body):
                conn = http.client.HTTPConnection(*server.server_address, timeout=2)
                try:
                    conn.request('POST',route,json.dumps(body),{'Content-Type':'application/json'})
                    response = conn.getresponse(); data = json.loads(response.read())
                    return response.status,data
                finally: conn.close()
            try:
                for route in ('/move','/set_params','/spectrum/acquire','/spectrum/plan_acquire','/spectrum/disconnect','/home'):
                    status,data = post(route,{})
                    self.assertEqual(status,409); self.assertIn('not queued',data['error'])
                self.assertEqual(post('/stop',{})[0],200)
                self.assertEqual(post('/spectrum/stop_acquire',{})[0],200)
                app.move_target.assert_not_called(); spectrum.acquire_spectrum.assert_not_called()
                api.COMMAND_LOCK.release()
                owns_lock = False
                spectrum.acquiring = False
                app.move_target.side_effect = SafetyError('fixture rejection')
                self.assertEqual(post('/move',{'target':'a'})[0],409)
                # HTTP bytes may arrive before the handler's finally block runs.
                deadline = time.monotonic() + 1
                while api.COMMAND_LOCK.locked() and time.monotonic() < deadline:
                    time.sleep(.001)
                self.assertFalse(api.COMMAND_LOCK.locked())
            finally:
                if owns_lock: api.COMMAND_LOCK.release()
                server.shutdown(); server.server_close(); thread.join()


if __name__ == '__main__': unittest.main()
