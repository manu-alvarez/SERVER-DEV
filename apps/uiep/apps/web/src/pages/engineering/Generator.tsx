import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Box, Button, Chip, FormControl, InputLabel, MenuItem, Select, Stack, TextField, Typography } from '@mui/material'
import { Link, useSearchParams } from 'react-router-dom'
import CheckIcon from '@mui/icons-material/CheckCircleOutline'
import BoltIcon from '@mui/icons-material/BoltRounded'
import DownloadIcon from '@mui/icons-material/DownloadRounded'
import { api, type GenerateOkResponse, type GeneratorInfo } from '../../lib/api'
import { downloadBlob, portableExportLabel, truncate } from '../../lib/engineering'
import { buildPreset, DraftRevision, generationErrors, nextStep, outcomeQuery, presetRefKind, refKey, selectableRefs, type DraftRef } from '../../lib/engineering-draft'
import { JsonBox, KV, Panel, SectionHeader } from './shared'

/**
 * Artifact Generator (Misión 15) — el mismo Generator Engine del backend:
 * elegir tipo → ver contrato (inputShape real) → cargar preset → validar
 * (dry-run) → generar. La validación REAL y el registro los hace el backend.
 */

export default function Generator(): ReactNode {
  const [generators, setGenerators] = useState<GeneratorInfo[] | null>(null)
  const [engineVersion, setEngineVersion] = useState('')
  const [query, setQuery] = useSearchParams()
  const type = generators?.find((g) => g.type === query.get('type'))?.type ?? generators?.[0]?.type ?? ''
  const info = generators?.find((g) => g.type === type) ?? null
  const load = useCallback(() => {
    api.eng.generators().then((r) => { setGenerators(r.generators); setEngineVersion(r.engineVersion) }).catch(() => setLoadError('No se pudo cargar la lista de generadores.'))
  }, [])
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(load, [load])
  return <Panel><SectionHeader title="Generador de artefactos" subtitle={engineVersion ? `Generator Engine ${engineVersion} · 1. Elige tipo · 2. Valida · 3. Genera · 4. Reutiliza o descarga` : undefined} />
    {loadError && <Alert severity="error">{loadError}</Alert>}
    {generators && <FormControl size="small" sx={{ minWidth: 240, maxWidth: '100%', mb: 2 }}><InputLabel id="gen-type-label">Tipo de artefacto</InputLabel><Select labelId="gen-type-label" label="Tipo de artefacto" value={type} onChange={(e) => setQuery({ type: e.target.value })}>{generators.map((g) => <MenuItem key={g.type} value={g.type}>{g.type} — {g.label}</MenuItem>)}</Select></FormControl>}
    {info && <Draft key={info.type} info={info} />}
  </Panel>
}

function Draft({ info }: { info: GeneratorInfo }): ReactNode {
  const { type } = info
  const revision = useRef(new DraftRevision())
  const [refs, setRefs] = useState<DraftRef[]>([])
  const [refError, setRefError] = useState(false)
  const [selectedRef, setSelectedRef] = useState('')
  const [browserExtension, setBrowserExtension] = useState(false)
  const required = presetRefKind(type, browserExtension)
  const pinsVersion = type === 'source-project'
  const availableRefs = selectableRefs(refs, required, pinsVersion)
  const selected = availableRefs.find((r) => refKey(r) === selectedRef)
  const preset = buildPreset(type, selected, browserExtension)
  useEffect(() => {
    let live = true
    if (required) {
      setRefError(false)
      const request: Promise<DraftRef[]> = required === 'Tool' ? api.tools().then((tools) => tools.map((t) => ({ kind: t.kind, ...t.metadata })))
        : required === 'Agent' ? api.specs.list().then((specs) => specs.filter((s) => s.kind === 'Agent'))
        : api.eng.artifacts().then((r) => r.artifacts.filter((a) => a.kind === required))
      request.then((r) => { if (live) setRefs(r) }).catch(() => { if (live) { setRefs([]); setRefError(true) } })
    }
    return () => { live = false }
  }, [required])
  useEffect(() => () => revision.current.change(), [])
  const [text, setText] = useState('{}')
  const [validating, setValidating] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [checks, setChecks] = useState<Array<{ name: string; passed: boolean }> | null>(null)
  const [errors, setErrors] = useState<Record<string, string[]> | null>(null)
  const [result, setResult] = useState<GenerateOkResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const clear = () => { revision.current.change(); setChecks(null); setErrors(null); setResult(null); setError(null); setValidating(false); setGenerating(false); setExporting(false) }
  const edit = (value: string) => { clear(); setText(value) }

  const parsed = useMemo(() => {
    try {
      return { ok: true, value: JSON.parse(text) as unknown }
    } catch (e) {
      return { ok: false, value: (e as Error).message }
    }
  }, [text])

  const doValidate = async () => {
    if (!parsed.ok || !type) {
      return
    }
    const snapshot = revision.current.snapshot()
    setValidating(true)
    setErrors(null)
    setChecks(null)
    setResult(null)
    setError(null)
    try {
      const r = await api.eng.validate(type, parsed.value)
      if (!revision.current.matches(snapshot)) return
      if (r.ok) {
        setChecks(r.checks ?? [])
      } else {
        setErrors(r.errors ?? { error: ['validación fallida'] })
      }
    } catch (e) {
      if (revision.current.matches(snapshot)) setError(truncate((e as Error).message, 120))
    } finally {
      if (revision.current.matches(snapshot)) setValidating(false)
    }
  }

  const doGenerate = async () => {
    if (!parsed.ok || !type) {
      return
    }
    const snapshot = revision.current.snapshot()
    setGenerating(true)
    setChecks(null)
    setErrors(null)
    setError(null)
    setResult(null)
    try {
      const generated = await api.eng.generate(type, parsed.value)
      if (revision.current.matches(snapshot)) setResult(generated)
    } catch (e) {
      const payload = (e as { payload?: { error?: unknown } }).payload
      if (revision.current.matches(snapshot)) setErrors(generationErrors(payload) ?? { error: [truncate((e as Error).message, 160)] })
    } finally {
      if (revision.current.matches(snapshot)) setGenerating(false)
    }
  }

  return (
    <Box>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2 }}>
        {type === 'source-project' && <FormControl size="small" sx={{ minWidth: 200 }}><InputLabel id="source-mode-label">Proyecto fuente</InputLabel><Select labelId="source-mode-label" label="Proyecto fuente" value={String(browserExtension)} onChange={(e) => { setBrowserExtension(e.target.value === 'true'); setSelectedRef(''); edit('{}') }}><MenuItem value="false">API Contract Lab</MenuItem><MenuItem value="true">Extensión MV3 local</MenuItem></Select></FormControl>}
        {required && <FormControl size="small" sx={{ minWidth: 240, maxWidth: '100%' }}><InputLabel id="preset-ref-label">Referencia registrada ({required})</InputLabel><Select labelId="preset-ref-label" label={`Referencia registrada (${required})`} value={selected ? selectedRef : ''} onChange={(e) => { setSelectedRef(e.target.value); edit('{}') }}><MenuItem value="" disabled>Selecciona una referencia real</MenuItem>{availableRefs.map((r) => <MenuItem key={refKey(r)} value={refKey(r)}>{r.name} · {r.id}{pinsVersion ? `@${r.version}` : ' (última versión al generar)'}</MenuItem>)}</Select></FormControl>}
        <Button variant="outlined" size="small" disabled={!preset} onClick={() => edit(JSON.stringify(preset, null, 2))}>Cargar preset real</Button>
      </Stack>
      {required && !availableRefs.length && <Alert severity={refError ? 'error' : 'info'} sx={{ mb: 2 }}>{refError ? 'No se pudieron consultar las referencias registradas.' : `Se necesita una referencia ${required} registrada para cargar este preset.`} {' '}<Link to={required === 'Tool' ? '/tools' : required === 'Agent' ? '/engineering/generar?type=agent' : `/engineering/generar?type=${required === 'ApiPlatform' ? 'api-platform' : 'application'}`}>Abrir origen de la referencia</Link></Alert>}
      {required && availableRefs.length > 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>El preset usa la referencia elegida. Puedes ampliar el JSON antes de validar. {pinsVersion ? 'La referencia queda fijada a la versión elegida.' : 'El backend resolverá la última versión disponible.'}</Typography>}
      {info && (
        <Box sx={{ mb: 2 }}>
          <KV k="Destino" v={info.outStore === 'specs' ? 'data/specs (ejecutable por el runtime)' : 'data/engineering/artifacts'} />
          <KV k="Contrato" v={info.inputShape} />
          {info.portableExport && <KV k="Salida portable" v={portableExportLabel(info.portableExport) ?? ''} />}
        </Box>
      )}
      <TextField
        label="Entrada JSON (según el contrato del tipo)"
        value={text}
        onChange={(e) => edit(e.target.value)}
        multiline
        minRows={8}
        maxRows={18}
        fullWidth
        error={!parsed.ok}
        helperText={parsed.ok ? undefined : `JSON inválido: ${truncate(String(parsed.value), 80)}`}
        slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 } } }}
      />
      <Stack direction="row" spacing={1.5} sx={{ mt: 2 }}>
        <Button variant="outlined" startIcon={<CheckIcon />} disabled={!parsed.ok || validating || generating || exporting} onClick={doValidate}>
          {validating ? 'Validando…' : 'Validar (dry-run)'}
        </Button>
        <Button variant="contained" startIcon={<BoltIcon />} disabled={!parsed.ok || !checks || validating || generating || exporting} onClick={doGenerate}>
          {generating ? 'Generando…' : 'Generar'}
        </Button>
      </Stack>

      {!checks && !validating && !generating && !result && <Typography variant="caption" color="text.secondary">Valida el borrador actual antes de generar.</Typography>}
      {checks && (
        <Alert severity="success" sx={{ mt: 2 }}>
          Validación OK — {checks.map((c) => c.name).join(', ')}
        </Alert>
      )}
      {errors && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {Object.entries(errors).map(([field, messages]) => <Box key={field}><b>{field}</b>: {messages.join(' · ')}</Box>)}
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>
      )}
      {result && (
        <Box sx={{ mt: 2 }}>
          <Alert severity={result.reused ? 'info' : 'success'}>
            {result.reused ? 'Reutilizado (contenido idéntico — idempotente)' : 'Generado y registrado'} · <Chip size="small" label={`${result.outcome.store === 'specs' ? result.outcome.specKind : result.outcome.artifactKind} ${result.outcome.id}@${result.outcome.version}`} variant="outlined" />
          </Alert>
          <Stack spacing={1} sx={{ mt: 1.5 }}>
            <KV k="generationId" v={result.generationId} />
            <KV k="outputHash" v={result.provenance.outputHash.slice(0, 24) + '…'} />
            {result.warnings.length > 0 && <Typography variant="caption" color="warning.main">{result.warnings.join(' · ')}</Typography>}
            <Button variant="outlined" size="small" startIcon={<DownloadIcon />} disabled={exporting}
              onClick={async () => {
                const snapshot = revision.current.snapshot()
                setExporting(true); setError(null)
                try {
                  const exp = await api.eng.exportGeneration(result.generationId, true)
                  const expected=[result.outcome,...(result.extraOutcomes??[])].map(o=>o.store==='specs'?`specs/${o.id}@${o.version}.json`:`artifacts/${o.artifactKind}/${o.id}@${o.version}.json`)
                  if (!exp.zip || !exp.documents.includes('generation.json') || expected.some(path=>!exp.documents.includes(path))) throw new Error('ZIP exacto incompleto')
                  const blob = await api.eng.exportBlob(exp.zip)
                  if (revision.current.matches(snapshot)) downloadBlob(blob, exp.zip)
                } catch {
                  if (revision.current.matches(snapshot)) setError('No se pudo descargar el ZIP; el artefacto permanece registrado y puedes reintentar en Export Center.')
                } finally { if (revision.current.matches(snapshot)) setExporting(false) }
              }}>
              {exporting ? 'Preparando ZIP…' : 'Descargar ZIP de esta generación'}
            </Button>
            <Alert severity="info">{nextStep(info.portableExport, info.capabilities?.execution === true)}</Alert>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap>
              {result.outcome.store === 'engineering' ? <>
                <Button component={Link} to={`/engineering/registry?${outcomeQuery(result.outcome, result.generationId)}`}>Abrir en registro</Button>
                <Button component={Link} to={`/engineering/calidad?${outcomeQuery(result.outcome, result.generationId)}`}>Comprobar calidad</Button>
              </> : <Button component={Link} to={result.outcome.specKind === 'Agent' ? '/agents' : '/workflows'}>Abrir runtime (última versión)</Button>}
              <Button component={Link} to={`/engineering/compositor?${outcomeQuery(result.outcome, result.generationId)}`}>Añadir a proyecto</Button>
            </Stack>
            <JsonBox data={result} max={220} />
          </Stack>
        </Box>
      )}
    </Box>
  )
}
