import csv
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import urlopen

from dashboard import DashboardServer, snapshot
from monitor import add, open_db, report, summarize


class TestSummary(unittest.TestCase):
    def test_separates_quality_and_undefined_hours_and_preserves_csv(self):
        db=open_db(':memory:')
        self.addCleanup(db.close)
        db.execute('INSERT INTO sessions VALUES(1,0,3600)')
        db.execute('INSERT INTO sessions VALUES(2,7200,10800)')
        for ts,state in [(0,'GERANDO'),(900,'INDEFINIDO'),(1800,'DADOS_INVALIDOS'),(2700,'PARADO')]:
            add(db,1,'ILS_UG1',ts,state,state)
        add(db,2,'ILS_UG1',7200,'GERANDO','GERANDO')
        add(db,2,'ILS_UG1',9000,'GERANDO','GERANDO')
        summary=summarize(db,['ILS_UG1'])
        unit=summary['units'][0]
        self.assertEqual(unit['seconds'],dict(operacao=4500,parada=900,indefinido=900,
                                              invalidos=900,sem_monitoramento=3600))
        self.assertEqual(unit['status'],'operacao')
        self.assertEqual(unit['state_since'],7200)
        self.assertEqual((summary['started'],summary['covered_until']),(0,10800))
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'hours.csv'
            report(db,path,['ILS_UG1'])
            with path.open(encoding='utf-8-sig',newline='') as stream:
                row=next(csv.DictReader(stream,delimiter=';'))
            self.assertEqual(float(row['horas_inconclusivas']),.5)
            self.assertEqual(float(row['horas_sem_monitoramento']),1)

    def test_ignores_events_beyond_confirmed_coverage(self):
        db=open_db(':memory:')
        self.addCleanup(db.close)
        db.execute('INSERT INTO sessions VALUES(1,100,120)')
        add(db,1,'ILS_UG1',100,'GERANDO','GERANDO')
        add(db,1,'ILS_UG1',125,'PARADO','PARADO')
        unit=summarize(db,['ILS_UG1'])['units'][0]
        self.assertEqual(unit['state'],'GERANDO')
        self.assertEqual(unit['seconds']['operacao'],20)


class TestDashboard(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.base=Path(self.directory.name)
        self.tags=['ILS_14.4 kV_UG10_STATUS_ESTADO','ILS_14.4 kV_UG2_STATUS_ESTADO',
                   'PLM_13.8 kV_UG1_STATUS_ESTADO']
        with (self.base/'inventory.csv').open('w',encoding='utf-8-sig',newline='') as stream:
            writer=csv.writer(stream,delimiter=';')
            writer.writerow(['Tag Name'])
            writer.writerows([[tag] for tag in self.tags+self.tags[:1]])

    def seed(self):
        db=open_db(self.base/'events.sqlite')
        with db:
            db.execute('INSERT INTO sessions VALUES(1,100,120)')
            for tag,state in zip(self.tags,['DADOS_INVALIDOS','COMPENSADOR','COMPENSADOR']):
                add(db,1,tag,100,state,state)
        db.close()

    def test_waiting_without_creating_database(self):
        data=snapshot(self.base)
        self.assertEqual(data['connection'],'waiting')
        self.assertIsNone(data['covered_until'])
        self.assertEqual(len(data['units']),3)
        self.assertFalse((self.base/'events.sqlite').exists())

    def test_live_then_stale_without_inventing_hours(self):
        self.seed()
        with patch('dashboard.time.time',return_value=125):
            live=snapshot(self.base)
        with patch('dashboard.time.time',return_value=200):
            stale=snapshot(self.base)
        self.assertEqual(live['connection'],'live')
        self.assertEqual(stale['connection'],'stale')
        self.assertEqual(live['units'],stale['units'])
        self.assertEqual([unit['name'] for unit in live['units']],['UG 02','UG 10','UG 01'])
        self.assertEqual(live['counts'],dict(operacao=1,invalidos=1,parada=1))
        self.assertEqual(live['units'][0]['seconds']['operacao'],20)
        self.assertEqual(live['units'][1]['seconds']['invalidos'],20)
        self.assertEqual(live['units'][2]['seconds']['parada'],20)

    def test_reads_only_committed_collection_cycles(self):
        self.seed()
        db=open_db(self.base/'events.sqlite')
        try:
            db.execute('UPDATE sessions SET covered_until=140 WHERE id=1')
            add(db,1,self.tags[1],130,'PARADO','PARADO')
            before=snapshot(self.base)
            self.assertEqual(before['covered_until'],120)
            self.assertEqual(before['units'][0]['state'],'COMPENSADOR')
            db.commit()
            after=snapshot(self.base)
            self.assertEqual(after['covered_until'],140)
            self.assertEqual(after['units'][0]['state'],'PARADO')
        finally:
            db.close()

    def test_monitor_dashboard_lifecycle(self):
        import monitor
        server=SimpleNamespace(shutdown=Mock(),server_close=Mock())
        with patch('monitor.BASE',self.base), \
             patch('sys.argv',['monitor.py','--dashboard']), \
             patch('dashboard.start_dashboard',return_value=server) as start, \
             patch('monitor.collect',side_effect=KeyboardInterrupt) as collect, \
             patch('builtins.print'):
            monitor.main()
        start.assert_called_once_with(port=8765,stale_after=15)
        collect.assert_called_once()
        server.shutdown.assert_called_once_with()
        server.server_close.assert_called_once_with()

    def test_http_serves_dashboard_and_live_data_without_exposing_files(self):
        self.seed()
        server=DashboardServer(('127.0.0.1',0),self.base)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        url=f'http://127.0.0.1:{server.server_port}'
        try:
            for path,content_type in [('/','text/html'),('/app.js','text/javascript'),
                                      ('/style.css','text/css'),('/favicon.svg','image/svg+xml')]:
                with urlopen(url+path,timeout=5) as response:
                    self.assertEqual(response.status,200)
                    self.assertTrue(response.headers['Content-Type'].startswith(content_type))
                    self.assertTrue(response.read())
            with urlopen(url+'/api/status',timeout=5) as response:
                self.assertEqual(len(json.load(response)['units']),3)
            for path in ['/events.sqlite','/inventory.csv','/../monitor.py']:
                with self.assertRaises(HTTPError) as caught:
                    urlopen(url+path,timeout=5)
                self.assertEqual(caught.exception.code,404)
                caught.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


if __name__=='__main__':
    unittest.main()
