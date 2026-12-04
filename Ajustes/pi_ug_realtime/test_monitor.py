import unittest, tempfile, csv
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import monitor
from monitor import *

class SDKList(list):
    def Add(self, value): self.append(value)
    @property
    def Count(self): return len(self)

class TestCollection(unittest.TestCase):
    def test_collect_reads_and_drains_sdk_batches(self):
        point=SimpleNamespace(Name='ILS_UG1')
        def value(ts, state):
            return SimpleNamespace(Timestamp=SimpleNamespace(UtcSeconds=ts),
                                   Value=state, IsGood=True, PIPoint=point)
        point.CurrentValue=lambda: value(90, 'PARADO')
        first=SimpleNamespace(Action='Add', Value=value(110, 'GERANDO'))
        second=SimpleNamespace(Action='Update', Value=value(115, 'PARADO'))
        batches=iter([SDKList([first]*1000), SDKList([second])])
        # Requiring an argument reproduces the installed AF SDK's method signature.
        def get_update_events(max_events):
            self.assertEqual(max_events, 1000)
            return SimpleNamespace(Results=next(batches))
        pipe=SimpleNamespace(AddSignups=Mock(return_value=None),
                             GetUpdateEvents=Mock(side_effect=get_update_events), Dispose=Mock())
        server=SimpleNamespace(Connect=Mock())
        sdk_types=(lambda: {'TEST': server},
                   SimpleNamespace(FindPIPoint=lambda server, name: point),
                   lambda mode: pipe, SimpleNamespace(Snapshot='Snapshot'), SDKList)
        ticks=iter([100, 100])
        with tempfile.TemporaryDirectory() as directory:
            db=open_db(':memory:')
            self.addCleanup(db.close)
            output=Path(directory)/'hours.csv'
            with patch('monitor.sdk', return_value=sdk_types), \
                 patch('monitor.now', side_effect=lambda: next(ticks, 120)), \
                 patch('monitor.time.sleep', side_effect=KeyboardInterrupt), \
                 patch('builtins.print'):
                with self.assertRaises(KeyboardInterrupt):
                    monitor.collect(db, ['ILS_UG1'], 'TEST', 2, output)
            self.assertEqual(db.execute('SELECT ts,state FROM events ORDER BY ts').fetchall(),
                             [(100, 'PARADO'), (110, 'GERANDO'), (115, 'PARADO')])
            self.assertEqual(db.execute('SELECT started,covered_until FROM sessions').fetchone(),
                             (100, 120))
            with output.open(encoding='utf-8-sig', newline='') as stream:
                row=next(csv.DictReader(stream, delimiter=';'))
            self.assertEqual(float(row['horas_operacao']), round(5/3600, 6))
            self.assertEqual(float(row['horas_parada']), round(15/3600, 6))
        self.assertEqual(pipe.GetUpdateEvents.call_count, 2)
        pipe.Dispose.assert_called_once_with()

    def test_empty_updates(self):
        pipe=SimpleNamespace(GetUpdateEvents=Mock(return_value=SimpleNamespace(Results=SDKList())))
        self.assertEqual(list(read_updates(pipe)), [])
        pipe.GetUpdateEvents.assert_called_once_with(1000)

    def test_update_errors_are_not_ignored(self):
        pipe=SimpleNamespace(GetUpdateEvents=Mock(return_value=SimpleNamespace(
            Results=SDKList(), PIServerErrors=SimpleNamespace(Count=1))))
        with self.assertRaisesRegex(RuntimeError, 'PIServerErrors'):
            list(read_updates(pipe))

class TestMonitor(unittest.TestCase):
    def test_report(self):
        with tempfile.TemporaryDirectory() as d:
            db=open_db(':memory:'); db.execute('INSERT INTO sessions VALUES(1,0,3600)'); db.execute('INSERT INTO sessions VALUES(2,7200,10800)')
            add(db,1,'ILS_UG',0,'ACOPLADO','ACOPLADO'); add(db,1,'ILS_UG',1800,'PARADO','PARADO'); add(db,2,'ILS_UG',7200,'COMPENSADOR','COMPENSADOR')
            p=Path(d)/'out.csv'; report(db,p,['ILS_UG']);
            with p.open(encoding='utf-8-sig') as f: r=next(csv.DictReader(f,delimiter=';'))
            self.assertEqual([float(r[k]) for k in ['horas_operacao','horas_parada','horas_inconclusivas','horas_sem_monitoramento']],[1.5,.5,0,1])
    def test_compensador_site(self):
        self.assertEqual(category('COMPENSADOR','ILS_14.4 kV_UG1_STATUS_ESTADO'),'operacao')
        for tag in ['PLM_UG1','STO_UG2','JUP_UG1','ILSJUP_UG1']:
            self.assertEqual(category('COMPENSADOR',tag),'parada')
        self.assertEqual(category(normalize('COMPENSADOR',False),'ILS_UG1'),'inconclusivo')
    def test_compensador_report_other_site(self):
        with tempfile.TemporaryDirectory() as d:
            db=open_db(':memory:'); db.execute('INSERT INTO sessions VALUES(1,0,3600)')
            tags=['ILS_UG1','PLM_UG1']
            for tag in tags: add(db,1,tag,0,'COMPENSADOR','COMPENSADOR')
            p=Path(d)/'out.csv'; report(db,p,tags)
            with p.open(encoding='utf-8-sig') as f: rows=list(csv.DictReader(f,delimiter=';'))
            self.assertEqual([float(r['horas_operacao']) for r in rows],[1,0])
            self.assertEqual([float(r['horas_parada']) for r in rows],[0,1])
            self.assertTrue(all(r['ultimo_estado']=='COMPENSADOR' for r in rows))
    def test_quality(self):
        self.assertEqual(category(normalize('ACOPLADO',False)),'inconclusivo')
        self.assertEqual(category(normalize('EXCITÁDA')),'operacao')
if __name__=='__main__': unittest.main()
