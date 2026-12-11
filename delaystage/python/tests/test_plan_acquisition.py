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
from plan_acquisition import repeat_options, PlanRecord


class PlanTests(unittest.TestCase):
    def test_repeat_validation_rejects_invalid_or_excessive_counts(self):
        for repeat in (None, {}, {'mode':'wrong','count':1}, {'mode':'point','count':True},
                       {'mode':'point','count':0}, {'mode':'plan','count':101}, {'mode':'point','count':1.5}):
            with self.subTest(repeat=repeat), self.assertRaises(SafetyError):
                repeat_options({'repeat':repeat},3)
        with self.assertRaises(SafetyError): repeat_options({'repeat':{'mode':'plan','count':1}},65537)
        self.assertEqual(repeat_options({'repeat':{'mode':'plan','count':100}},65536)['count'],100)
        self.assertEqual(repeat_options({},3),{'mode':'point','count':1})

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

    def test_both_repeat_orders_save_every_raw_spectrum_and_mapping(self):
        for mode, order, moves in (
                ('point',[(1,1),(1,2),(2,1),(2,2),(3,1),(3,2)],3),
                ('plan',[(1,1),(2,1),(3,1),(1,2),(2,2),(3,2)],6)):
            with self.subTest(mode=mode):
                o,s,v,a,p,calls=self.fixture()
                p['repeat']={'mode':mode,'count':2}
                original=o.acquire_spectrum.side_effect
                def save_raw(*args,**kw):
                    result=original(*args,**kw)
                    result['rows']=[{'delay_ps':0,'position_um':1000,'values':{'R':len(calls)},'valid':{'R':True}}]
                    result['saved']=o.save_spectrum(result,save_context=kw['fixed_save_context'])
                    result.update(actual_points=1,requested_points=3,sampling_shortfall=True)
                    return result
                o.acquire_spectrum.side_effect=save_raw
                result=o.plan.run(a,p)
                self.assertEqual(result['phase'],'done',result)
                self.assertEqual(result['completed'],6)
                self.assertEqual(result['total'],6)
                self.assertEqual(result['progress_percent'],100)
                self.assertEqual(result['remaining_s'],0)
                self.assertGreater(result['elapsed_s'],0)
                self.assertEqual(v.SetScannerPosition.call_count,moves)
                record=json.loads(Path(result['manifest_path']).read_text())
                self.assertEqual(record['schema_version'],3)
                self.assertEqual(record['repeat'],p['repeat'])
                definition=json.loads((Path(result['output_dir'])/'plan-definition.json').read_text())
                self.assertEqual(definition['format'],'delaylim-plan')
                self.assertEqual(definition['repeat'],p['repeat'])
                self.assertEqual(definition['shapes'],p['shapes'])
                self.assertEqual(definition['scan']['geometry'],s['geometry'])
                entries=record['measurements']
                self.assertEqual([(e['point_index'],e['repeat_index']) for e in entries],order)
                self.assertEqual([e['index'] for e in entries],list(range(1,7)))
                for sequence,(entry,(point,repeat)) in enumerate(zip(entries,order),1):
                    self.assertEqual(entry['repeat_mode'],mode)
                    self.assertTrue(entry['started_at']); self.assertTrue(entry['finished_at'])
                    path=Path(result['output_dir'])/entry['spectrum_file']
                    self.assertEqual(path.name,f'point{point:03d}_repeat{repeat:03d}.txt')
                    text=path.read_text()
                    self.assertIn(f';Plan point : {point}',text)
                    self.assertIn(f';Plan repeat : {repeat}',text)
                    self.assertIn(f';Plan sequence : {sequence}',text)
                    self.assertEqual(entry['actual_points'],1)
                self.assertEqual(len(list(Path(result['output_dir']).glob('*.txt'))),6)

    def test_repeat_faults_stop_before_another_acquisition(self):
        for fault in ('stop','scan','drift','partial','save'):
            with self.subTest(fault=fault):
                o,s,v,a,p,calls=self.fixture()
                p['repeat']={'mode':'point','count':3}
                original=o.acquire_spectrum.side_effect
                def fail(*args,**kw):
                    result=original(*args,**kw)
                    if fault=='stop': o.request_stop()
                    if fault=='scan': v.IsScannerScanning.return_value=True
                    if fault=='drift': v.GetScannerPosition.return_value={'x':0.,'y':0.}
                    if fault=='partial': result['incomplete']=True
                    if fault=='save': result['saved']=None
                    return result
                o.acquire_spectrum.side_effect=fail
                result=o.plan.run(a,p)
                self.assertNotEqual(result['phase'],'done')
                self.assertIsNone(result['remaining_s'])
                self.assertEqual(len(calls),1)
                self.assertEqual(v.SetScannerPosition.call_count,1)
                record=json.loads(Path(result['manifest_path']).read_text())
                self.assertEqual(len(record['measurements']),1)

    def test_plan_spectrum_name_does_not_allow_overwrite_or_paths(self):
        o,s,v,a,p,calls=self.fixture()
        context={**o._get_save_context_unlocked(), 'plan_filename':'point001_repeat001.txt'}
        data={'channels':['R'],'settings':{},'rows':[{'delay_ps':0,'values':{'R':1}}]}
        first=o.save_spectrum(data,save_context=context)
        original=Path(first['path']).read_bytes()
        with self.assertRaises(FileExistsError): o.save_spectrum(data,save_context=context)
        self.assertEqual(Path(first['path']).read_bytes(),original)
        for name in ('../point001_repeat001.txt','other.txt'):
            with self.assertRaises(ValueError): o.save_spectrum(data,save_context={**context,'plan_filename':name})

    def test_invalid_repeat_blocks_before_movement_or_files(self):
        o,s,v,a,p,calls=self.fixture()
        p['repeat']={'mode':'point','count':0}
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'error')
        self.assertEqual(list(Path(o._get_save_context_unlocked()['save_dir']).iterdir()),[])
        v.SetScannerPosition.assert_not_called()
        o.acquire_spectrum.assert_not_called()

    def test_single_point_plan_repeat_does_not_issue_redundant_moves(self):
        o,s,v,a,p,calls=self.fixture()
        p['shapes']=[{'type':'point','a':{'u':.5,'v':.5}}]
        p['repeat']={'mode':'plan','count':3}
        result=o.plan.run(a,p)
        self.assertEqual(result['phase'],'done')
        self.assertEqual(result['completed'],3)
        v.SetScannerPosition.assert_called_once()
        self.assertEqual(len(calls),3)

    def test_full_grid_can_start_and_stop_without_losing_positions_or_unlocking_early(self):
        o,s,v,a,p,calls=self.fixture()
        p['shapes']=[{'type':'grid','a':{'u':0.,'v':0.},'b':{'u':1.,'v':1.},'nx':256,'ny':256}]
        original_acquire=o.acquire_spectrum.side_effect
        def stop_after_first(*args,**kw):
            result=original_acquire(*args,**kw); o.request_stop(); return result
        o.acquire_spectrum.side_effect=stop_after_first
        original_persist=PlanRecord.persist
        def checked_persist(record,status,final=False):
            if final:
                self.assertTrue(o.plan.running)
                self.assertFalse(status['running'])
            return original_persist(record,status,final=final)
        with patch.object(PlanRecord,'persist',new=checked_persist):
            result=o.plan.run(a,p)
        self.assertEqual(result['total'],65536)
        self.assertEqual(result['completed'],1)
        self.assertEqual(result['phase'],'stopped',result)
        self.assertEqual(v.SetScannerPosition.call_count,1)
        record=json.loads(Path(result['manifest_path']).read_text())
        self.assertEqual(len(record['positions']),65536)
        self.assertEqual(len(record['measurements']),1)
        self.assertEqual(record['measurements'][0]['point_index'],1)
        self.assertFalse(o.plan.running)

    def test_progress_snapshot_uses_clock_without_hardware_queries(self):
        o,s,v,a,p,calls=self.fixture()
        plan=o.plan
        plan.started=100.; plan.cycle_started=110.; plan.cycle_estimate=10.; plan.running=True
        plan.status.update(total=6,completed=1,phase='acquiring')
        with patch('plan_acquisition.time.monotonic',return_value=113.):
            progress=plan.snapshot()
        self.assertEqual(progress['elapsed_s'],13.)
        self.assertEqual(progress['remaining_s'],47.)
        self.assertAlmostEqual(progress['progress_percent'],100/6)
        self.assertEqual(progress['estimate_basis'],'observed')
        v.GetScannerPosition.assert_not_called()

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
