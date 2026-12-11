import json
from pathlib import Path
import sys
import tempfile
import tracemalloc
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from plan_acquisition import PlanRecord


class PlanRecordTests(unittest.TestCase):
    def test_large_job_journal_is_immediate_and_final_manifest_is_complete(self):
        with tempfile.TemporaryDirectory() as directory:
            record=PlanRecord(Path(directory)/'plan.json',{'schema_version':3,'positions':[]},65536)
            record.persist({'completed':0,'running':True})
            initial=record.manifest.read_bytes()
            record.append({'index':1,'spectrum_file':'point001_repeat001.txt'})
            record.persist({'completed':1,'running':True})
            self.assertEqual(record.manifest.read_bytes(),initial)
            self.assertEqual(json.loads(record.progress.read_text())['completed'],1)
            self.assertEqual(json.loads(record.journal.read_text())['index'],1)
            self.assertNotIn('measurements',record.document)
            record.persist({'completed':1,'running':False},final=True)
            saved=json.loads(record.manifest.read_text())
            self.assertEqual(saved['measurements'][0]['index'],1)
            self.assertEqual(saved['measurement_records'],1)
            self.assertFalse(saved['status']['running'])

    def test_65536_record_snapshot_streams_without_all_history_in_memory(self):
        with tempfile.TemporaryDirectory() as directory:
            record=PlanRecord(Path(directory)/'plan.json',{'schema_version':3,'positions':[]},65536)
            with record.journal.open('w',encoding='utf-8') as stream:
                for index in range(65536):
                    stream.write(json.dumps({'index':index+1,'note':'x'*256})+'\n')
            record.count=65536
            tracemalloc.start()
            try:
                record.persist({'completed':65536,'running':False},final=True)
                _,peak=tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
            self.assertLess(peak,4*1024*1024)
            data=json.loads(record.manifest.read_text())
            self.assertEqual(len(data['measurements']),65536)
            self.assertEqual(data['measurements'][-1]['index'],65536)

    def test_incomplete_journal_or_failed_snapshot_preserves_previous_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            record=PlanRecord(Path(directory)/'plan.json',{},300)
            record.persist({'completed':0})
            original=record.manifest.read_bytes()
            record.append({'index':1})
            with patch.object(record,'_write_snapshot',side_effect=OSError('disk error')):
                with self.assertRaises(OSError): record.persist({'completed':1},final=True)
            self.assertEqual(record.manifest.read_bytes(),original)
            self.assertEqual(json.loads(record.journal.read_text())['index'],1)
            with record.journal.open('a',encoding='utf-8') as stream: stream.write('{"index":')
            with self.assertRaises(OSError): record.persist({'completed':1},final=True)
            self.assertEqual(record.manifest.read_bytes(),original)


if __name__ == '__main__': unittest.main()
