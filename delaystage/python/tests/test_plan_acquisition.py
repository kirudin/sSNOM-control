import json
import math
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

import test_xy_motion as xy_fixtures
from test_measurement_safety import FakeController
from measurement_safety import SafetyError, validate_plan


class PlanTests(unittest.TestCase):
    def fixture(self):
        o, scan, _, vs = xy_fixtures.XYTests().fixture()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        o.get_line_scan = Mock(return_value=scan)
        context = {'save_dir': tmp.name, 'base': 'test', 'recent_filename': 'test.txt'}
        o._get_save_context_unlocked = Mock(return_value=context)
        o._read_channels_once = Mock(return_value=({'R': 1}, {'R': True}, {}))
        app = Mock(); app.lock = threading.RLock()
        controller = FakeController()
        app._require_connection.return_value = (controller, None)
        app.last_motion = {}
        app._read_motion_snapshot.return_value = {'ini_pos':1000,'fin_pos':1020,'vel':100,'acc':10}
        app._motion_snapshot_is_valid.return_value = True
        o._read_mvi_position_snapshot = Mock(return_value={})
        payload = {'confirm':True, 'request_id':'request-1', 'scan_id':scan['id'], 'channels':['R'],
                   'shapes':[{'type':'line','a':{'u':.45,'v':.5},'b':{'u':.55,'v':.5},'count':3}],
                   'settings':{'a':1000,'b':1020,'start':1000,'end':1020,'points':3,'velocity':100,'accel':10}}
        calls = []
        def acquire(app, p, **kw):
            self.assertTrue(o.plan.running)
            self.assertFalse(o.xy.running)
            calls.append(kw['spatial_position'])
            self.assertLess(abs(calls[-1]['x_um']-p['settings']['plan_x_um']),1e-8)
            return {'saved':{'filename':f'spectrum{len(calls)}.txt'}, 'rows':[], 'settings':p['settings'], 'channels':['R']}
        o.acquire_spectrum = Mock(side_effect=acquire)
        return o, scan, vs, app, payload, calls

    def test_order_arrival_then_acquire_and_manifest(self):
        o, scan, vs, app, p, calls = self.fixture()
        result = o.plan.run(app,p)
        self.assertEqual(result['phase'],'done',result)
        self.assertEqual(result['completed'],3)
        expected=validate_plan(scan,p)['positions']
        for actual,target in zip(calls,expected):
            for axis in ('x_um','y_um'): self.assertAlmostEqual(actual[axis],target[axis])
        self.assertEqual(vs.SetScannerPosition.call_count,3)
        record=json.loads(Path(result['manifest_path']).read_text())
        source=Path(o._get_save_context_unlocked.return_value['save_dir'])
        self.assertEqual(Path(result['output_dir']).parent,source)
        self.assertEqual(Path(result['manifest_path']),Path(result['output_dir'])/'plan.json')
        self.assertEqual(record['source']['save_dir'],str(source))
        for call in o.acquire_spectrum.call_args_list:
            self.assertEqual(call.kwargs['fixed_save_context']['save_dir'],result['output_dir'])
        self.assertEqual(len(record['measurements']),3)
        self.assertFalse(record['status']['running'])
        self.assertEqual([r['index'] for r in o.plan.snapshot(after=1)['results']],[2,3])
        self.assertEqual(result['request_id'],'request-1')

    def test_repeated_runs_get_separate_folders_and_keep_existing_files(self):
        o,s,v,a,p,calls=self.fixture()
        root=Path(o._get_save_context_unlocked.return_value['save_dir'])
        existing=root/'test_delaylim_spectrum0001.txt'
        existing.write_text('existing spectrum')
        first=o.plan.run(a,p)
        first_record=Path(first['manifest_path']).read_bytes()
        second=o.plan.run(a,p)
        self.assertEqual(first['phase'],'done')
        self.assertEqual(second['phase'],'done')
        self.assertNotEqual(first['output_dir'],second['output_dir'])
        self.assertEqual(Path(first['manifest_path']).read_bytes(),first_record)
        self.assertEqual(existing.read_text(),'existing spectrum')
        self.assertFalse(o.xy.unconfirmed)
        self.assertFalse(o.plan.running)
        self.assertTrue(o.safety_status()['allowed'])

    def test_open_data_folder_uses_server_paths_without_motion(self):
        o,s,v,a,p,calls=self.fixture()
        root=Path(o._get_save_context_unlocked.return_value['save_dir'])
        folder=root/'plan-output'; folder.mkdir()
        o.plan.status['output_dir']=str(folder)
        o.xy.unconfirmed=True
        with patch('api_server.os.startfile') as launch:
            self.assertEqual(o.open_data_folder('current')['path'],str(root.resolve()))
            launch.assert_called_with(str(root.resolve()),'explore')
            o.plan.running=True
            o._get_save_context_unlocked.reset_mock()
            self.assertEqual(o.open_data_folder('plan')['path'],str(folder.resolve()))
            launch.assert_called_with(str(folder.resolve()),'explore')
            o._get_save_context_unlocked.assert_not_called()
            with self.assertRaises(SafetyError): o.open_data_folder('current')
            with self.assertRaises(ValueError): o.open_data_folder('../other')
            self.assertEqual(launch.call_count,2)
        v.SetScannerPosition.assert_not_called()
        self.assertTrue(o.xy.unconfirmed)

    def test_open_folder_without_plan_falls_back_but_missing_plan_is_error(self):
        o,s,v,a,p,calls=self.fixture()
        root=Path(o._get_save_context_unlocked.return_value['save_dir'])
        with patch('api_server.os.startfile') as launch:
            self.assertEqual(o.open_data_folder('plan')['path'],str(root.resolve()))
            o.plan.status['output_dir']=str(root/'missing')
            with self.assertRaises(ValueError): o.open_data_folder('plan')
            launch.assert_called_once()

    def test_existing_plan_folder_is_never_reused(self):
        o,s,v,a,p,calls=self.fixture()
        root=Path(o._get_save_context_unlocked.return_value['save_dir'])
        folder=root/'test_plan-123'
        folder.mkdir()
        manifest=folder/'plan.json'; manifest.write_text('existing record')
        with patch('plan_acquisition.time.time_ns',return_value=123):
            result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        self.assertEqual(manifest.read_text(),'existing record')
        v.SetScannerPosition.assert_not_called()

    def test_source_folder_change_still_stops_sequence(self):
        o,s,v,a,p,calls=self.fixture()
        original=o.acquire_spectrum.side_effect
        def change_source(*args,**kw):
            result=original(*args,**kw)
            o._get_save_context_unlocked.return_value={**o._get_save_context_unlocked.return_value,'save_dir':'other-folder'}
            return result
        o.acquire_spectrum.side_effect=change_source
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        self.assertEqual(v.SetScannerPosition.call_count,1)
        self.assertTrue(Path(result['manifest_path']).exists())

    def test_grid_serpentine_order(self):
        o,s,v,a,p,calls=self.fixture()
        p['shapes']=[{'type':'grid','a':{'u':.45,'v':.45},'b':{'u':.55,'v':.55},'nx':3,'ny':2}]
        result=o.plan.run(a,p)
        self.assertEqual(result['completed'],6,result)
        for actual,target in zip(calls,validate_plan(s,p)['positions']):
            for axis in ('x_um','y_um'): self.assertAlmostEqual(actual[axis],target[axis])

    def test_plan_can_enter_from_outside_then_complete_all_points(self):
        o,s,v,a,p,calls=self.fixture()
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done',result)
        self.assertEqual(result['completed'],3)
        record=json.loads(Path(result['manifest_path']).read_text())
        self.assertTrue(record['entry_from_outside'])
        self.assertEqual(record['initial_position'],{'x_um':20.,'y_um':0.})
        self.assertFalse(o.xy.unconfirmed)

    def test_rotated_plan_completes_without_axis_aligned_envelope_check(self):
        o,s,v,a,p,calls=self.fixture()
        s['geometry'].update(y_range_um=2.,angle_deg=45.)
        v.GetScanParameter_Angle.return_value=math.radians(45.)
        p['shapes']=[{'type':'line','a':{'u':.1,'v':.5},'b':{'u':.9,'v':.5},'count':2}]
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done',result)
        self.assertEqual(result['completed'],2)
        self.assertEqual(v.SetScannerPosition.call_count,2)
        self.assertEqual(len(calls),2)

    def test_entry_still_rejects_plan_points_outside_image(self):
        o,s,v,a,p,calls=self.fixture()
        v.GetScannerPosition.return_value={'x':20e-6,'y':0.}
        p['shapes']=[{'type':'point','a':{'u':1.1,'v':.5}}]
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        v.SetScannerPosition.assert_not_called()
        o.acquire_spectrum.assert_not_called()

    def test_scanning_unknown_or_stage_alarm_never_moves(self):
        for state in (True,None,'alarm'):
            o,s,v,a,p,calls=self.fixture()
            if state=='alarm': a._require_connection.return_value[0].safe_read_status=lambda _:17
            else: v.IsScannerScanning.return_value=state
            result=o.plan.run(a,p)
            self.assertEqual(result['phase'],'error')
            v.SetScannerPosition.assert_not_called()
            o.acquire_spectrum.assert_not_called()

    def test_stop_between_points_is_not_reset(self):
        o,s,v,a,p,calls=self.fixture()
        original=o.acquire_spectrum.side_effect
        def stop(*args,**kw):
            result=original(*args,**kw); o.request_stop(); return result
        o.acquire_spectrum.side_effect=stop
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'stopped',result)
        self.assertEqual(len(calls),1)
        self.assertEqual(v.SetScannerPosition.call_count,1)
        self.assertTrue(o.stop_requested)

    def test_stop_during_prepare_does_not_move(self):
        o,s,v,a,p,calls=self.fixture()
        original=o.xy.prepare
        def stop(*args):
            o.request_stop(); return original(*args)
        o.xy.prepare=stop
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'stopped')
        v.SetScannerPosition.assert_not_called()

    def test_scan_starts_after_move_blocks_acquire(self):
        o,s,v,a,p,calls=self.fixture()
        original=o.xy.execute
        def start_scan(*args):
            result=original(*args); v.IsScannerScanning.return_value=True; return result
        o.xy.execute=start_scan
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        self.assertEqual(v.SetScannerPosition.call_count,1)
        o.acquire_spectrum.assert_not_called()

    def test_unconfirmed_arrival_never_acquires(self):
        o,s,v,a,p,calls=self.fixture()
        o.xy.timeout_s=.01
        v.SetScannerPosition.side_effect=lambda target:None
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        self.assertTrue(o.xy.unconfirmed)
        o.acquire_spectrum.assert_not_called()

    def test_partial_spectrum_or_changed_scan_stops_sequence(self):
        for fault in ('partial','scan'):
            o,s,v,a,p,calls=self.fixture()
            original=o.acquire_spectrum.side_effect
            def fail(*args,**kw):
                result=original(*args,**kw)
                if fault=='partial': result.update(incomplete=True,error='readout failure')
                else: o.get_line_scan.return_value={**s,'id':'changed'}
                return result
            o.acquire_spectrum.side_effect=fail
            result=o.plan.run(a,p)
            self.assertEqual(result['phase'],'error',result)
            self.assertEqual(len(calls),1)
            self.assertEqual(v.SetScannerPosition.call_count,1)
            self.assertEqual(len(json.loads(Path(result['manifest_path']).read_text())['measurements']),1)

    def test_sample_shortfall_continues_all_points_and_records_counts(self):
        o,s,v,a,p,calls=self.fixture()
        original=o.acquire_spectrum.side_effect
        def shortfall(*args,**kw):
            result=original(*args,**kw)
            result.update(incomplete=False, sampling_shortfall=True, requested_points=240, actual_points=100,
                          warning='Collected 100 of 240 requested points; sweep completed.')
            return result
        o.acquire_spectrum.side_effect=shortfall
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done',result)
        self.assertEqual(result['completed'],3)
        self.assertEqual(result['warning_count'],3)
        self.assertEqual(v.SetScannerPosition.call_count,3)
        record=json.loads(Path(result['manifest_path']).read_text())
        for item in record['measurements']:
            self.assertEqual(item['requested_points'],240)
            self.assertEqual(item['actual_points'],100)
            self.assertTrue(item['sampling_shortfall'])
            self.assertFalse(item['incomplete'])

    def test_shortfall_does_not_override_actual_stop_or_error(self):
        for fault in ({'stopped':True},{'incomplete':True},{'error':'MVI failed'}):
            o,s,v,a,p,calls=self.fixture()
            original=o.acquire_spectrum.side_effect
            def fail(*args,**kw):
                result=original(*args,**kw)
                result.update(sampling_shortfall=True,requested_points=240,actual_points=100,**fault)
                return result
            o.acquire_spectrum.side_effect=fail
            result=o.plan.run(a,p)
            self.assertNotEqual(result['phase'],'done')
            self.assertEqual(v.SetScannerPosition.call_count,1)

    def test_image_corner_to_corner_plan_is_allowed(self):
        o,s,v,a,p,calls=self.fixture()
        p['shapes']=[{'type':'line','a':{'u':0,'v':0},'b':{'u':1,'v':1},'count':2}]
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done',result)
        self.assertEqual(v.SetScannerPosition.call_count,2)

    def test_outside_target_or_save_failure_blocks_before_move(self):
        for fault in ('target','save'):
            o,s,v,a,p,calls=self.fixture()
            if fault=='target': p['shapes']=[{'type':'line','a':{'u':0,'v':0},'b':{'u':1.1,'v':1},'count':2}]
            else: o._get_save_context_unlocked.return_value['save_dir']+='\\missing'
            result=o.plan.run(a,p)
            self.assertEqual(result['phase'],'error')
            v.SetScannerPosition.assert_not_called()

    def test_existing_acquisition_saves_plan_metadata_and_does_not_clear_stop(self):
        from api_server import SpectrumAddonState
        o,s,v,a,p,calls=self.fixture()
        o.acquire_spectrum=SpectrumAddonState.acquire_spectrum.__get__(o)
        # One position uses the real sweep and save code against fake SDK/serial devices.
        p['shapes']=p['shapes'][:1]; p['shapes'][0]={'type':'point','a':{'u':.5,'v':.5}}
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done',result)
        path=Path(result['results'][0]['acquisition']['saved']['path'])
        self.assertEqual(path.parent,Path(result['manifest_path']).parent)
        record=json.loads(Path(result['manifest_path']).read_text())
        self.assertEqual(record['measurements'][0]['spectrum_file'],path.name)
        self.assertEqual((path.parent/record['measurements'][0]['spectrum_file']).read_bytes(),path.read_bytes())
        text=path.read_text()
        self.assertIn(';Plan point : 1',text)
        self.assertIn(';Plan ID : plan-',text)
        self.assertIn(';MVI Position Source : Plan calibrated XY readback',text)
        o.plan.running=True; o.request_stop()
        with self.assertRaises(SafetyError): o.acquire_spectrum(a,p)
        self.assertTrue(o.stop_requested)

    def test_single_spectrum_still_saves_in_original_mvi_folder(self):
        o,s,v,a,p,calls=self.fixture()
        root=Path(o._get_save_context_unlocked.return_value['save_dir'])
        result=o.save_spectrum({'channels':['R'],'settings':{},'rows':[{'delay_ps':0,'position_um':1000,'values':{'R':1},'valid':{'R':True}}]})
        self.assertEqual(Path(result['path']).parent,root)
        self.assertEqual(result['filename'],'test_delaylim_spectrum0001.txt')


if __name__ == '__main__': unittest.main()
