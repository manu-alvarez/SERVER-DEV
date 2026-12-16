"""One private three-stage native SDK check, no real project data."""
import hashlib
import http.client
import json
import os
import time

def call(command):
    c=http.client.HTTPConnection('127.0.0.1',8793,timeout=8)
    try:
        c.request('POST','/v1/projects',json.dumps(command).encode(),
                  {'Authorization':'Bearer '+os.environ['CHECKLIST_TOKEN'],'X-Central-Owner':os.environ['CHECKLIST_OWNER'],'Content-Type':'application/json'})
        r=c.getresponse()
        assert r.status==200, f"Native canary received HTTP {r.status}"
        return json.load(r)
    finally:
        c.close()

def spec(title):
    return {'title':title,'description':'Prueba sintética privada','items':['Probar checklist']}

for _ in range(35):
    try:
        first=call(dict(op='create',project='canary-openhands',base=0,spec=spec('Proyecto sintético')))
        break
    except ConnectionRefusedError:
        time.sleep(2)
else:
    raise RuntimeError('Native project worker did not warm')

second=call(dict(op='edit',project='canary-openhands',base=1,spec=spec('Proyecto actualizado')))
report=call(dict(op='test',project='canary-openhands'))
assert first['revision']==1 and second['revision']==report['revision']==2
assert 'Proyecto actualizado' in second['html']
assert len(report['tests'])==4 and 'html' not in report
assert second['manifest']['sha256']==hashlib.sha256(second['html'].encode()).hexdigest()
print('native_project_create_edit_test_verified')
