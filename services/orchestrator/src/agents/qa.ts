import { BaseAgent } from './base-agent';
import { getWorkspace } from '../tools/workspace';

export class QAAgent extends BaseAgent {
    constructor() {
        super('qa');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const requestId = task.request_id as string;

        const iteration = (task.iteration as number) ?? 0;
        const maxIterations = (task.max_iterations as number) ?? 3;

        const depOutputs = (inputData?.dependency_outputs as Record<string, any>) || {};
        const acceptanceCriteria = (inputData?.acceptance_criteria as string[]) || [];
        const wsSlug = inputData?.workspace_slug as string | undefined;

        // ── Read workspace contracts (sources of truth) ───────────────────────────
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};
        let sharedTypes = '';

        let workspaceFiles: string[] = [];
        let workspaceFilesText = 'Workspace vacío o no accesible.';
        let hasDockerCompose = false;
        let hasReadme = false;
        let hasSharedTypes = false;

        if (wsSlug) {
            try {
                const ws = getWorkspace(wsSlug);
                workspaceFiles = await ws.listFiles();
                hasDockerCompose = workspaceFiles.some(f => f === 'docker-compose.yml' || f.endsWith('/docker-compose.yml'));
                hasReadme = workspaceFiles.some(f => f === 'README.md' || f.endsWith('/README.md'));
                hasSharedTypes = workspaceFiles.some(f => f.includes('shared/types'));
                workspaceFilesText = workspaceFiles.length > 0
                    ? `Archivos en workspace (${workspaceFiles.length} total):\n${workspaceFiles.map(f => `  - ${f}`).join('\n')}`
                    : `Workspace ${wsSlug} existe pero NO contiene archivos.`;

                try {
                    const raw = await ws.readFile('PROJECT_MANIFEST.json');
                    manifest = JSON.parse(raw);
                    console.log(`[QA] Read PROJECT_MANIFEST.json`);
                } catch {
                    console.warn(`[QA] Could not read PROJECT_MANIFEST.json`);
                }
                try {
                    const raw = await ws.readFile('API_CONTRACTS.json');
                    contracts = JSON.parse(raw);
                    console.log(`[QA] Read API_CONTRACTS.json`);
                } catch {
                    console.warn(`[QA] Could not read API_CONTRACTS.json`);
                }
                try {
                    sharedTypes = await ws.readFile('shared/types.ts');
                } catch { /* optional */ }
            } catch {
                workspaceFilesText = 'No se pudo acceder al workspace.';
            }
        }

        const apiPrefix = contracts.api_prefix || manifest.api_prefix || '/api';
        const manifestCriteria = manifest.acceptance_criteria || [];
        const allCriteria = [...new Set([...acceptanceCriteria, ...manifestCriteria])];
        const testMatrix = manifest.test_matrix as Record<string, any[]> | undefined;

        // ── Read critical source files for deep code inspection ───────────────────
        // QA reads actual code, not just file names — this is how it finds real issues
        const sourceFiles: Record<string, string> = {};
        if (wsSlug) {
            const ws2 = getWorkspace(wsSlug);
            const filesToRead = [
                // Backend entry — verifies api_prefix in actual route registration
                'backend/src/index.ts', 'backend/src/app.ts', 'backend/src/server.ts',
                // Backend routes — verifies endpoint paths
                'backend/src/routes/index.ts',
                // Frontend API client — verifies fetch URL construction
                'frontend/src/lib/api.ts', 'frontend/src/lib/apiClient.ts',
                // Frontend types — verifies field names used
                'frontend/src/types/index.ts', 'frontend/src/types/product.ts',
                // DB schema — verifies field names at persistence layer
                'backend/prisma/schema.prisma',
            ];
            for (const f of filesToRead) {
                try {
                    const content = await ws2.readFile(f);
                    sourceFiles[f] = content;
                } catch { /* file doesn't exist — ok */ }
            }
            // Also read first routes file found
            const routeFile = workspaceFiles.find(f =>
                f.includes('/routes/') && (f.endsWith('.ts') || f.endsWith('.js'))
            );
            if (routeFile && !sourceFiles[routeFile]) {
                try { sourceFiles[routeFile] = await ws2.readFile(routeFile); } catch { /* ok */ }
            }
        }

        // ── Programmatic coherence checks on real code ────────────────────────────
        const preCheckIssues: any[] = [];

        // 1. Infrastructure files
        if (!hasDockerCompose) {
            preCheckIssues.push({
                severity: 'critical', agent: 'backend', file: 'docker-compose.yml',
                description: 'docker-compose.yml AUSENTE en raíz — no se puede levantar el stack',
                fix: 'Generar docker-compose.yml con servicios: app, postgres, redis si aplica',
            });
        }
        if (!hasReadme) {
            preCheckIssues.push({
                severity: 'high', agent: 'backend', file: 'README.md',
                description: 'README.md AUSENTE en raíz — falta documentación de setup',
                fix: 'Generar README.md con prerequisites, env vars, install, migrate y start commands',
            });
        }
        if (!hasSharedTypes && workspaceFiles.some(f => f.includes('backend/'))) {
            preCheckIssues.push({
                severity: 'high', agent: 'backend', file: 'shared/types.ts',
                description: 'shared/types.ts AUSENTE — frontend no tiene fuente de verdad de tipos',
                fix: 'Generar shared/types.ts con interfaces TypeScript exportadas en camelCase',
            });
        }

        // 2. API prefix coherence — read actual backend source code
        const backendEntryContent = sourceFiles['backend/src/index.ts']
            || sourceFiles['backend/src/app.ts']
            || sourceFiles['backend/src/server.ts'] || '';
        const routeFileContent = Object.entries(sourceFiles)
            .find(([k]) => k.includes('/routes/'))?.[1] || '';
        const backendCode = backendEntryContent + routeFileContent;

        if (backendCode && apiPrefix) {
            // Check if the contract prefix appears in the backend code
            const hasCorrectPrefix = backendCode.includes(apiPrefix);
            // Check for common wrong prefixes
            const wrongPrefixes = ['/api/v1', '/api/v2', '/api'].filter(p => p !== apiPrefix);
            const usedWrongPrefix = wrongPrefixes.find(p =>
                backendCode.includes(`'${p}`) || backendCode.includes(`"${p}`) || backendCode.includes(`\`${p}`)
            );
            if (!hasCorrectPrefix && usedWrongPrefix) {
                preCheckIssues.push({
                    severity: 'critical', agent: 'backend', file: 'backend/src/index.ts',
                    description: `API prefix INCOHERENTE: contrato define "${apiPrefix}" pero el backend usa "${usedWrongPrefix}"`,
                    fix: `Cambiar todas las rutas en backend/src/index.ts y archivos de routes/ para usar "${apiPrefix}" exactamente`,
                });
            }
        }

        // 3. Frontend URL coherence — read actual fetch calls
        const frontendApiContent = sourceFiles['frontend/src/lib/api.ts']
            || sourceFiles['frontend/src/lib/apiClient.ts'] || '';
        if (frontendApiContent && apiPrefix) {
            const hasCorrectPrefix = frontendApiContent.includes(apiPrefix);
            const wrongPrefixes = ['/api/v1', '/api/v2', '/api'].filter(p => p !== apiPrefix);
            const usedWrongPrefix = wrongPrefixes.find(p =>
                frontendApiContent.includes(`'${p}`) || frontendApiContent.includes(`"${p}`) || frontendApiContent.includes(`\`${p}`)
            );
            if (!hasCorrectPrefix && usedWrongPrefix) {
                preCheckIssues.push({
                    severity: 'critical', agent: 'frontend', file: 'frontend/src/lib/api.ts',
                    description: `Frontend llama a "${usedWrongPrefix}" pero el contrato y backend exponen "${apiPrefix}"`,
                    fix: `Cambiar la base URL en frontend/src/lib/api.ts para usar "${apiPrefix}"`,
                });
            }
        }

        // 4. Type name coherence — check Prisma schema vs shared/types.ts
        const prismaContent = sourceFiles['backend/prisma/schema.prisma'] || '';
        if (prismaContent && sharedTypes) {
            // Detect snake_case fields in Prisma that aren't mapped to camelCase
            const snakeCaseFields = prismaContent.match(/^\s+[a-z]+_[a-z_]+\s/gm) || [];
            const unmappedSnake = snakeCaseFields
                .map(f => f.trim().split(/\s/)[0])
                .filter(f => !prismaContent.includes(`@map("${f}")`));
            if (unmappedSnake.length > 0) {
                preCheckIssues.push({
                    severity: 'high', agent: 'dba', file: 'backend/prisma/schema.prisma',
                    description: `Campos snake_case sin @map en Prisma schema: ${unmappedSnake.slice(0, 4).join(', ')} — Prisma Client los expone en camelCase automáticamente pero el schema debe ser claro`,
                    fix: 'Verificar que los campos del schema coincidan con los tipos en shared/types.ts',
                });
            }
        }

        // ── Update global_state.json DoD items based on programmatic checks ──────
        if (wsSlug) {
            const dodUpdates: Array<{ id: string; status: 'pass' | 'fail' | 'pending'; evidence: string }> = [
                { id: 'DOD-INF-01', status: workspaceFiles.some(f => f === 'Dockerfile') ? 'pass' : 'fail', evidence: workspaceFiles.some(f => f === 'Dockerfile') ? 'Dockerfile verificado en raíz del workspace' : 'Dockerfile AUSENTE en workspace root — blocker crítico' },
                { id: 'DOD-INF-02', status: hasReadme ? 'pass' : 'fail', evidence: hasReadme ? 'README.md verificado en workspace' : 'README.md AUSENTE' },
                { id: 'DOD-INF-03', status: hasDockerCompose ? 'pass' : 'pending', evidence: hasDockerCompose ? 'docker-compose.yml verificado' : 'docker-compose.yml no aplica o pendiente' },
                { id: 'DOD-INF-04', status: hasSharedTypes ? 'pass' : 'pending', evidence: hasSharedTypes ? 'shared/types.ts verificado' : 'shared/types.ts no aplica o pendiente' },
            ];
            // Mark acceptance criteria DoD items based on functional checks
            (manifest.acceptance_criteria || []).forEach((criterion: string, i: number) => {
                const dodId = `DOD-FN-${String(i + 1).padStart(2, '0')}`;
                // These will be verified by the LLM — mark as pending for now, auditor will finalize
                dodUpdates.push({ id: dodId, status: 'pending', evidence: 'Pendiente de verificación LLM en iteración QA' });
            });
            await this.updateGlobalState(wsSlug, {
                dod_updates: dodUpdates,
                summary: `QA iteration ${iteration + 1}: ${preCheckIssues.length} pre-check issues found`,
            });
        }

        // ── Build source code context for LLM (real code, not summaries) ─────────
        const sourceCodeSections = Object.entries(sourceFiles)
            .map(([file, content]) => `### ${file}:\n\`\`\`typescript\n${content.substring(0, 800)}\n\`\`\``)
            .join('\n\n');

        const agentOutputsSections = Object.entries(depOutputs)
            .map(([agent, out]) => {
                const outStr = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
                return `### Output del agente "${agent}":\n${outStr.substring(0, 1000)}`;
            })
            .join('\n\n---\n\n');

        const previousNotes = inputData?.previous_qa_summary
            ? `\n## Revisión anterior (iteración ${iteration}):\n${inputData.previous_qa_summary}`
            : '';

        const criteriaSec = allCriteria.length > 0
            ? `\n## Acceptance Criteria (del PROJECT_MANIFEST.json):\n${allCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
            : '';

        const briefSec = manifest.title
            ? `\n## Project Brief:\nTítulo: ${manifest.title}\nObjetivo: ${manifest.objective || 'N/A'}\nFeatures: ${(manifest.features || []).join(', ')}\nOut of scope: ${(manifest.out_of_scope || []).join(', ')}`
            : '';

        const contractsSec = contracts.api_prefix
            ? `\n## Contratos vinculantes (API_CONTRACTS.json):\nAPI Prefix vinculante: ${apiPrefix}\nEndpoints definidos: ${(contracts.endpoints || []).map((e: any) => `${e.method} ${e.path}`).join(', ')}`
            : '';

        const sharedTypesSec = sharedTypes
            ? `\n## shared/types.ts (fuente de verdad de tipos):\n\`\`\`typescript\n${sharedTypes.substring(0, 800)}\n\`\`\``
            : '';

        // ── Build test matrix section ──────────────────────────────────────────────
        const buildMatrixSection = (matrix: Record<string, any[]> | undefined): string => {
            if (!matrix) return '';
            const categories = ['smoke', 'contract', 'functional', 'integration', 'security'];
            const lines: string[] = ['\n## TEST MATRIX (definida por el Lead — ejecuta en este orden):'];
            for (const cat of categories) {
                const cases = matrix[cat];
                if (!Array.isArray(cases) || cases.length === 0) continue;
                lines.push(`\n### ${cat.toUpperCase()} TESTS`);
                for (const tc of cases) {
                    const agents = tc.agents ? tc.agents.join('+') : (tc.agent || '?');
                    lines.push(`[${tc.id}] [${(tc.priority || 'high').toUpperCase()}] [${agents}] ${tc.description}`);
                    lines.push(`  → Esperado: ${tc.expected || 'ver descripción'}`);
                    if (tc.feature) lines.push(`  → Feature: ${tc.feature}`);
                }
            }
            return lines.join('\n');
        };
        const testMatrixSec = buildMatrixSection(testMatrix);

        const prompt = `
Eres un QA Engineer senior. Tu trabajo es ejecutar la test_matrix definida por el Lead
y auditar el código fuente real. No improvises qué probar — sigue la matriz en orden.
Iteración: ${iteration + 1} de ${maxIterations}.

## Request Original: ${description}
${briefSec}
${contractsSec}
${sharedTypesSec}
${testMatrixSec}
${criteriaSec}
${previousNotes}

## Estado programático (ya verificado en código — NO re-evaluar):
- docker-compose.yml: ${hasDockerCompose ? '✓ PASS' : '✗ FAIL → issue crítico inyectado'}
- README.md: ${hasReadme ? '✓ PASS' : '✗ FAIL → issue alto inyectado'}
- shared/types.ts: ${hasSharedTypes ? '✓ PASS' : '✗ FAIL'}
- API prefix backend: ${backendCode && apiPrefix && backendCode.includes(apiPrefix) ? `✓ PASS ("${apiPrefix}" en código)` : backendCode ? `✗ FAIL — "${apiPrefix}" NO encontrado en backend/src/` : '(sin código legible)'}
- API prefix frontend: ${frontendApiContent && apiPrefix && frontendApiContent.includes(apiPrefix) ? `✓ PASS ("${apiPrefix}" en código)` : frontendApiContent ? `✗ FAIL — "${apiPrefix}" NO encontrado en frontend/src/lib/api.ts` : '(sin código legible)'}

## Código fuente real (úsalo para evaluar los test cases):
${sourceCodeSections || '(no se pudieron leer archivos de código fuente)'}

## Archivos del workspace (${workspaceFiles.length} total):
${workspaceFilesText}

## Outputs de los agentes:
${agentOutputsSections || 'No hay outputs.'}

══════════════════════════════════════════════════════════════
INSTRUCCIONES DE EJECUCIÓN
══════════════════════════════════════════════════════════════

${testMatrix
    ? `Ejecuta CADA test case de la test_matrix en orden: smoke → contract → functional → integration → security.
Para cada uno determina PASS o FAIL con evidencia del código fuente.
Un FAIL sin evidencia concreta ("no se pudo verificar") cuenta como WARNING, no como issue.`
    : `No hay test_matrix definida. Audita usando los acceptance_criteria como guía.`
}

Reglas de atribución de issues:
- agent: "architect" → contrato/diseño incorrecto
- agent: "dba" → schema de BD incorrecto o migración faltante
- agent: "backend" → endpoint faltante, api_prefix incorrecto, docker-compose/README ausente
- agent: "frontend" → UI rota, tipos incorrectos, fetch a URL equivocada
- agent: "general" → problema transversal

Responde SOLO en JSON válido:
{
  "verdict": "approved" | "rejected",
  "score": 1-10,
  "test_results": [
    {
      "id": "SM-01",
      "status": "PASS" | "FAIL" | "WARN",
      "evidence": "qué encontraste en el código que justifica el resultado",
      "agent": "backend|frontend|architect|dba|general"
    }
  ],
  "issues": [
    {
      "severity": "critical|high|medium|low",
      "agent": "architect|dba|backend|frontend|general",
      "test_case": "SM-01 | CT-02 | FN-03 | null",
      "file": "ruta/archivo.ts o null",
      "description": "descripción específica y accionable con referencia al código",
      "fix": "cómo corregirlo exactamente"
    }
  ],
  "security_findings": [
    { "vulnerability": "tipo", "severity": "critical|high|medium|low", "agent": "backend|frontend", "description": "dónde y cómo", "fix": "cómo mitigar" }
  ],
  "summary": "resumen: X/Y test cases PASS, issues críticos: N, por qué approved/rejected"
}
`;

        let parsed: any;
        try {
            parsed = await this.thinkJSON<any>(prompt, ['verdict', 'score', 'issues']);
            // Inject pre-check issues (programmatic findings take precedence)
            if (!parsed.issues) parsed.issues = [];
            parsed.issues = [...preCheckIssues, ...parsed.issues];
            // Auto-reject if critical infrastructure is missing
            if (preCheckIssues.some(i => i.severity === 'critical') && parsed.verdict === 'approved') {
                parsed.verdict = 'rejected';
                parsed.summary = `[Auto-QA] Infraestructura crítica faltante. ${parsed.summary || ''}`;
            }
        } catch (err) {
            console.error(`[QA] thinkJSON failed: ${(err as Error).message}`);
            return JSON.stringify({
                verdict: 'rejected',
                score: 0,
                issues: preCheckIssues,
                security_findings: [],
                test_plan: [],
                summary: `QA audit failed: ${(err as Error).message}`,
            });
        }

        try {
            if (parsed.verdict === 'approved' || iteration >= maxIterations - 1) {
                if (parsed.verdict === 'rejected' && iteration >= maxIterations - 1) {
                    parsed.summary = `[Max iteraciones ${maxIterations}] ${parsed.summary}`;
                    console.warn(`[QA] Max iterations reached for request ${requestId}`);
                }
                // Update global_state handshake with QA final verdict
                if (wsSlug) {
                    await this.updateGlobalState(wsSlug, {
                        artifacts_delivered: ['QA_REPORT.md'],
                        summary: `QA verdict: ${parsed.verdict} (score: ${parsed.score}/10) — ${parsed.summary?.substring(0, 100)}`,
                    });
                }
                return JSON.stringify(parsed);
            }

            const allIssues = [
                ...(parsed.issues || []),
                ...(parsed.security_findings || []).map((f: any) => ({
                    severity: f.severity,
                    agent: f.agent,
                    file: null,
                    description: `[SECURITY] ${f.vulnerability}: ${f.description}`,
                    fix: f.fix,
                })),
            ];

            const actionableIssues = allIssues.filter(
                (i: any) => ['critical', 'high'].includes(i.severity?.toLowerCase())
            );

            const agentIssues: Record<string, any[]> = {};
            for (const issue of actionableIssues) {
                const agent = issue.agent || 'backend';
                if (!['architect', 'dba', 'backend', 'frontend'].includes(agent)) continue;
                if (!agentIssues[agent]) agentIssues[agent] = [];
                agentIssues[agent].push(issue);
            }

            if (!Object.keys(agentIssues).length && allIssues.length > 0) {
                const byAgent: Record<string, any[]> = {};
                for (const issue of allIssues) {
                    const a = issue.agent || 'backend';
                    if (!['architect', 'dba', 'backend', 'frontend'].includes(a)) continue;
                    if (!byAgent[a]) byAgent[a] = [];
                    byAgent[a].push(issue);
                }
                const topAgent = Object.entries(byAgent).sort((a, b) => b[1].length - a[1].length)[0];
                if (topAgent) agentIssues[topAgent[0]] = topAgent[1];
            }

            if (!Object.keys(agentIssues).length) {
                return JSON.stringify(parsed);
            }

            const revisionTasks: Record<string, unknown>[] = [];

            for (const [agentId, issues] of Object.entries(agentIssues)) {
                const issueList = issues
                    .map((i: any) => `  - [${(i.severity || 'HIGH').toUpperCase()}] ${i.description}\n    Fix: ${i.fix || 'ver contexto'}${i.file ? `\n    File: ${i.file}` : ''}`)
                    .join('\n');

                const revTask = await this.createPendingTask(
                    agentId,
                    `REVISIÓN QA — Iteración ${iteration + 1}/${maxIterations - 1}\n\n` +
                    `Request original: ${description}\n` +
                    `API Prefix vinculante: ${apiPrefix}\n\n` +
                    `Problemas críticos encontrados por QA (corrige TODOS):\n${issueList}\n\n` +
                    `Genera archivos COMPLETOS y corregidos. No hagas cambios parciales.`,
                    requestId,
                    {
                        original_request: description,
                        workspace_slug: wsSlug,
                        workspace_path: inputData?.workspace_path,
                        manifest,
                        qa_issues: issues,
                        is_revision: true,
                        iteration: iteration + 1,
                    },
                    'revision',
                    {
                        depends_on: [],
                        iteration: iteration + 1,
                        max_iterations: maxIterations,
                        original_agent_id: agentId,
                    }
                );
                revisionTasks.push(revTask);
            }

            // Summarize failed test cases for next QA iteration
            const failedTests = (parsed.test_results || [])
                .filter((t: any) => t.status === 'FAIL')
                .map((t: any) => `${t.id}: ${t.evidence}`)
                .join('; ');

            await this.createPendingTask(
                'qa',
                description,
                requestId,
                {
                    original_request: description,
                    workspace_slug: wsSlug,
                    workspace_path: inputData?.workspace_path,
                    manifest,
                    acceptance_criteria: allCriteria,
                    previous_qa_summary: `${parsed.summary}${failedTests ? ` | Tests fallidos: ${failedTests}` : ''}`,
                },
                'review',
                {
                    depends_on: revisionTasks.map(t => t.id as string),
                    iteration: iteration + 1,
                    max_iterations: maxIterations,
                }
            );

            for (const revTask of revisionTasks) {
                await this.dispatchTask(revTask, revTask.agent_id as string);
            }

            console.log(`[QA] Iteration ${iteration + 1}: revision for [${Object.keys(agentIssues).join(', ')}]`);

            return JSON.stringify({
                ...parsed,
                action: 'revision_requested',
                revision_agents: Object.keys(agentIssues),
                critical_issues_count: actionableIssues.length,
                next_iteration: iteration + 1,
            });
        } catch (err) {
            console.error(`[QA] Iteration logic error: ${(err as Error).message}`);
            return JSON.stringify(parsed);
        }
    }
}
