import argparse, csv, sqlite3, time, unicodedata, os, sys
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parent
OPERATING = {'VAZIO','EM VAZIO','EXCITADA','EXCITADO','GERANDO','ACOPLADO','ACOPLADA','ACOPLADO SEM CARGA','ACOPLADA SEM CARGA'}
def normalize(value, good=True):
    if not good: return 'DADOS_INVALIDOS'
    return ' '.join(unicodedata.normalize('NFKD',str(value)).encode('ascii','ignore').decode().upper().replace('_',' ').split())

def category(state, tag=""):
    site = tag.split("_", 1)[0].strip().upper()
    if state == "COMPENSADOR":
        return "operacao" if site == "ILS" else "parada"
    if state in OPERATING: return 'operacao'
    if state in {'PARADO','PARADA'}: return 'parada'
    return 'inconclusivo'

def now(): return time.time()
def iso(t): return datetime.fromtimestamp(t, timezone.utc).isoformat()

def open_db(path):
    db=sqlite3.connect(path)
    db.execute('PRAGMA journal_mode=WAL')
    db.executescript('''CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, started REAL NOT NULL, covered_until REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS events(session INTEGER, tag TEXT, ts REAL, state TEXT, raw TEXT, PRIMARY KEY(session,tag,ts));''')
    return db

def add(db, session, tag, ts, state, raw):
    db.execute('INSERT OR REPLACE INTO events VALUES(?,?,?,?,?)',(session,tag,ts,state,raw))

def state_bucket(state, tag):
    if state == 'DADOS_INVALIDOS': return 'invalidos'
    kind=category(state,tag)
    return 'indefinido' if kind == 'inconclusivo' else kind

def summarize(db, tags):
    units={tag: {'tag': tag, 'state': '', 'raw': '', 'state_since': None,
                 'status': 'invalidos', 'seconds': dict.fromkeys(
                     ('operacao','parada','indefinido','invalidos','sem_monitoramento'), 0.)}
           for tag in tags}
    sessions=db.execute('SELECT id,started,covered_until FROM sessions ORDER BY started,id').fetchall() if db is not None else []
    previous=None
    for sid,start,end in sessions:
        if previous is not None and start>previous:
            for unit in units.values(): unit['seconds']['sem_monitoramento']+=start-previous
        previous=max(end,previous or end)
        for tag in tags:
            unit=units[tag]
            rows=db.execute('SELECT ts,state,raw FROM events WHERE session=? AND tag=? AND ts<=? ORDER BY ts',(sid,tag,end)).fetchall()
            cursor=start; state='DADOS_INVALIDOS'; raw=''; state_since=start
            for ts,new,new_raw in rows:
                if ts<start:
                    state=new; raw=new_raw
                    continue
                unit['seconds'][state_bucket(state,tag)]+=max(0,ts-cursor)
                if new!=state: state_since=ts
                cursor=ts; state=new; raw=new_raw
            unit['seconds'][state_bucket(state,tag)]+=max(0,end-cursor)
            unit.update(state=state,raw=raw,state_since=state_since,status=state_bucket(state,tag))
    return {'started': sessions[0][1] if sessions else None,
            'covered_until': previous, 'units': list(units.values())}

def report(db, path, tags):
    summary=summarize(db,tags)
    tmp=path.with_suffix('.tmp')
    with tmp.open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.writer(f,delimiter=';'); w.writerow(['tag','ultimo_estado','horas_operacao','horas_parada','horas_inconclusivas','horas_sem_monitoramento','cobertura_ate_utc'])
        for unit in summary['units']:
            s=unit['seconds']
            vals=(s['operacao'],s['parada'],s['indefinido']+s['invalidos'],s['sem_monitoramento'])
            w.writerow([unit['tag'],unit['state'],*[round(v/3600,6) for v in vals],iso(summary['covered_until']) if summary['covered_until'] is not None else ''])
    os.replace(tmp,path)

def sdk():
    import pythonnet
    pythonnet.load('netfx')
    import clr
    sys.path.append(os.environ.get('PI_AFSDK_DIR',r'C:\Program Files (x86)\PIPC\AF\PublicAssemblies\4.0'))
    clr.AddReference('OSIsoft.AFSDK')
    from OSIsoft.AF.PI import PIServers,PIPoint,PIDataPipe
    from OSIsoft.AF.Data import AFDataPipeType
    from System.Collections.Generic import List
    return PIServers,PIPoint,PIDataPipe,AFDataPipeType,List

def check_errors(result):
    if result is None: return
    for key in ('Errors','PIServerErrors'):
        errors=getattr(result,key,None)
        if errors is not None and errors.Count: raise RuntimeError(f'{key}: '+str(errors))
    if hasattr(result,'HasErrors') and result.HasErrors: raise RuntimeError('AF SDK retornou erros: '+str(result))

def read_value(v):
    return float(v.Timestamp.UtcSeconds),normalize(v.Value,bool(v.IsGood)),str(v.Value)

def read_updates(pipe, batch_size=1000):
    # AF SDK requires maxEventCountPerServer; a full batch may leave queued events.
    while True:
        result=pipe.GetUpdateEvents(batch_size)
        check_errors(result)
        yield from result.Results
        if result.Results.Count<batch_size: return

def collect(db,tags,server_name,interval,output):
    PIServers,PIPoint,PIDataPipe,AFDataPipeType,List=sdk()
    server=PIServers()[server_name]; server.Connect()
    points=List[PIPoint]()
    for name in tags: points.Add(PIPoint.FindPIPoint(server,name))
    pipe=PIDataPipe(AFDataPipeType.Snapshot)
    try:
        check_errors(pipe.AddSignups(points))
        # Initial baseline is at observation time, not at the old snapshot timestamp.
        start=now(); baseline=[]
        for point in points:
            v=point.CurrentValue(); _,state,raw=read_value(v); baseline.append((str(point.Name),state,raw))
        start=now()
        with db:
            sid=db.execute('INSERT INTO sessions(started,covered_until) VALUES(?,?)',(start,start)).lastrowid
            for tag,state,raw in baseline: add(db,sid,tag,start,state,raw)
        print(f'{len(tags)} tags inscritas; início {iso(start)}',flush=True)
        last_report=0; received=0
        while True:
            cutoff=now()
            with db:
                for event in read_updates(pipe):
                    received+=1
                    v=event.Value; ts,state,raw=read_value(v); tag=str(v.PIPoint.Name)
                    if str(event.Action) not in ('Add','Update'): raise RuntimeError('Evento não suportado: '+str(event.Action))
                    if ts<start: continue
                    if ts>now()+5: raise RuntimeError('Timestamp futuro: '+tag)
                    add(db,sid,tag,ts,state,raw)
                db.execute('UPDATE sessions SET covered_until=? WHERE id=?',(cutoff,sid))
            if now()-last_report>=10:
                report(db,output,tags); last_report=now()
                print(f'Coleta OK; {received} eventos recebidos; cobertura até {iso(cutoff)}',flush=True)
                received=0
            time.sleep(interval)
    finally:
        pipe.Dispose()
        report(db,output,tags)

def acquire_collector_lock(path):
    """Keep one writer per database, including collectors started outside Node."""
    lock = path.open('a+b')
    try:
        if lock.seek(0, 2) == 0:
            lock.write(b'0')
            lock.flush()
        lock.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return lock
    except OSError:
        lock.close()
        raise


def main():
    p=argparse.ArgumentParser(); p.add_argument('--server',default='ILSVPPI01'); p.add_argument('--interval',type=float,default=2); p.add_argument('--report-only',action='store_true')
    p.add_argument('--dashboard',action='store_true',help='Abre o painel local no navegador')
    p.add_argument('--port',type=int,default=8765,help='Porta do painel local (padrão: 8765)')
    a=p.parse_args()
    if a.interval<=0: p.error('interval deve ser positivo')
    if not 1<=a.port<=65535: p.error('port deve estar entre 1 e 65535')
    with (BASE/'inventory.csv').open(encoding='utf-8-sig',newline='') as f: tags=list(dict.fromkeys(r['Tag Name'] for r in csv.DictReader(f,delimiter=';')))
    collector_lock=None
    if not a.report_only:
        try:
            collector_lock=acquire_collector_lock(BASE/'collector.lock')
        except OSError:
            p.exit(1,'Já existe um coletor em execução neste diretório.\n')
    db=open_db(BASE/'events.sqlite'); output=BASE/'hours.csv'
    dashboard_server=None
    try:
        if a.report_only: report(db,output,tags); return
        if a.dashboard:
            from dashboard import start_dashboard
            try:
                dashboard_server=start_dashboard(port=a.port,stale_after=max(15,a.interval*3))
            except OSError as error:
                p.exit(1,f'Não foi possível abrir o painel: {error}. Tente outra porta com --port.\n')
        while True:
            try: collect(db,tags,a.server,a.interval,output)
            except Exception as e: print(f'Falha de coleta: {e}; nova tentativa em 15 s',flush=True); time.sleep(15)
    except KeyboardInterrupt: print('Encerrado.')
    finally:
        if dashboard_server is not None:
            dashboard_server.shutdown(); dashboard_server.server_close()
        db.close()
        if collector_lock is not None: collector_lock.close()
if __name__=='__main__': main()
