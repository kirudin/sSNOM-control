import base64
import http.client
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch

import test_measurement_safety as safety_fixtures
import test_plan_acquisition as plan_fixtures
api = safety_fixtures.api


class RecoveryTests(unittest.TestCase):
    def test_closed_http_client_does_not_cancel_server_job_or_discard_result(self):
        owner = api.SpectrumAddonState()
        started, release = threading.Event(), threading.Event()
        expected = {'rows': [], 'saved': {'filename': 'mock.txt'}}
        def acquire(*args):
            started.set()
            if not release.wait(2): raise RuntimeError('fixture timeout')
            return expected
        owner.acquire_spectrum = Mock(side_effect=acquire)
        with patch.object(api, 'SPECTRUM', owner):
            server = api.ThreadingHTTPServer(('127.0.0.1', 0), api.ApiHandler)
            server.handle_error = Mock()  # Closed clients may cause a harmless BrokenPipe on reply.
            thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
            connection = http.client.HTTPConnection(*server.server_address, timeout=2)
            try:
                connection.request('POST', '/spectrum/acquire', '{}')
                self.assertTrue(started.wait(1))
                connection.close()
                self.assertTrue(owner.acquisition_status()['single_job']['running'])
                self.assertFalse(owner.stop_requested)
                release.set()
                deadline = time.monotonic() + 2
                while (owner.single_job['running'] or api.COMMAND_LOCK.locked()) and time.monotonic() < deadline:
                    time.sleep(.005)
                self.assertFalse(owner.single_job['running'])
                self.assertFalse(api.COMMAND_LOCK.locked())
                self.assertFalse(owner.stop_requested)
                self.assertEqual(owner.recovery_snapshot(owner.recovery_job['id'])['context']['result'], expected)
                owner.acquire_spectrum.assert_called_once()
            finally:
                release.set(); connection.close()
                server.shutdown(); server.server_close(); thread.join()

    def test_single_retains_result_and_error_without_reading_hardware_on_recovery(self):
        fixture = safety_fixtures.AcquisitionTests()
        owner, controller, app, payload = fixture.fixture()
        result = owner.run_single(app, payload)
        key = owner.recovery_job['id']
        owner.vistascan.reset_mock()
        app.reset_mock()
        snapshot = owner.acquisition_status()
        self.assertFalse(snapshot['single_job']['running'])
        self.assertNotIn('result', snapshot['single_job'])
        self.assertEqual(owner.recovery_snapshot(key)['context']['result'], result)
        owner.vistascan.assert_not_called()
        self.assertEqual(owner.vistascan.mock_calls, [])
        self.assertEqual(app.mock_calls, [])
        with self.assertRaises(ValueError): owner.recovery_snapshot('wrong-job')
        owner.acquire_spectrum = Mock(side_effect=RuntimeError('fixture failure'))
        with self.assertRaises(RuntimeError): owner.run_single(app, payload)
        self.assertNotEqual(owner.recovery_job['id'], key)
        self.assertFalse(owner.single_job['running'])
        self.assertEqual(owner.single_job['error'], 'fixture failure')

    def test_plan_pins_definition_and_one_raster_before_first_measurement(self):
        fixture = plan_fixtures.PlanTests()
        self.addCleanup(fixture.doCleanups)
        owner, scan, vs, app, payload, calls = fixture.fixture()
        scan.update(width=2, height=2, channels=[{'label':'Topography FWD','scale':1,'offset':0,'path':'private.int'}])
        original = owner.acquire_spectrum.side_effect
        captured = []
        def acquire(*args, **kwargs):
            captured.append(owner.recovery_snapshot(owner.recovery_job['id']))
            return original(*args, **kwargs)
        owner.acquire_spectrum.side_effect = acquire
        with patch('plan_acquisition.read_channel', return_value=b'\0'*16) as read:
            result = owner.plan.run(app, payload)
            read.assert_called_once_with(scan, 0)
        self.assertEqual(result['phase'], 'done', result)
        self.assertEqual(len(captured), 3)
        view = captured[0]['context']
        self.assertEqual(view['definition']['shapes'], payload['shapes'])
        self.assertNotIn('path', view['scan']['channels'][0])
        self.assertEqual(base64.b64decode(view['pixels_base64']), b'\0'*16)
        self.assertNotIn('recovery_context', owner.plan.snapshot())
        vs.reset_mock()
        owner.recovery_snapshot(owner.recovery_job['id'])
        self.assertEqual(vs.mock_calls, [])

    def test_get_recovery_and_stop_work_while_command_lock_held(self):
        owner = api.SpectrumAddonState()
        owner.connected = True
        owner.recovery_job = {'kind':'single','id':'job'}
        owner.single_job = {'id':'job','running':True,'result':None}
        owner.acquiring = True
        owner.vistascan = Mock()
        with patch.object(api, 'SPECTRUM', owner):
            server = api.ThreadingHTTPServer(('127.0.0.1', 0), api.ApiHandler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            api.COMMAND_LOCK.acquire()
            def request(method, path):
                connection = http.client.HTTPConnection(*server.server_address, timeout=2)
                try:
                    connection.request(method, path, '{}' if method == 'POST' else None)
                    response = connection.getresponse()
                    return response.status, json.loads(response.read())
                finally: connection.close()
            try:
                self.assertEqual(request('GET', '/spectrum/status?plan_after=0')[0], 200)
                self.assertEqual(request('GET', '/spectrum/recovery?id=job')[1]['context']['id'], 'job')
                self.assertEqual(request('POST', '/spectrum/acquire')[0], 409)
                self.assertEqual(request('POST', '/spectrum/connect')[0], 409)
                self.assertFalse(owner.stop_requested)
                self.assertEqual(request('POST', '/spectrum/stop_acquire')[0], 200)
                self.assertTrue(owner.stop_requested)
                self.assertEqual(owner.vistascan.mock_calls, [])
            finally:
                api.COMMAND_LOCK.release()
                server.shutdown(); server.server_close(); thread.join()


if __name__ == '__main__': unittest.main()
