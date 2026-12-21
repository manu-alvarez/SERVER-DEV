#!/usr/bin/env python3
"""P8 end-to-end acceptance of the integrated local Control Center.

Run only after P8 A/B/C have been integrated and the preview's backend + web
have been rebuilt. No providers, account credentials, production URLs, code
execution, or live sandbox. Requires the existing Python Playwright and
Chromium. Produces screenshots, actual browser-downloaded ZIPs and JSON proof.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import queue
import re
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import urllib.error
import zipfile

BASE_PATH = '/_uiep/api/console/engineering'
GEN = BASE_PATH + '/generate'
VERSION_RE = re.compile(r'^\d+\.\d+\.\d+$')
HASH_RE = re.compile(r'^[0-9a-f]{64}$')
HASH32_RE = re.compile(r'^[0-9a-f]{32}$')
SKILL_ID = 'p8-smoke-skill'
API_ID = 'p8-smoke-api'
PROJECT_ID = 'p8-smoke-composition'
V1 = '1.0.0'
V2 = '1.0.1'
V1_MARKER = 'P8 prueba sintética original.'
V2_MARKER = 'P8 prueba sintética modificada.'
TIMEOUT = 20000


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def stable_json(value):
    # Mirrors stableStringify in engineering-generator.service.ts for the
    # fixture's JSON types (strings/objects/arrays/booleans/integers).
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def ref(result):
    outcome = result['outcome']
    kind = outcome.get('artifactKind') or outcome.get('specKind')
    return kind, outcome['id'], outcome['version']


def ref_text(result):
    kind, identifier, version = ref(result)
    return f'{kind}/{identifier}@{version}'


def path_of(url):
    return urllib.parse.urlsplit(url).path


def origin_of(url):
    parts = urllib.parse.urlsplit(url)
    return f'{parts.scheme}://{parts.netloc}'


def response_json(response):
    check(response.ok, f'HTTP {response.status} for {path_of(response.url)}')
    return response.json()


def request_matches(method, exact_path):
    return lambda response: response.request.method == method and path_of(response.url) == exact_path


def get_loopback(url):
    # Disable system proxies and reject unexpected redirects.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(url, timeout=5) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


class Preview:
    def __init__(self, launcher="start-local-preview.sh", mode="synthetic-preview"):
        self.launcher = launcher
        self.mode = mode
        self.process = None
        self.ready = None
        self.lines = queue.Queue()

    def __enter__(self):
        script = Path(__file__).with_name(self.launcher)
        check(script.is_file(), 'Use this script beside start-local-preview.sh')
        # The launcher itself sanitizes credentials and runtime environment.
        # Leave PATH/NODE_BIN and TMPDIR for its already-installed tools only.
        env = {k: os.environ[k] for k in ('PATH', 'NODE_BIN', 'TMPDIR') if k in os.environ}
        self.process = subprocess.Popen(
            [str(script), '0'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, bufsize=1, env=env,
        )
        def reader():
            for line in self.process.stdout:
                self.lines.put(line)
        threading.Thread(target=reader, daemon=True).start()
        deadline = time.monotonic() + 40
        try:
            while time.monotonic() < deadline:
                try:
                    line = self.lines.get(timeout=.25)
                except queue.Empty:
                    if self.process.poll() is not None:
                        break
                    continue
                if line.startswith('UIEP_PREVIEW_READY '):
                    self.ready = json.loads(line.removeprefix('UIEP_PREVIEW_READY '))
                    break
            check(self.ready is not None, 'Synthetic preview did not start; rebuild integrated P8 first')
            base = self.ready['url']
            parts = urllib.parse.urlsplit(base)
            check(parts.scheme == 'http' and parts.hostname == '127.0.0.1' and parts.port
                  and parts.path == '/' and not parts.username and not parts.query and not parts.fragment,
                  'Unexpected non-loopback origin')
            check(self.ready.get('mode') == self.mode and self.ready.get('outboundFetchDisabled') is True,
                  'Preview must be synthetic with app outbound fetch disabled')
            return self.ready
        except BaseException:
            self.stop()
            raise

    def stop(self):
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()

    def __exit__(self, *_):
        self.stop()


class Smoke:
    def __init__(self, output, ready, page, context, expect):
        self.output = output
        self.ready = ready
        self.page = page
        self.context = context
        self.expect = expect
        self.base = ready['url']
        self.origin = self.base.rstrip('/')
        self.step = 'startup'
        self.report = {
            'candidate': 'P8 synthetic local preview only',
            'health': None, 'unauthenticatedOverview': None, 'providerOnline': None,
            'outboundFetchDisabled': True, 'flows': {}, 'downloads': {},
            'screenshots': [], 'mobile': [], 'blockedExternalRequests': [],
            'pageErrors': [], 'consoleErrors': [], 'httpErrors': [], 'runtimeCalls': [],
            'status': 'incomplete',
        }

    def start_tracking(self):
        def route_request(route):
            url = route.request.url
            if url.startswith(('data:', 'blob:')) or origin_of(url) == self.origin:
                route.continue_()
            else:
                self.report['blockedExternalRequests'].append(
                    f'{urllib.parse.urlsplit(url).scheme}://{urllib.parse.urlsplit(url).hostname or ""}{path_of(url)}')
                route.abort()
        self.context.route('**/*', route_request)
        # There are no websocket-based UI dependencies in this preview;
        # reject even localhost sockets rather than accidentally allowing a bridge.
        if hasattr(self.context, 'route_web_socket'):
            def deny_socket(ws):
                self.report['blockedExternalRequests'].append('websocket:' + ws.url.split('?')[0])
                ws.close()
            self.context.route_web_socket('**/*', deny_socket)
        # Chromium background network is also disabled at launch; Playwright
        # records application traffic, not a general OS network sandbox.
        self.page.on('pageerror', lambda error: self.report['pageErrors'].append(str(error)))
        self.page.on('console', lambda message: self.report['consoleErrors'].append(message.text)
                     if message.type == 'error' else None)
        def observe_request(request):
            path = path_of(request.url)
            if origin_of(request.url) == self.origin and request.method == 'POST' and (
                re.search(r'/runs(?:/|$)', path) or path.endswith('/executions/reconcile')
                or '/profiles/' in path and path.endswith('/test')
            ):
                self.report['runtimeCalls'].append(path)
        self.page.on('request', observe_request)
        self.page.on('response', lambda r: self.report['httpErrors'].append(
            {'path': path_of(r.url), 'status': r.status}) if origin_of(r.url) == self.origin and r.status >= 400 else None)
        self.page.on('websocket', lambda ws: self.report['blockedExternalRequests'].append('websocket:'+ws.url.split('?')[0])
                     if not (ws.url.startswith('ws://' + urllib.parse.urlsplit(self.base).netloc + '/')) else None)

    def shot(self, name):
        self.page.screenshot(path=str(self.output / (name + '.png')), full_page=False)
        self.report['screenshots'].append(name + '.png')

    def check_viewport(self, label):
        result = self.page.evaluate('''() => ({
            viewport: document.documentElement.clientWidth,
            content: document.documentElement.scrollWidth,
            dpr: window.devicePixelRatio
        })''')
        self.report['mobile'].append({'page': label, **result})
        check(result['content'] <= result['viewport'] + 2, f'Mobile document has horizontal overflow: {label}: {result}')

    def goto(self, hash_path=''):
        self.page.goto(self.base + ('#' + hash_path if hash_path else ''), wait_until='domcontentloaded')

    def click_text(self, text):
        self.page.get_by_text(text, exact=True).click(timeout=TIMEOUT)

    def open_catalog(self):
        self.goto('/engineering')
        self.page.get_by_text('Catálogo de ingeniería', exact=True).wait_for(timeout=TIMEOUT)

    def create(self, artifact_type):
        self.open_catalog()
        link = self.page.locator(f'[aria-label="Crear {artifact_type}"]')
        self.expect(link).to_be_visible(timeout=TIMEOUT)
        link.click()
        self.page.get_by_text('Generador de artefactos', exact=True).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_role('combobox', name='Tipo de artefacto')).to_contain_text(artifact_type, timeout=TIMEOUT)

    def choose(self, label, name_pattern):
        self.page.get_by_role('combobox', name=re.compile(re.escape(label))).click(timeout=TIMEOUT)
        option = self.page.get_by_role('option').filter(has_text=name_pattern)
        self.expect(option).to_have_count(1, timeout=TIMEOUT)
        option.click()

    @property
    def draft(self):
        return self.page.get_by_label('Entrada JSON (según el contrato del tipo)', exact=True)

    @property
    def generate_button(self):
        return self.page.get_by_role('button', name='Generar', exact=True)

    @property
    def validation(self):
        return self.page.get_by_text(re.compile(r'^Validación OK —'))

    @property
    def zip_button(self):
        return self.page.get_by_role('button', name='Descargar ZIP de esta generación', exact=True)

    def preset(self):
        button = self.page.get_by_role('button', name='Cargar preset real', exact=True)
        self.expect(button).to_be_enabled(timeout=TIMEOUT)
        button.click()
        return json.loads(self.draft.input_value())

    def edit(self, obj):
        self.draft.fill(json.dumps(obj, ensure_ascii=False, indent=2))
        self.expect(self.validation).to_have_count(0)
        self.expect(self.zip_button).to_have_count(0)
        self.expect(self.generate_button).to_be_disabled()

    def validate(self, artifact_type):
        with self.page.expect_response(request_matches('POST', BASE_PATH + f'/generators/{artifact_type}/validate'), timeout=TIMEOUT) as response:
            self.page.get_by_role('button', name='Validar (dry-run)', exact=True).click()
        body = response_json(response.value)
        check(body.get('ok') is True and all(c['passed'] is True for c in body['checks']), 'Dry-run did not pass all checks')
        self.expect(self.validation).to_be_visible(timeout=TIMEOUT)
        self.expect(self.generate_button).to_be_enabled(timeout=TIMEOUT)

    def generate(self, expected_kind, expected_id, expected_version):
        with self.page.expect_response(request_matches('POST', GEN), timeout=TIMEOUT) as response:
            self.generate_button.click()
        body = response_json(response.value)
        check(body['ok'] is True and ref(body) == (expected_kind, expected_id, expected_version),
              f'Wrong generated reference: {ref(body)}')
        check(HASH_RE.fullmatch(body['provenance']['inputHash']) and HASH32_RE.fullmatch(body['provenance']['outputHash']),
              'Unexpected generation fingerprints')
        self.page.get_by_text(re.compile(r'^Generado y registrado')).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_text(f'{expected_kind} {expected_id}@{expected_version}', exact=True)).to_be_visible()
        return body

    def download_export(self, button, endpoint, label):
        with self.page.expect_download(timeout=TIMEOUT) as downloaded:
            with self.page.expect_response(request_matches('POST', endpoint), timeout=TIMEOUT) as response:
                button.click()
        result = response_json(response.value)
        file = downloaded.value
        check(file.failure() is None, f'Download failed: {label}')
        check(result.get('exported') is True and result['zip'].endswith('.zip') and
              file.suggested_filename == result['zip'], 'Wrong download filename')
        path = self.output / (label + '.zip')
        file.save_as(str(path))
        return self.audit_bundle(path, result, label)

    def audit_bundle(self, archive, result, label):
        # The manifest SHA refers to the persisted canonical JSON bundle, NOT the ZIP bytes.
        # Obtain that exact export file through the authenticated same-origin read endpoint.
        filename = result['filename']
        check(re.fullmatch(r'[a-z0-9@._-]+\.export\.json', filename) is not None, 'Unexpected export JSON name')
        raw_response = self.page.request.get(self.origin + BASE_PATH + '/exports/' + urllib.parse.quote(filename, safe=''))
        check(raw_response.ok, 'Cannot retrieve the exact persisted export JSON')
        raw = raw_response.body()
        check(digest(raw) == result['sha256'], 'Persisted export JSON digest differs from export response')
        bundle = json.loads(raw)
        with zipfile.ZipFile(archive) as z:
            check(z.testzip() is None, f'ZIP CRC failure: {label}')
            names = z.namelist()
            check(len(names) == len(set(names)) and all(not PurePosixPath(n).is_absolute() and
                  '..' not in PurePosixPath(n).parts and '\\' not in n for n in names), 'Unsafe or duplicate ZIP names')
            manifest = json.loads(z.read('manifest.json'))
            check(manifest['format'] == 'uiep-export-v1' and manifest['sha256'] == result['sha256'], 'ZIP manifest hash mismatch')
            check(manifest['subject'] == bundle['export']['subject'], 'Wrong ZIP export subject')
            check(set(manifest['files']) | {'manifest.json'} == set(names), 'Manifest and ZIP file list differ')
            contents = {name: z.read(name) for name in names}
        check(set(result['documents']) == set(bundle['documents']), 'Response and bundle document inventory differ')
        for name, value in bundle['documents'].items():
            check(json.loads(contents[name]) == value, 'ZIP document differs from hashed export JSON: ' + name)
        self.report['downloads'][label] = {
            'file': archive.name, 'bytes': archive.stat().st_size,
            'sha256Zip': digest(archive.read_bytes()), 'sha256CanonicalJson': result['sha256'],
            'files': names, 'subject': manifest['subject'],
        }
        return contents, bundle

    def export_generation(self, generation, label):
        return self.download_export(
            self.zip_button, BASE_PATH + '/generations/' + generation['generationId'] + '/export', label)

    def verify_skill(self, contents, generation, marker):
        kind, identifier, version = ref(generation)
        docpath = f'artifacts/{kind}/{identifier}@{version}.json'
        doc = json.loads(contents[docpath])
        clone = copy.deepcopy(doc)
        clone['metadata'].pop('createdAt', None)
        check(digest(stable_json(clone).encode('utf-8'))[:32] == generation['provenance']['outputHash'],
              'SkillPack output fingerprint differs from generation evidence')
        skill = doc['spec']['skills'][0]
        prefix = f'skills/{identifier}@{version}/revision-texto/'
        check(marker in skill['instructions'] and marker in contents[prefix + 'SKILL.md'].decode('utf-8'),
              'Wrong instructions in generated skill')
        contract = json.loads(contents[prefix + 'references/contract.json'])
        check(contract['inputs'] == skill['inputs'] and contract['outputs'] == skill['outputs'],
              'Agent Skill portable I/O contract does not match registered artifact')
        if 'generation.json' in contents:
            record = json.loads(contents['generation.json'])
            check(record['id'] == generation['generationId'] and record['outputHash'] == generation['provenance']['outputHash'],
                  'ZIP evidence belongs to another generation')
        return doc

    def login(self):
        self.step = 'synthetic login'
        status, health = get_loopback(self.base + '_uiep/api/health')
        check(status == 200 and health['status'] == 'ok', 'Health failed')
        self.report['health'] = health['status']
        status, _ = get_loopback(self.base + '_uiep/api/console/overview')
        check(status == 401, 'Unauthenticated overview must be protected')
        self.report['unauthenticatedOverview'] = status
        self.goto()
        password = self.page.get_by_label('Contraseña de consola')
        password.wait_for(timeout=TIMEOUT)
        self.shot('01-login')
        password.fill(self.ready['password'])
        self.page.get_by_role('button', name='Entrar', exact=True).click()
        self.page.get_by_text('¿Qué quieres crear hoy?').wait_for(timeout=TIMEOUT)
        overview = self.page.request.get(self.base + '_uiep/api/console/overview')
        check(overview.ok and overview.json()['services']['ollama']['ok'] is False,
              'Synthetic preview must not have a real model provider')
        self.report['providerOnline'] = False
        self.page.get_by_text('proveedor no disponible o no verificado', exact=True).wait_for(timeout=TIMEOUT)

    def skill_project_flow(self):
        self.step = 'desktop home to skill generator'
        self.click_text('Crear artefacto de IA')
        self.page.get_by_text('Catálogo de ingeniería', exact=True).wait_for(timeout=TIMEOUT)
        self.page.locator('[aria-label="Crear skill-pack"]').click()
        self.page.get_by_text('Generador de artefactos', exact=True).wait_for(timeout=TIMEOUT)
        payload = self.preset()
        self.validate('skill-pack')

        self.step = 'validation is bound to the exact draft'
        self.draft.fill('{')
        self.expect(self.validation).to_have_count(0)
        self.expect(self.generate_button).to_be_disabled()
        self.expect(self.page.get_by_role('button', name='Validar (dry-run)', exact=True)).to_be_disabled()
        self.expect(self.page.get_by_text(re.compile('JSON inválido:'))).to_be_visible()
        payload.update({'id': SKILL_ID, 'version': V1})
        payload['skills'][0]['instructions'] += ' ' + V1_MARKER
        self.edit(payload)
        self.validate('skill-pack')
        self.shot('02-validated-draft')
        first = self.generate('SkillPack', SKILL_ID, V1)
        contents, _ = self.export_generation(first, 'skill-v1')
        first_doc = self.verify_skill(contents, first, V1_MARKER)

        self.step = 'generate second real version'
        changed = copy.deepcopy(payload)
        changed['version'] = V2
        changed['skills'][0]['instructions'] = changed['skills'][0]['instructions'].replace(V1_MARKER, V2_MARKER)
        self.edit(changed)
        self.validate('skill-pack')
        second = self.generate('SkillPack', SKILL_ID, V2)
        check(first['provenance']['outputHash'] != second['provenance']['outputHash'], 'Version change did not change artifact hash')
        contents, _ = self.export_generation(second, 'skill-v2')
        self.verify_skill(contents, second, V2_MARKER)
        self.shot('03-generated-v2')

        self.step = 'registry exact historical recovery'
        self.page.get_by_role('link', name='Abrir en registro', exact=True).click()
        self.page.get_by_text('Registry de ingeniería', exact=True).wait_for(timeout=TIMEOUT)
        self.page.get_by_role('button', name=ref_text(first), exact=True).click(timeout=TIMEOUT)
        registry_url = self.page.url
        check('version=1.0.0' in registry_url, 'URL did not retain historical version')
        artifact_path = BASE_PATH + f'/artifacts/SkillPack/{SKILL_ID}'
        with self.page.expect_response(lambda r: request_matches('GET', artifact_path)(r)
                 and urllib.parse.parse_qs(urllib.parse.urlsplit(r.url).query).get('version') == [V1],
                 timeout=TIMEOUT) as selected:
            self.page.reload(wait_until='domcontentloaded')
        detail = response_json(selected.value)
        check(detail['version'] == V1 and detail['document'] == first_doc, 'Historical v1 recovery returned latest or different content')
        self.expect(self.page.get_by_text('Referencia exacta', exact=True)).to_be_visible(timeout=TIMEOUT)
        self.expect(self.page.get_by_role('combobox', name=re.compile('Versión registrada'))).to_contain_text(V1)
        self.shot('04-registry-v1-after-reload')

        self.step = 'historical static quality (no behavior)'
        self.page.get_by_role('link', name='Calidad', exact=True).click()
        self.page.get_by_text('Quality Center', exact=True).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_role('combobox', name='Artefacto y versión')).to_contain_text(ref_text(first), timeout=TIMEOUT)
        behavior = self.page.get_by_role('checkbox', name='Solicitar prueba conductual')
        self.expect(behavior).not_to_be_checked()
        self.expect(behavior).to_be_disabled()
        evaluate = self.page.get_by_role('button', name='Evaluar documento')
        self.expect(evaluate).to_be_enabled(timeout=TIMEOUT)
        with self.page.expect_response(request_matches('POST', BASE_PATH + f'/quality/SkillPack/{SKILL_ID}'), timeout=TIMEOUT) as response:
            evaluate.click()
        q = response_json(response.value)
        request_body = response.value.request.post_data_json
        check(request_body.get('version') == V1 and not request_body.get('behavior'), 'Quality was not exact static v1')
        check(q['artifact'] == {'kind':'SkillPack','id':SKILL_ID,'version':V1}, 'Quality report references wrong version')
        check(not q.get('behaviorRunId'), 'Static evaluation must not create behavioral run evidence')
        check(all(any(c['dimension'] == d and c['passed'] is True for c in q['checks'])
                  for d in ('schema','references','security')), 'Static quality checks did not pass')
        self.expect(self.page.get_by_text(re.compile(r'^Revisión estática: aprobada'))).to_be_visible(timeout=TIMEOUT)
        self.expect(self.page.get_by_text(re.compile(r'^Comportamiento: no ejecutado'))).to_be_visible(timeout=TIMEOUT)
        self.shot('05-static-quality-v1')

        self.step = 'compose explicit current registered reference'
        self.page.goto(registry_url, wait_until='domcontentloaded')
        self.page.get_by_role('link', name='Añadir a composición', exact=True).click(timeout=TIMEOUT)
        self.page.get_by_text('Project Composer', exact=True).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_text(re.compile('backend de composición solo reutiliza la versión actual'))).to_be_visible(timeout=TIMEOUT)
        self.page.get_by_label('id del proyecto', exact=True).fill(PROJECT_ID)
        self.page.get_by_label('nombre', exact=True).fill('Proyecto P8 sintético')
        compose_button = self.page.get_by_role('button', name='Componer proyecto')
        self.expect(compose_button).to_be_disabled()
        self.choose('Referencia registrada (versión actual del backend)', ref_text(second))
        self.expect(compose_button).to_be_enabled(timeout=TIMEOUT)
        with self.page.expect_response(request_matches('POST', BASE_PATH + '/compositions'), timeout=TIMEOUT) as response:
            compose_button.click()
        composed = response_json(response.value)
        check(composed['projectId'] == PROJECT_ID and composed['version'] == V1, 'Wrong composition result')
        sent = response.value.request.post_data_json
        check(any(a.get('specRef') == {'kind':'SkillPack','id':SKILL_ID,'version':V2}
                  for a in sent['artifacts']), 'Composition did not send explicitly chosen current version')
        self.page.get_by_text(re.compile(r'^Proyecto registrado —')).wait_for(timeout=TIMEOUT)
        contents, bundle = self.download_export(self.page.get_by_role('button', name='Descargar proyecto ZIP'),
                                 BASE_PATH + '/projects/' + PROJECT_ID + '/export', 'composition')
        project = json.loads(contents[f'projects/{PROJECT_ID}@{V1}.json'])
        check(any(a.get('specRef') == {'kind':'SkillPack','id':SKILL_ID,'version':V2}
                  for a in project['artifacts']), 'Project ZIP did not preserve selected v2')
        check(f'artifacts/SkillPack/{SKILL_ID}@{V1}.json' not in contents, 'Composition exported old version instead of selected one')
        self.verify_skill(contents, second, V2_MARKER)
        self.shot('06-composed-project')
        self.report['flows']['skill'] = {
            'first': ref_text(first), 'second': ref_text(second), 'firstGeneration': first['generationId'],
            'secondGeneration': second['generationId'], 'draftInvalidation': True,
            'historicReloadExact': True, 'staticQuality': ref_text(first),
            'behaviorExecuted': False, 'composition': PROJECT_ID + '@' + V1,
            'compositionExplicitReference': ref_text(second),
        }

    def mobile_source_flow(self):
        self.step = 'mobile API Contract wizard'
        self.page.set_viewport_size({'width':390,'height':844})
        self.open_catalog()
        self.check_viewport('catalog')
        self.page.locator('[aria-label="Crear api-platform"]').click()
        self.page.get_by_text('Generador de artefactos', exact=True).wait_for(timeout=TIMEOUT)
        payload = self.preset()
        payload['id'] = API_ID
        self.edit(payload)
        self.validate('api-platform')
        api = self.generate('ApiPlatform', API_ID, V1)
        self.check_viewport('api-generator')
        self.shot('07-mobile-api-registered')

        self.step = 'mobile SourceProject using exact registered ApiPlatform'
        self.create('source-project')
        chooser = self.page.get_by_role('combobox', name='Proyecto fuente')
        self.expect(chooser).to_contain_text('API Contract Lab', timeout=TIMEOUT)
        self.choose('Referencia registrada (ApiPlatform)', API_ID + '@' + V1)
        source_payload = self.preset()
        check(source_payload['apiId'] == API_ID and source_payload['apiVersion'] == V1,
              'SourceProject preset did not pin exact registered API version')
        self.validate('source-project')
        source = self.generate('SourceProject', 'src-' + API_ID, V1)
        self.check_viewport('source-generator')
        self.shot('08-mobile-source-generated')
        contents, _ = self.export_generation(source, 'source-generation')
        self.verify_source(contents, source, api)

        self.step = 'mobile exact registry and Export Center evidence'
        self.page.get_by_role('link', name='Abrir en registro', exact=True).click()
        self.page.get_by_text('Registry de ingeniería', exact=True).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_text('Generación exacta', exact=True)).to_be_visible(timeout=TIMEOUT)
        self.expect(self.page.get_by_text(source['generationId'], exact=True).first).to_be_visible()
        self.expect(self.page.get_by_text(source['provenance']['outputHash'], exact=True)).to_be_visible()
        self.check_viewport('registry')
        self.shot('09-mobile-registry-evidence')
        self.page.get_by_role('link', name='Exportar versión', exact=True).click()
        self.page.get_by_text('Export Center', exact=True).wait_for(timeout=TIMEOUT)
        export_action = self.page.get_by_role('button', name='Exportar', exact=True)
        self.expect(export_action).to_be_enabled(timeout=TIMEOUT)
        endpoint = BASE_PATH + f'/artifacts/SourceProject/src-{API_ID}/export'
        # Export Center has separate export and download actions (unlike generator/composer).
        with self.page.expect_response(request_matches('POST', endpoint), timeout=TIMEOUT) as response:
            export_action.click()
        export_response = response.value
        result = response_json(export_response)
        check(urllib.parse.parse_qs(urllib.parse.urlsplit(export_response.url).query).get('version') == [V1],
              'Export Center did not request the exact version')
        download_button = self.page.get_by_role('button', name='Descargar bundle completo (zip)', exact=True)
        self.expect(download_button).to_be_visible(timeout=TIMEOUT)
        with self.page.expect_download(timeout=TIMEOUT) as downloaded:
            download_button.click()
        path = self.output / 'source-exact-version.zip'
        check(downloaded.value.failure() is None and downloaded.value.suggested_filename == result['zip'],
              'Wrong download from Export Center')
        downloaded.value.save_as(str(path))
        contents, _ = self.audit_bundle(path, result, 'source-exact-version')
        self.verify_source(contents, source, api)
        self.check_viewport('export')
        self.shot('10-mobile-source-export')
        self.report['flows']['source'] = {
            'api': ref_text(api), 'source': ref_text(source), 'generation': source['generationId'],
            'pinnedApiVersion': V1, 'actualZipChecked': True, 'externalRuntimeExecuted': False,
        }

    def verify_source(self, contents, source, api):
        _, identifier, version = ref(source)
        doc = json.loads(contents[f'artifacts/SourceProject/{identifier}@{version}.json'])
        check(doc['spec']['from'] == {'kind':'ApiPlatform','id':ref(api)[1],'version':ref(api)[2]},
              'SourceProject points to wrong registered API contract')
        check(doc['spec']['runtime'] == 'node-http', 'Expected API Contract Lab node-http')
        prefix = f'codigo/{identifier}@{version}/'
        for name in ('contract.json','package.json','server.js','test/contract.test.js'):
            check(prefix+name in contents, 'Missing real generated source file ' + name)
        contract = json.loads(contents[prefix+'contract.json'])
        check(contract['metadata']['id'] == ref(api)[1] and contract['metadata']['version'] == ref(api)[2],
              'Exported source contract not pinned to source API version')
        check(not json.loads(contents[prefix+'package.json']).get('dependencies'),
              'API Contract Lab unexpectedly contains external dependencies')
        files = doc['spec']['files']
        check(all(contents[prefix + name].decode('utf-8') == value for name,value in files.items()),
              'Expanded source files differ from registered SourceProject')
        output_hash = digest(stable_json(files).encode('utf-8'))[:32]
        check(output_hash == doc['spec']['contentHash'] == source['provenance']['outputHash'],
              'Generated code fingerprint mismatch')

    def sandbox_inactive(self):
        self.step = 'inactive sandbox honest state'
        self.goto('/engineering/ejecuciones')
        self.page.get_by_text('Ejecución bloqueada: sandbox no configurado, no accesible o estado desconocido.', exact=True).wait_for(timeout=TIMEOUT)
        self.expect(self.page.get_by_role('button', name='Ejecutar en el sandbox', exact=True)).to_be_disabled()
        status = self.page.request.get(self.origin + BASE_PATH + '/sandbox')
        check(status.ok, 'Cannot inspect sandbox status')
        body = status.json()
        check(body.get('configured') is False and body.get('healthy') is False,
              'Preview sandbox must be inactive, not merely UI-disabled')
        self.check_viewport('inactive-sandbox')
        self.shot('11-mobile-sandbox-inactive')
        self.report['sandbox'] = {'configured': False, 'healthy': False, 'executionDisabled': True}

    def finalize(self):
        self.step = 'network and runtime final checks'
        check(not self.report['blockedExternalRequests'], 'Unexpected external browser requests (blocked)')
        check(not self.report['pageErrors'], 'Uncaught JavaScript page errors')
        unexpected = [r for r in self.report['httpErrors'] if not (
            r['status'] == 401 and r['path'] == '/_uiep/api/console/auth/session')]
        check(not unexpected, 'Unexpected HTTP errors: ' + str(unexpected))
        errors = [e for e in self.report['consoleErrors'] if not re.fullmatch(
            r'Failed to load resource: the server responded with a status of 401(?: \([^)]*\))?', e)]
        check(not errors, 'Unexpected console errors: ' + str(errors))
        check(not self.report['runtimeCalls'], 'Unexpected sandbox or model execution request')
        self.report['status'] = 'passed'

    def run(self):
        try:
            self.start_tracking()
            self.login()
            self.skill_project_flow()
            self.mobile_source_flow()
            self.sandbox_inactive()
            self.finalize()
        except BaseException as error:
            self.report['status'] = 'failed'
            self.report['failedStep'] = self.step
            # Avoid any accidental leak of the synthetic password in trace messages.
            self.report['error'] = str(error).replace(self.ready['password'], '[synthetic password omitted]')[:3000]
            if self.step != 'synthetic login':
                try:
                    self.shot('failure')
                except Exception:
                    pass
            raise
        finally:
            (self.output / 'p8-smoke-report.json').write_text(json.dumps(self.report, ensure_ascii=False, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='New or empty evidence directory')
    parser.add_argument('--chromium', type=Path, help='Optional installed Chromium executable; never downloads a browser')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    check(not any(args.output.iterdir()), 'Evidence directory must be empty; do not overwrite previous proof')
    from playwright.sync_api import sync_playwright, expect
    with Preview() as ready, sync_playwright() as pw:
        options = {
            'headless': True,
            'args': ['--disable-background-networking', '--no-proxy-server',
                     '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
        }
        if args.chromium:
            options['executable_path'] = str(args.chromium)
        browser = pw.chromium.launch(**options)
        context = browser.new_context(viewport={'width':1440,'height':1000}, device_scale_factor=1,
                                      reduced_motion='reduce', accept_downloads=True, service_workers='block')
        page = context.new_page()
        page.set_default_timeout(TIMEOUT)
        try:
            Smoke(args.output, ready, page, context, expect).run()
        finally:
            context.close()
            browser.close()
    print('P8 synthetic preview acceptance passed. Evidence: ' + str(args.output / 'p8-smoke-report.json'))


if __name__ == '__main__':
    main()
