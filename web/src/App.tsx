import { useEffect, useMemo, useRef, useState } from 'react';
import {
  completeStagedProject, createStagedProject, fetchHealth, fetchProjects,
  fetchRunDetail, fetchRuns, fetchStagedStructure, fetchWorkspaceStructure,
  getEventsUrl, importGitHubRepo, startAuditRun, uploadProjectBatch
} from './api';
import { analyzeFolderSelection, formatBytes, type FolderSelectionSummary } from './filter';
import { downloadAuditPdf } from './pdf';
import {
  AGENTS, type AgentId, type AuditEvent, type AuditReport, type HealthInfo,
  type ProjectAreaSummary, type RunListItem, type Severity, type StagedProjectSummary
} from './types';

type InputTab = 'folder' | 'github' | 'workspace';
type LiveAgentState = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

const AGENT_META: Record<AgentId, { label: string; skill: string }> = {
  architecture: { label: 'Arquitectura', skill: 'architecture-review' },
  security: { label: 'Seguridad', skill: 'security-audit' },
  quality: { label: 'Calidad', skill: 'code-quality' },
  testing: { label: 'Testing', skill: 'testing-review' }
};

const STATE_LABEL: Record<LiveAgentState, string> = {
  pending: 'Pendiente',
  running: 'Ejecutando',
  completed: 'Completado',
  failed: 'Fallido',
  skipped: 'Omitido'
};

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Crítica',
  high: 'Alta',
  medium: 'Media',
  low: 'Baja'
};

const DEFAULT_LIMITS = {
  maxFiles: 500,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 12 * 1024 * 1024,
  maxBatchBytes: 4 * 1024 * 1024,
  ttlMs: 3600000
};

const ACTIVE_RUN_KEY = 'codeguard_active_run_id';

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [tab, setTab] = useState<InputTab>('folder');

  // Workspace & staged projects
  const [workspaceProjects, setWorkspaceProjects] = useState<string[]>([]);
  const [selectedWorkspace, setSelectedWorkspace] = useState<string>('');
  const [availableAreas, setAvailableAreas] = useState<ProjectAreaSummary[]>([]);
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [batchNumber, setBatchNumber] = useState<number>(1);

  // Folder selection state
  const [folderSummary, setFolderSummary] = useState<FolderSelectionSummary<File> | null>(null);
  const [scanningFolder, setScanningFolder] = useState<number | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ sent: number; total: number; phase: string } | null>(null);
  const [stagedProject, setStagedProject] = useState<StagedProjectSummary | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // GitHub state
  const [githubUrl, setGithubUrl] = useState('');
  const [githubLoading, setGithubLoading] = useState(false);

  // Audit options
  const [dryRun, setDryRun] = useState(false);
  const [cbmEnabled, setCbmEnabled] = useState(false);

  // Active run & SSE state
  const [activeRunId, setActiveRunId] = useState<string | null>(() => sessionStorage.getItem(ACTIVE_RUN_KEY));
  const [runStatus, setRunStatus] = useState<'idle' | 'running' | 'completed' | 'failed'>('idle');
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<RunListItem[]>([]);

  // Dashboard filters
  const [filterAgent, setFilterAgent] = useState<'all' | AgentId>('all');
  const [filterSeverity, setFilterSeverity] = useState<'all' | Severity>('all');
  const [filterQuery, setFilterQuery] = useState('');

  const limits = health?.limits ?? DEFAULT_LIMITS;

  useEffect(() => {
    void (async () => {
      try {
        const [h, p, r] = await Promise.all([fetchHealth(), fetchProjects(), fetchRuns()]);
        setHealth(h);
        setDryRun(!h.hasGeminiKey);
        setCbmEnabled(Boolean(h.cbmEnabled || h.cbmAvailable));
        setWorkspaceProjects(p.workspaceProjects);
        if (p.workspaceProjects.length > 0) setSelectedWorkspace(p.workspaceProjects[0]);
        setRecentRuns(r.runs);
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'No se pudo conectar con el backend de CodeGuard.');
      }
    })();
  }, []);

  // Load areas when workspace project changes
  useEffect(() => {
    if (tab !== 'workspace' || !selectedWorkspace) return;
    setSelectedAreas([]);
    setBatchNumber(1);
    void fetchWorkspaceStructure(selectedWorkspace)
      .then((res) => setAvailableAreas(res.areas))
      .catch(() => setAvailableAreas([]));
  }, [tab, selectedWorkspace]);

  // Reconnect SSE or fetch completed run whenever activeRunId changes
  useEffect(() => {
    if (!activeRunId) return;
    sessionStorage.setItem(ACTIVE_RUN_KEY, activeRunId);
    let closed = false;
    let source: EventSource | null = null;

    const loadDetail = async () => {
      try {
        const detail = await fetchRunDetail(activeRunId);
        if (closed) return;
        setRunStatus(detail.status);
        setEvents(detail.events ?? []);
        if (detail.report) setReport(detail.report);
        if (detail.error) setRunError(detail.error);

        if (detail.status === 'running') {
          source = new EventSource(getEventsUrl(activeRunId));
          source.onmessage = (msg) => {
            try {
              const ev = JSON.parse(msg.data) as AuditEvent;
              setEvents((prev) => {
                if (prev.some((p) => p.at === ev.at && p.message === ev.message && p.type === ev.type)) return prev;
                return [...prev, ev];
              });
              if (ev.type === 'finished') {
                source?.close();
                void fetchRunDetail(activeRunId).then((done) => {
                  setRunStatus(done.status);
                  setReport(done.report);
                  setRunError(done.error);
                  void fetchRuns().then((r) => setRecentRuns(r.runs));
                });
              }
            } catch {
              // Ignore malformed event
            }
          };
          source.onerror = () => {
            source?.close();
            void fetchRunDetail(activeRunId).then((done) => {
              if (closed) return;
              setRunStatus(done.status);
              if (done.report) setReport(done.report);
              if (done.error) setRunError(done.error);
              void fetchRuns().then((r) => setRecentRuns(r.runs));
            }).catch(() => {});
          };
        } else {
          void fetchRuns().then((r) => setRecentRuns(r.runs));
        }
      } catch (err) {
        if (!closed) {
          setRunError(err instanceof Error ? err.message : 'Error consultando la ejecución.');
        }
      }
    };

    void loadDetail();
    return () => {
      closed = true;
      source?.close();
    };
  }, [activeRunId]);

  const liveAgentStates = useMemo<Record<AgentId, LiveAgentState>>(() => {
    const states: Record<AgentId, LiveAgentState> = {
      architecture: 'pending',
      security: 'pending',
      quality: 'pending',
      testing: 'pending'
    };
    if (report) {
      for (const a of report.agents) states[a.agent] = a.state;
      return states;
    }
    for (const ev of events) {
      if (!ev.agent) continue;
      if (ev.type === 'agent-started') states[ev.agent] = 'running';
      else if (ev.type === 'agent-finished') states[ev.agent] = ev.message.includes('skipped') ? 'skipped' : 'completed';
      else if (ev.type === 'warning' && ev.message.includes('failed')) states[ev.agent] = 'failed';
    }
    return states;
  }, [events, report]);

  const filteredFindings = useMemo(() => {
    if (!report) return [];
    const q = filterQuery.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (filterAgent !== 'all' && f.agent !== filterAgent) return false;
      if (filterSeverity !== 'all' && f.severity !== filterSeverity) return false;
      if (!q) return true;
      return (
        f.title.toLowerCase().includes(q) ||
        f.file.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q) ||
        f.evidence.toLowerCase().includes(q) ||
        f.recommendation.toLowerCase().includes(q)
      );
    });
  }, [report, filterAgent, filterSeverity, filterQuery]);

  function handleFolderChange(files: FileList | null) {
    setApiError(null);
    setStagedProject(null);
    setSelectedAreas([]);
    setBatchNumber(1);
    if (!files || files.length === 0) {
      setFolderSummary(null);
      setAvailableAreas([]);
      setScanningFolder(null);
      return;
    }
    const snapshot = Array.from(files);
    setScanningFolder(snapshot.length);
    setFolderSummary(null);
    // Yield to browser paint so the loader appears immediately on huge folders (10k+ files).
    window.setTimeout(() => {
      const summary = analyzeFolderSelection(snapshot, limits);
      setFolderSummary(summary);
      setAvailableAreas(summary.areas);
      setScanningFolder(null);
    }, 30);
  }

  function toggleArea(area: string) {
    setSelectedAreas((prev) => (prev.includes(area) ? prev.filter((a) => a !== area) : [...prev, area]));
    setBatchNumber(1);
  }

  async function uploadSelectedFolder(): Promise<StagedProjectSummary> {
    if (!folderSummary || folderSummary.eligibleFiles.length === 0) {
      throw new Error('Selecciona una carpeta con al menos un archivo de código elegible.');
    }
    const total = folderSummary.eligibleFiles.length;
    setUploadProgress({ sent: 0, total, phase: 'Creando espacio temporal en el servidor...' });
    const created = await createStagedProject(folderSummary.folderName, {
      detectedFiles: folderSummary.totalDetectedFiles,
      detectedBytes: folderSummary.totalDetectedBytes,
      excludedFiles: folderSummary.excludedFiles
    });

    let batch: { path: string; content: string }[] = [];
    let batchBytes = 0;
    const maxBatchTarget = Math.min(limits.maxBatchBytes * 0.6, 1.5 * 1024 * 1024);
    let sent = 0;
    setUploadProgress({ sent: 0, total, phase: 'Leyendo y subiendo archivos filtrados...' });

    for (const item of folderSummary.eligibleFiles) {
      const content = await item.file.text();
      const approxBytes = content.length * 1.2 + item.relativePath.length + 64;
      if (batch.length >= 25 || (batch.length > 0 && batchBytes + approxBytes > maxBatchTarget)) {
        await uploadProjectBatch(created.id, batch);
        sent += batch.length;
        setUploadProgress({ sent, total, phase: 'Subiendo lotes de archivos filtrados...' });
        batch = [];
        batchBytes = 0;
      }
      batch.push({ path: item.relativePath, content });
      batchBytes += approxBytes;
    }

    if (batch.length > 0) {
      await uploadProjectBatch(created.id, batch);
      sent += batch.length;
      setUploadProgress({ sent, total, phase: 'Finalizando preparación del proyecto...' });
    }

    const completed = await completeStagedProject(created.id);
    setStagedProject(completed);
    setUploadProgress(null);
    return completed;
  }

  async function handleGitHubImport() {
    setApiError(null);
    setGithubLoading(true);
    setSelectedAreas([]);
    setBatchNumber(1);
    try {
      const staged = await importGitHubRepo(githubUrl);
      setStagedProject(staged);
      const struct = await fetchStagedStructure(staged.id).catch(() => null);
      if (struct) setAvailableAreas(struct.areas);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Error al importar repositorio de GitHub.');
    } finally {
      setGithubLoading(false);
    }
  }

  async function handleStartAudit() {
    setApiError(null);
    setRunError(null);
    setReport(null);
    setEvents([]);

    try {
      const common = {
        dryRun,
        cbmEnabled,
        ...(selectedAreas.length > 0 ? { focusPaths: selectedAreas } : {}),
        ...(batchNumber > 1 ? { batch: batchNumber } : {})
      };
      let payload: {
        project?: string;
        projectId?: string;
        dryRun: boolean;
        cbmEnabled: boolean;
        focusPaths?: string[];
        batch?: number;
      };

      if (tab === 'folder') {
        const prepared = stagedProject ?? (await uploadSelectedFolder());
        payload = { projectId: prepared.id, ...common };
      } else if (tab === 'github') {
        if (!stagedProject || stagedProject.source !== 'github') {
          const prepared = await importGitHubRepo(githubUrl);
          setStagedProject(prepared);
          payload = { projectId: prepared.id, ...common };
        } else {
          payload = { projectId: stagedProject.id, ...common };
        }
      } else {
        if (!selectedWorkspace) throw new Error('Selecciona un proyecto del servidor.');
        payload = { project: selectedWorkspace, ...common };
      }

      const started = await startAuditRun(payload);
      setRunStatus('running');
      setActiveRunId(started.id);
    } catch (err) {
      setUploadProgress(null);
      setApiError(err instanceof Error ? err.message : 'No se pudo iniciar la auditoría.');
    }
  }

  function handleResetAudit() {
    sessionStorage.removeItem(ACTIVE_RUN_KEY);
    setActiveRunId(null);
    setRunStatus('idle');
    setEvents([]);
    setReport(null);
    setRunError(null);
    setApiError(null);
    setFolderSummary(null);
    setStagedProject(null);
    setUploadProgress(null);
    setGithubUrl('');
    setSelectedAreas([]);
    setBatchNumber(1);
    setFilterAgent('all');
    setFilterSeverity('all');
    setFilterQuery('');
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (tab !== 'workspace') setAvailableAreas([]);
  }

  function exportJson() {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `codeguard-${report.project}-${report.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const isBusy = runStatus === 'running' || scanningFolder !== null || Boolean(uploadProgress) || githubLoading;

  const canAnalyze =
    !isBusy &&
    ((tab === 'folder' && Boolean(folderSummary && folderSummary.eligibleFiles.length > 0)) ||
      (tab === 'github' && githubUrl.trim().length > 0) ||
      (tab === 'workspace' && selectedWorkspace.length > 0));

  const ing = report?.summary.ingestion;
  const analyzedFilesList = useMemo(() => {
    if (!report) return [];
    if (report.summary.analyzedFiles && report.summary.analyzedFiles.length > 0) {
      return report.summary.analyzedFiles;
    }
    return [...new Set(report.agents.flatMap((a) => a.contextFiles))].sort();
  }, [report]);
  const analyzedCount = report?.dryRun
    ? 0
    : (ing?.analyzedByGeminiFiles ?? analyzedFilesList.length);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>CodeGuard AI</h1>
          <p className="subtitle">Orquestador determinista con 4 agentes Gemini (Arquitectura, Seguridad, Calidad y Testing)</p>
        </div>
        <div className="health-pills">
          <span className={`pill ${health ? 'pill-ok' : 'pill-warn'}`}>
            API: {health ? 'Conectada' : 'Sin conexión'}
          </span>
          {health && (
            <>
              <span className={`pill ${health.hasGeminiKey ? 'pill-ok' : 'pill-warn'}`}>
                Gemini: {health.hasGeminiKey ? health.model : 'Sin clave (solo dry-run)'}
              </span>
              <span className={`pill ${health.cbmAvailable ? 'pill-ok' : 'pill-warn'}`}>
                CBM: {health.cbmAvailable ? 'Disponible' : 'Fallback local'}
              </span>
            </>
          )}
        </div>
      </header>

      {apiError && <div className="alert alert-error">{apiError}</div>}
      {runError && <div className="alert alert-error">Error en la auditoría: {runError}</div>}

      <main className="main-grid">
        <section className="panel">
          <h2>1. Origen del proyecto</h2>
          <div className="tabs" role="tablist">
            <button className={tab === 'folder' ? 'tab active' : 'tab'} onClick={() => setTab('folder')}>
              Seleccionar carpeta
            </button>
            <button className={tab === 'github' ? 'tab active' : 'tab'} onClick={() => setTab('github')}>
              Repositorio GitHub
            </button>
            <button className={tab === 'workspace' ? 'tab active' : 'tab'} onClick={() => setTab('workspace')}>
              Proyectos locales
            </button>
          </div>

          {tab === 'folder' && (
            <div className="source-box">
              <p className="hint">
                Selecciona una carpeta de código (compatible con Chrome, Edge y Firefox modernos vía <code>webkitdirectory</code>).
                Se excluyen automáticamente <code>node_modules</code>, <code>.git</code>, <code>dist</code>, lockfiles, binarios, <code>.env</code> y claves antes de transferir.
              </p>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                webkitdirectory=""
                disabled={isBusy}
                onChange={(e) => handleFolderChange(e.target.files)}
                className="file-input"
              />
              {scanningFolder !== null && (
                <div className="loader-box" role="status" aria-live="polite">
                  <span className="spinner" aria-hidden="true" />
                  <span>Cargando y filtrando {scanningFolder.toLocaleString()} archivos en el navegador...</span>
                </div>
              )}
              {folderSummary && (
                <div className="summary-box">
                  <div><strong>Carpeta:</strong> {folderSummary.folderName}</div>
                  <div><strong>Detectados en carpeta:</strong> {folderSummary.totalDetectedFiles} ({formatBytes(folderSummary.totalDetectedBytes)})</div>
                  <div><strong>Seleccionados para subir:</strong> {folderSummary.eligibleFiles.length} ({formatBytes(folderSummary.eligibleBytes)})</div>
                  <div><strong>Descartados en navegador:</strong> {folderSummary.excludedFiles}</div>
                  {folderSummary.warnings.map((w, i) => (
                    <div key={i} className="inline-warn">{w}</div>
                  ))}
                </div>
              )}
              {uploadProgress && (
                <div className="loader-box loader-column" role="status" aria-live="polite">
                  <div className="loader-row">
                    <span className="spinner" aria-hidden="true" />
                    <span>
                      {uploadProgress.phase} ({uploadProgress.sent} / {uploadProgress.total} ·{' '}
                      {Math.round((uploadProgress.sent / Math.max(1, uploadProgress.total)) * 100)}%)
                    </span>
                  </div>
                  <progress value={uploadProgress.sent} max={uploadProgress.total} />
                </div>
              )}
            </div>
          )}

          {tab === 'github' && (
            <div className="source-box">
              <p className="hint">
                Pega la URL HTTPS de un repositorio <strong>público</strong> de GitHub (ej. <code>https://github.com/owner/repo</code>).
                No se ejecutan scripts, hooks ni submódulos.
              </p>
              <div className="row-input">
                <input
                  type="url"
                  value={githubUrl}
                  onChange={(e) => { setGithubUrl(e.target.value); setStagedProject(null); setAvailableAreas([]); }}
                  placeholder="https://github.com/usuario/repositorio"
                />
                <button className="btn-secondary" disabled={githubLoading || !githubUrl.trim()} onClick={handleGitHubImport}>
                  {githubLoading ? 'Importando...' : 'Preparar repo'}
                </button>
              </div>
              {githubLoading && (
                <div className="loader-box" role="status" aria-live="polite">
                  <span className="spinner" aria-hidden="true" />
                  <span>Descargando y filtrando repositorio público de GitHub...</span>
                </div>
              )}
              {stagedProject?.source === 'github' && (
                <div className="summary-box">
                  <div><strong>Repositorio listo:</strong> {stagedProject.name}</div>
                  <div><strong>Archivos aceptados:</strong> {stagedProject.acceptedFiles} ({formatBytes(stagedProject.totalBytes)}) | Omitidos: {stagedProject.skippedFiles}</div>
                </div>
              )}
            </div>
          )}

          {tab === 'workspace' && (
            <div className="source-box">
              <p className="hint">Proyectos disponibles en <code>WORKSPACE_ROOT</code> del servidor backend:</p>
              <select value={selectedWorkspace} onChange={(e) => setSelectedWorkspace(e.target.value)}>
                {workspaceProjects.length === 0 && <option value="">Sin proyectos disponibles</option>}
                {workspaceProjects.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </div>
          )}

          {availableAreas.length > 1 && (
            <details className="scope-box">
              <summary>
                Alcance y lote para proyectos grandes ({selectedAreas.length ? `${selectedAreas.length} área(s)` : 'todo el proyecto'} · Lote #{batchNumber})
              </summary>
              <p className="hint">
                Puedes auditar todo el proyecto con selección priorizada o enfocar el análisis en áreas específicas y avanzar por lotes.
              </p>
              <div className="area-chips">
                {availableAreas.slice(0, 14).map((a) => (
                  <button
                    key={a.area}
                    type="button"
                    className={`chip ${selectedAreas.includes(a.area) ? 'chip-active' : ''}`}
                    onClick={() => toggleArea(a.area)}
                  >
                    {a.area} ({a.fileCount})
                  </button>
                ))}
              </div>
              <div className="batch-row">
                <label>
                  Lote de archivos:
                  <select value={batchNumber} onChange={(e) => setBatchNumber(Number(e.target.value))}>
                    <option value={1}>Lote 1 (prioridad más alta)</option>
                    <option value={2}>Lote 2 (siguientes archivos)</option>
                    <option value={3}>Lote 3 (tercer bloque)</option>
                    <option value={4}>Lote 4 (cuarto bloque)</option>
                  </select>
                </label>
                {selectedAreas.length > 0 && (
                  <button type="button" className="btn-secondary" onClick={() => setSelectedAreas([])}>
                    Limpiar áreas
                  </button>
                )}
              </div>
            </details>
          )}

          <div className="options-row">
            <label className="checkbox-label">
              <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
              Modo simulación (dry-run: 0 tokens, sin llamadas a Gemini ni hallazgos ficticios)
            </label>
            <label className="checkbox-label">
              <input type="checkbox" checked={cbmEnabled} onChange={(e) => setCbmEnabled(e.target.checked)} />
              Usar Codebase Memory MCP {health?.cbmAvailable ? '(detectado en el servidor)' : '(con fallback automático)'}
            </label>
          </div>

          <div className="actions-row">
            <button className="btn-primary btn-with-spinner" disabled={!canAnalyze} onClick={handleStartAudit}>
              {(uploadProgress || runStatus === 'running') && <span className="spinner spinner-light" aria-hidden="true" />}
              {uploadProgress
                ? `Subiendo (${uploadProgress.sent}/${uploadProgress.total})...`
                : runStatus === 'running'
                  ? 'Auditando...'
                  : 'Analizar proyecto'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={isBusy}
              onClick={handleResetAudit}
            >
              Limpiar / Nueva auditoría
            </button>
          </div>
        </section>

        <section className="panel">
          <h2>2. Estado de los cuatro agentes</h2>
          <div className="agents-grid">
            {AGENTS.map((agentId) => {
              const state = liveAgentStates[agentId];
              const runInfo = report?.agents.find((a) => a.agent === agentId);
              return (
                <div key={agentId} className={`agent-card state-${state}`}>
                  <div className="agent-header">
                    <strong>{AGENT_META[agentId].label}</strong>
                    <span className={`badge badge-${state}`}>{STATE_LABEL[state]}</span>
                  </div>
                  <div className="agent-skill">{AGENT_META[agentId].skill}</div>
                  {runInfo && (
                    <div className="agent-metrics">
                      <span>Hallazgos: <strong>{runInfo.findings.length}</strong></span>
                      <span>Archivos: {runInfo.contextFiles.length}</span>
                      <span>Tokens: {runInfo.usage.totalTokens}</span>
                      <span>{(runInfo.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                  )}
                  {runInfo?.diagnostics && runInfo.diagnostics.rejectedFindings > 0 && (
                    <div className="inline-warn">Descartados: {runInfo.diagnostics.rejectedFindings}</div>
                  )}
                  {runInfo?.error && <div className="agent-error">{runInfo.error}</div>}
                </div>
              );
            })}
          </div>

          {events.length > 0 && (
            <details className="events-log" open={runStatus === 'running'}>
              <summary>Registro de eventos en vivo ({events.length})</summary>
              <ul>
                {events.map((ev, idx) => (
                  <li key={idx}>
                    <code>{new Date(ev.at).toLocaleTimeString()}</code>{' '}
                    <strong>[{ev.agent ?? ev.type}]</strong> {ev.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </main>

      {report && (
        <section className="panel results-panel">
          <div className="results-header">
            <div>
              <h2>3. Resultados: {report.project}</h2>
              <p className="subtitle">
                {report.dryRun
                  ? 'Ejecución en modo simulación (dry-run): 0 tokens y 0 hallazgos reales.'
                  : `Auditoría completada en ${(report.summary.durationMs / 1000).toFixed(2)}s con ${report.summary.usage.totalTokens} tokens reportados por Gemini.`}
              </p>
            </div>
            <div className="export-actions">
              <button type="button" className="btn-secondary" onClick={handleResetAudit}>Nueva auditoría</button>
              <button className="btn-secondary" onClick={exportJson}>Exportar JSON</button>
              <button className="btn-primary" onClick={() => downloadAuditPdf(report)}>Exportar PDF</button>
            </div>
          </div>

          <div className="kpi-grid">
            <div className="kpi"><span>Hallazgos</span><strong>{report.summary.findings}</strong></div>
            <div className="kpi kpi-critical"><span>Crítica</span><strong>{report.summary.bySeverity.critical}</strong></div>
            <div className="kpi kpi-high"><span>Alta</span><strong>{report.summary.bySeverity.high}</strong></div>
            <div className="kpi kpi-medium"><span>Media</span><strong>{report.summary.bySeverity.medium}</strong></div>
            <div className="kpi kpi-low"><span>Baja</span><strong>{report.summary.bySeverity.low}</strong></div>
            <div className="kpi"><span>Detectados</span><strong>{ing?.detectedFiles ?? (report.summary.eligibleFiles + report.summary.excludedEntries)}</strong></div>
            <div className="kpi"><span>Excluidos totales</span><strong>{ing?.totalExcludedFiles ?? report.summary.excludedEntries}</strong></div>
            <div className="kpi"><span>Indexados</span><strong>{ing?.indexedFiles ?? report.summary.eligibleFiles}</strong></div>
            <div className="kpi"><span>Analizados por Gemini</span><strong>{analyzedCount}</strong></div>
            <div className="kpi"><span>Tokens (in / out)</span><strong>{report.summary.usage.inputTokens} / {report.summary.usage.outputTokens}</strong></div>
          </div>

          <div className="meta-bar">
            <span><strong>Lenguajes:</strong> {report.summary.languages.join(', ') || 'No detectados'}</span>
            <span><strong>CBM:</strong> {report.summary.cbmUsed ? 'Activo' : 'Inactivo'} ({report.summary.cbmNote})</span>
            {ing && (
              <span>
                <strong>Desglose de exclusión:</strong> navegador {ing.browserExcludedFiles} · servidor {ing.backendExcludedFiles} · enviados {ing.uploadedFiles} ({formatBytes(ing.uploadedBytes)}) · fuera de este lote {ing.unanalyzedEligibleFiles}
              </span>
            )}
          </div>

          {analyzedFilesList.length > 0 && (
            <details className="events-log">
              <summary>
                Archivos efectivamente enviados a Gemini ({analyzedFilesList.length} de {report.summary.eligibleFiles} indexados)
              </summary>
              <ul>
                {analyzedFilesList.map((filePath) => (
                  <li key={filePath}><code>{filePath}</code></li>
                ))}
              </ul>
            </details>
          )}

          {report.warnings.length > 0 && (
            <div className="alert alert-warn">
              <strong>Advertencias y limitaciones:</strong>
              <ul>
                {report.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          <div className="filters-bar">
            <select value={filterAgent} onChange={(e) => setFilterAgent(e.target.value as 'all' | AgentId)}>
              <option value="all">Todos los agentes</option>
              {AGENTS.map((a) => <option key={a} value={a}>{AGENT_META[a].label}</option>)}
            </select>
            <select value={filterSeverity} onChange={(e) => setFilterSeverity(e.target.value as 'all' | Severity)}>
              <option value="all">Todas las severidades</option>
              <option value="critical">Crítica</option>
              <option value="high">Alta</option>
              <option value="medium">Media</option>
              <option value="low">Baja</option>
            </select>
            <input
              type="search"
              placeholder="Buscar por archivo, título, evidencia..."
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
          </div>

          {filteredFindings.length === 0 ? (
            <div className="empty-state">
              {report.findings.length === 0
                ? report.dryRun
                  ? 'Modo dry-run activo: no se ejecutó Gemini ni se inventaron hallazgos.'
                  : 'No se detectaron hallazgos verificables en los archivos analizados.'
                : 'Ningún hallazgo coincide con los filtros seleccionados.'}
            </div>
          ) : (
            <div className="findings-list">
              {filteredFindings.map((f, idx) => (
                <article key={`${f.agent}-${f.file}-${f.line ?? 'x'}-${idx}`} className="finding-card">
                  <div className="finding-head">
                    <span className={`sev sev-${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span>
                    <span className="agent-tag">{AGENT_META[f.agent].label}</span>
                    <h3>{f.title}</h3>
                  </div>
                  <div className="finding-file">
                    <code>{f.line ? `${f.file}:${f.line}` : f.file}</code>
                  </div>
                  <p>{f.description}</p>
                  <pre className="evidence-block">{f.evidence}</pre>
                  <p className="recommendation"><strong>Recomendación:</strong> {f.recommendation}</p>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {recentRuns.length > 0 && (
        <section className="panel">
          <h2>Historial reciente</h2>
          <div className="history-list">
            {recentRuns.slice(0, 8).map((item) => (
              <button
                key={item.id}
                className={`history-item ${item.id === activeRunId ? 'active' : ''}`}
                onClick={() => setActiveRunId(item.id)}
              >
                <span><strong>{item.project}</strong> {item.dryRun ? '(dry-run)' : ''}</span>
                <span>{item.status} · {item.findings ?? '—'} hallazgos</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
