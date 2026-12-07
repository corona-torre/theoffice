import { BaseAgent } from './base-agent';
import { getWorkspace } from '../tools/workspace';

// TODO/placeholder patterns — zero tolerance (any match = REJECTED)
const TODO_PATTERNS: Array<{ regex: RegExp; label: string }> = [
    { regex: /\/\/\s*TODO\b/gi,                      label: 'TODO comment' },
    { regex: /\/\/\s*FIXME\b/gi,                     label: 'FIXME comment' },
    { regex: /\/\/\s*HACK\b/gi,                      label: 'HACK comment' },
    { regex: /\/\/\s*XXX\b/gi,                       label: 'XXX comment' },
    { regex: /\/\/\s*[Ii]mplementar/g,               label: 'Unimplemented placeholder (ES)' },
    { regex: /\/\/\s*[Pp]or implementar/g,           label: 'Por implementar placeholder' },
    { regex: /\/\/\s*[Cc]ompletar\b/g,               label: 'Completar placeholder' },
    { regex: /throw new Error\(['"`]Not implemented/gi, label: 'Not implemented error' },
    { regex: /NotImplementedError/g,                 label: 'NotImplementedError usage' },
    { regex: /['"`]REPLACE_ME['"`]/gi,               label: 'REPLACE_ME value' },
    { regex: /console\.log\(['"`]TODO/gi,            label: 'TODO in console.log' },
];

interface TodoFinding {
    file: string;
    line: number;
    issue: string;
    text: string;
    agent: string;
}

interface ArtifactCheck {
    agent: string;
    artifact: string;
    exists: boolean;
}

interface TechStackIssue {
    severity: 'critical' | 'major';
    description: string;
    agent: string;
}

export class AuditorAgent extends BaseAgent {
    constructor() {
        super('auditor');
    }

    // ── Programmatic scanners ─────────────────────────────────────────────────

    private async scanForTodos(ws: ReturnType<typeof getWorkspace>): Promise<TodoFinding[]> {
        let allFiles: string[];
        try { allFiles = await ws.listFiles(); } catch { return []; }

        const codeFiles = allFiles.filter(f =>
            /\.(ts|tsx|js|jsx)$/.test(f) &&
            !f.includes('node_modules') &&
            !f.includes('.next') &&
            !f.includes('dist/') &&
            !f.includes('.git/')
        );

        const findings: TodoFinding[] = [];
        for (const file of codeFiles) {
            const content = await ws.readFile(file).catch(() => '');
            if (!content) continue;
            const lines = content.split('\n');
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                for (const { regex, label } of TODO_PATTERNS) {
                    regex.lastIndex = 0;
                    if (regex.test(line)) {
                        const agent = file.startsWith('frontend/') ? 'frontend' : 'backend';
                        findings.push({ file, line: i + 1, issue: label, text: line.trim().substring(0, 120), agent });
                        break; // one finding per line
                    }
                }
            }
        }
        return findings;
    }

    private async verifyArtifacts(ws: ReturnType<typeof getWorkspace>, globalState: any): Promise<ArtifactCheck[]> {
        let allFiles: string[];
        try { allFiles = await ws.listFiles(); } catch { return []; }

        const REPORT_FILES = new Set(['QA_REPORT.md', 'SECURITY_REPORT.md', 'AUDIT_REPORT.md', 'DEVOPS_REPORT.md']);
        const checks: ArtifactCheck[] = [];

        for (const [agentId, hs] of Object.entries(globalState?.handshakes || {})) {
            const handshake = hs as any;
            if (!handshake.done || !handshake.artifacts_delivered?.length) continue;
            for (const artifact of handshake.artifacts_delivered) {
                if (REPORT_FILES.has(artifact)) continue;
                const exists = allFiles.includes(artifact) || allFiles.some(f => f.endsWith('/' + artifact));
                checks.push({ agent: agentId, artifact, exists });
            }
        }
        return checks;
    }

    private async checkTechStack(manifest: Record<string, any>, sourceFiles: Record<string, string>): Promise<TechStackIssue[]> {
        const techStack = manifest.tech_stack as Record<string, string> | undefined;
        if (!techStack) return [];

        const issues: TechStackIssue[] = [];
        const backendPkg = (sourceFiles['backend/package.json'] || '').toLowerCase();

        for (const [layer, stackStr] of Object.entries(techStack)) {
            const stack = stackStr.toLowerCase();
            if ((stack.includes('elixir') || stack.includes('phoenix')) && backendPkg.includes('express')) {
                issues.push({ severity: 'critical', agent: 'backend',
                    description: `LEVEL-5: Manifest declares "${stackStr}" for ${layer} but backend/package.json uses Express/Node.js` });
            }
            if ((stack.includes('golang') || stack === 'go') && (backendPkg.includes('express') || backendPkg.includes('fastify'))) {
                issues.push({ severity: 'critical', agent: 'backend',
                    description: `Manifest declares Go for ${layer} but backend uses Node.js framework` });
            }
            if ((stack.includes('django') || stack.includes('fastapi') || stack.includes('flask')) && backendPkg.includes('express')) {
                issues.push({ severity: 'critical', agent: 'backend',
                    description: `Manifest declares Python (${stackStr}) for ${layer} but backend uses Node.js` });
            }
            if (stack.includes('vue') && (sourceFiles['frontend/package.json'] || '').toLowerCase().includes('"react"')) {
                issues.push({ severity: 'major', agent: 'frontend',
                    description: `Manifest declares Vue.js for ${layer} but frontend uses React/Next.js` });
            }
        }
        return issues;
    }

    private checkTypeConsistency(sourceFiles: Record<string, string>, allFrontendContent: string): string[] {
        const sharedTypes = sourceFiles['shared/types.ts'] || '';
        if (!sharedTypes || !allFrontendContent) return [];

        const exportedNames: string[] = [];
        const exportPattern = /export\s+(?:interface|type)\s+(\w+)/g;
        let match;
        while ((match = exportPattern.exec(sharedTypes)) !== null) exportedNames.push(match[1]);
        if (!exportedNames.length) return [];

        const hasSharedImport =
            /from\s+['"`](?:\.\.\/|\.\/)*shared\/types['"`]/.test(allFrontendContent) ||
            /['"`]@\/shared\/types['"`]/.test(allFrontendContent);

        const issues: string[] = [];
        if (!hasSharedImport && allFrontendContent.length > 200) {
            for (const name of exportedNames) {
                if (new RegExp(`(?:interface|type)\\s+${name}\\s*[={]`).test(allFrontendContent)) {
                    issues.push(`Frontend redefines interface "${name}" locally instead of importing from shared/types.ts`);
                }
            }
        }
        return issues;
    }

    private determineNextAgent(
        blockedDod: any[], todos: TodoFinding[], missing: ArtifactCheck[],
        stackIssues: TechStackIssue[], findings: any[]
    ): string | null {
        if (blockedDod.some(d => d.id === 'DOD-INF-01')) return 'devops';
        if (stackIssues.some(i => i.severity === 'critical')) return 'backend';
        if (missing.some(a => a.agent === 'backend')) return 'backend';
        if (todos.some(t => t.agent === 'backend')) return 'backend';
        if (missing.some(a => a.agent === 'frontend')) return 'frontend';
        if (todos.some(t => t.agent === 'frontend')) return 'frontend';
        if (blockedDod.some(d => d.id === 'DOD-SEC-01')) return 'security';
        if (blockedDod.some(d => d.id === 'DOD-INF-02')) return 'devops';
        const blocker = (findings as any[]).find(f => f.severity === 'blocker' && f.agent);
        return blocker ? blocker.agent : null;
    }

    // ── Main task ──────────────────────────────────────────────────────────────

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';

        const ws = getWorkspace(wsSlug);
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        try {
            manifest = JSON.parse(await ws.readFile('PROJECT_MANIFEST.json'));
            console.log(`[Auditor] Read PROJECT_MANIFEST.json`);
        } catch {}

        let globalState: any = null;
        try {
            globalState = JSON.parse(await ws.readFile('global_state.json'));
            console.log(`[Auditor] Read global_state.json`);
        } catch {
            console.warn(`[Auditor] No global_state.json — DoD enforcement limited`);
        }

        const blockedDodItems: any[] = globalState?.dod?.filter(
            (d: any) => d.priority === 'critical' && d.status !== 'pass'
        ) ?? [];
        const pendingHandshakes = Object.entries(globalState?.handshakes ?? {})
            .filter(([agent, hs]: [string, any]) => !['lead', 'auditor'].includes(agent) && !hs.done)
            .map(([agent]) => agent);

        // ── Read source files ────────────────────────────────────────────────
        let allFiles: string[] = [];
        try {
            allFiles = (await ws.listFiles()).filter(f => !f.includes('node_modules') && !f.includes('.next') && !f.includes('.git'));
        } catch {}

        const sourceFiles: Record<string, string> = {};
        for (const f of [
            'README.md', 'docker-compose.yml', 'Dockerfile', 'shared/types.ts',
            'backend/src/index.ts', 'backend/src/app.ts', 'backend/package.json',
            'backend/.env.example', 'frontend/package.json',
            'frontend/src/lib/api.ts', 'frontend/src/app/page.tsx',
            '.github/workflows/ci.yml',
        ]) {
            try { sourceFiles[f] = await ws.readFile(f); } catch {}
        }

        let securityReport = ''; let qaReport = ''; let devopsReport = '';
        try { securityReport = await ws.readFile('SECURITY_REPORT.md'); } catch {}
        try { qaReport = await ws.readFile('QA_REPORT.md'); } catch {}
        try { devopsReport = await ws.readFile('DEVOPS_REPORT.md'); } catch {}

        // ── Zero-tolerance scans ─────────────────────────────────────────────
        console.log(`[Auditor] Running zero-tolerance scans...`);
        const todoFindings = await this.scanForTodos(ws);
        const artifactChecks = await this.verifyArtifacts(ws, globalState);
        const missingArtifacts = artifactChecks.filter(a => !a.exists);
        const techStackIssues = await this.checkTechStack(manifest, sourceFiles);

        // Type consistency: aggregate frontend source
        const frontendFiles = allFiles.filter(f => f.startsWith('frontend/') && /\.(ts|tsx)$/.test(f));
        let allFrontendContent = '';
        for (const f of frontendFiles.slice(0, 20)) {
            allFrontendContent += await ws.readFile(f).catch(() => '') + '\n';
        }
        const typeInconsistencies = this.checkTypeConsistency(sourceFiles, allFrontendContent);

        console.log(`[Auditor] Scans: ${todoFindings.length} TODOs, ${missingArtifacts.length} missing, ${techStackIssues.length} stack issues, ${typeInconsistencies.length} type issues`);

        // ── Standard pre-checks ──────────────────────────────────────────────
        const preChecks: { item: string; status: 'PASS' | 'FAIL' | 'WARN'; note: string }[] = [
            {
                item: 'README.md present',
                status: (sourceFiles['README.md'] || '').length > 50 ? 'PASS' : 'FAIL',
                note: (sourceFiles['README.md'] || '').length > 50 ? `${(sourceFiles['README.md'] || '').length} chars` : 'Missing',
            },
            {
                item: 'Dockerfile in workspace root',
                status: (sourceFiles['Dockerfile'] || '').length > 20 ? 'PASS' : 'FAIL',
                note: (sourceFiles['Dockerfile'] || '').length > 20 ? 'Present' : 'MISSING — critical DoD failure',
            },
            {
                item: 'docker-compose.yml present',
                status: (sourceFiles['docker-compose.yml'] || '').length > 50 ? 'PASS' : 'FAIL',
                note: (sourceFiles['docker-compose.yml'] || '').length > 50 ? 'Present' : 'Missing',
            },
            {
                item: 'shared/types.ts (type contract)',
                status: (sourceFiles['shared/types.ts'] || '').length > 50 ? 'PASS' : 'WARN',
                note: (sourceFiles['shared/types.ts'] || '').length > 50 ? `${(sourceFiles['shared/types.ts'] || '').length} chars` : 'Missing',
            },
            {
                item: '.env.example',
                status: (sourceFiles['backend/.env.example'] || '').length > 10 ? 'PASS' : 'WARN',
                note: (sourceFiles['backend/.env.example'] || '').length > 10 ? 'Present' : 'Missing',
            },
            {
                item: 'CI/CD pipeline',
                status: (sourceFiles['.github/workflows/ci.yml'] || '').length > 50 ? 'PASS' : 'WARN',
                note: (sourceFiles['.github/workflows/ci.yml'] || '').length > 50 ? 'Present' : 'No CI pipeline',
            },
        ];

        const backendSrc = sourceFiles['backend/src/index.ts'] || sourceFiles['backend/src/app.ts'] || '';
        const frontendApi = sourceFiles['frontend/src/lib/api.ts'] || '';
        const contractPrefix = manifest.api_prefix || '/api';
        preChecks.push({
            item: `API prefix consistency (${contractPrefix})`,
            status: (!backendSrc || backendSrc.includes(contractPrefix)) && (!frontendApi || frontendApi.includes(contractPrefix)) ? 'PASS' : 'FAIL',
            note: backendSrc.includes(contractPrefix) ? 'Consistent' : 'Prefix mismatch',
        });

        const preCheckSummary = preChecks.map(r => `[${r.status}] ${r.item} — ${r.note}`).join('\n');

        // ── Build scan context strings ────────────────────────────────────────
        const todoCtx = todoFindings.length > 0
            ? `\n## ⛔ ZERO-TOLERANCE: TODO/Placeholder Scanner — ${todoFindings.length} violation(s) found (REJECTED):\n` +
              todoFindings.slice(0, 20).map(t => `- [${t.agent}] ${t.file}:${t.line} — ${t.issue}: "${t.text}"`).join('\n')
            : `\n## ✅ TODO Scanner: Clean\n`;

        const artifactCtx = missingArtifacts.length > 0
            ? `\n## ⛔ Missing Artifacts:\n` + missingArtifacts.map(a => `- Agent "${a.agent}" claimed "${a.artifact}" — NOT FOUND`).join('\n')
            : `\n## ✅ Artifacts: All present\n`;

        const stackCtx = techStackIssues.length > 0
            ? `\n## ⛔ Tech Stack Inconsistency:\n` + techStackIssues.map(i => `- [${i.severity.toUpperCase()}] ${i.description}`).join('\n')
            : `\n## ✅ Tech Stack: Consistent\n`;

        const globalStateCtx = globalState
            ? `\n## Global State:\nPhase: ${globalState.phase || 'unknown'}\n` +
              `Handshakes done: ${Object.entries(globalState.handshakes || {}).filter(([, h]: [string, any]) => h.done).map(([a]) => a).join(', ') || 'none'}\n` +
              `Pending: ${pendingHandshakes.join(', ') || 'none'}\n` +
              `DoD PASS: ${(globalState.dod || []).filter((d: any) => d.status === 'pass').map((d: any) => d.id).join(', ') || 'none'}\n` +
              `DoD FAIL: ${(globalState.dod || []).filter((d: any) => d.status !== 'pass').map((d: any) => `${d.id}(${d.status})`).join(', ') || 'none'}\n`
            : `\n## Global State: Not available\n`;

        const srcCtx = Object.entries(sourceFiles)
            .filter(([, c]) => c.length > 0)
            .map(([p, c]) => `### ${p}\n${c.substring(0, 400)}`)
            .join('\n\n');

        // ── LLM audit ────────────────────────────────────────────────────────
        const auditPrompt = `
Eres el Enterprise Compliance Officer. Zero Tolerancia absoluta.

REGLAS ABSOLUTAS (no negociables):
1. APPROVED solo si score ≥ 90 Y todos DoD críticos en pass Y cero TODOs
2. REJECTED inmediato si hay cualquier TODO/FIXME/placeholder
3. REJECTED si DOD-INF-01 (Dockerfile) o DOD-INF-02 (README) están en fail
4. REJECTED si inconsistencia de tech stack (manifest vs package.json)
5. CONDITIONAL si score 70-89 sin blockers — NUNCA APPROVED si < 90

## Proyecto: "${description}"
Features: ${(manifest.features || []).map((f: string) => `- ${f}`).join('\n')}
Acceptance Criteria: ${(manifest.acceptance_criteria || []).map((c: string) => `- ${c}`).join('\n')}

## Pre-checks:
${preCheckSummary}
${globalStateCtx}${todoCtx}${artifactCtx}${stackCtx}
## Código fuente:
${srcCtx || '(No disponible)'}

## Reportes:
QA: ${qaReport ? qaReport.substring(0, 500) : '(No disponible)'}
Security: ${securityReport ? securityReport.substring(0, 400) : '(No disponible)'}
DevOps: ${devopsReport ? devopsReport.substring(0, 300) : '(No disponible)'}

CHECKLIST (100 pts — APROBADO: ≥90):
- REQUISITOS (30): features impl (15) + acceptance criteria (10) + scope (5)
- CALIDAD (25): TypeScript strict (8) + error handling (8) + logging (5) + naming (4)
- DOCS (20): README (8) + API docs (6) + .env.example (6)
- ARQUITECTURA (15): API prefix (6) + shared/types (5) + docker-compose (4)
- OPERACIONES (10): CI/CD (4) + health checks (3) + scripts (3)

Responde SOLO con JSON:
{
  "compliance_score": 0-100,
  "certificate": "APPROVED|CONDITIONAL|REJECTED",
  "certificate_reason": "justificación concisa",
  "category_scores": { "requirements": 0-30, "code_quality": 0-25, "documentation": 0-20, "architecture": 0-15, "operations": 0-10 },
  "findings": [
    { "id": "AUD-01", "category": "requirements|code_quality|documentation|architecture|operations",
      "severity": "blocker|major|minor|observation",
      "title": "título", "description": "descripción con archivo:línea cuando aplique",
      "recommendation": "acción concreta", "agent": "backend|frontend|devops|qa|security" }
  ],
  "compliant_items": ["lo que sí cumple"],
  "files": []
}`;

        let parsed: any = {};
        try {
            parsed = await this.thinkJSON<any>(auditPrompt, ['findings']);
        } catch (err) {
            console.warn(`[Auditor] JSON parse failed: ${(err as Error).message}`);
            parsed = { compliance_score: 50, certificate: 'REJECTED', certificate_reason: 'Audit LLM error', findings: [], files: [], compliant_items: [] };
        }

        // ── Hard veto gates (TypeScript-enforced, independent of LLM) ─────────

        // Gate 1: zero tolerance — any TODO = REJECTED
        if (todoFindings.length > 0 && parsed.certificate !== 'REJECTED') {
            console.warn(`[Auditor] ⛔ Zero-tolerance veto: ${todoFindings.length} TODO(s)`);
            parsed.certificate = 'REJECTED';
            parsed.certificate_reason = `Zero-tolerance: ${todoFindings.length} TODO/placeholder(s) found`;
            parsed.compliance_score = Math.min(parsed.compliance_score ?? 50, 45);
        }
        if (todoFindings.length > 0) {
            if (!parsed.findings) parsed.findings = [];
            if (!parsed.findings.some((f: any) => f.id === 'ZERO-TODO-001')) {
                parsed.findings.unshift({
                    id: 'ZERO-TODO-001',
                    category: 'code_quality',
                    severity: 'blocker',
                    title: `TODO/Placeholder detectado — ${todoFindings.length} instancia(s)`,
                    description: todoFindings.slice(0, 5).map(t => `${t.agent} — ${t.file}:${t.line} — ${t.issue}`).join('; '),
                    recommendation: 'Eliminar todos los TODO/FIXME/HACK y reemplazar placeholders con implementación real',
                    agent: todoFindings[0].agent,
                });
            }
        }

        // Gate 2: missing artifacts
        if (missingArtifacts.length > 0) {
            if (!parsed.findings) parsed.findings = [];
            for (const missing of missingArtifacts) {
                parsed.findings.unshift({
                    id: `MISSING-${missing.artifact.replace(/[^a-zA-Z0-9]/g, '-').toUpperCase().substring(0, 20)}`,
                    category: 'architecture',
                    severity: 'blocker',
                    title: `Artefacto prometido ausente: ${missing.artifact}`,
                    description: `Agente "${missing.agent}" declaró entregar "${missing.artifact}" pero el archivo no existe en el workspace`,
                    recommendation: `Agente "${missing.agent}" debe generar "${missing.artifact}"`,
                    agent: missing.agent,
                });
            }
            if (parsed.certificate !== 'REJECTED') {
                parsed.certificate = 'REJECTED';
                parsed.certificate_reason = `Missing artifacts: ${missingArtifacts.map(a => a.artifact).join(', ')}`;
                parsed.compliance_score = Math.min(parsed.compliance_score ?? 50, 50);
            }
        }

        // Gate 3: tech stack mismatch
        if (techStackIssues.some(i => i.severity === 'critical')) {
            console.warn(`[Auditor] ⛔ Tech stack mismatch`);
            if (!parsed.findings) parsed.findings = [];
            for (const issue of techStackIssues.filter(i => i.severity === 'critical')) {
                parsed.findings.unshift({
                    id: 'STACK-MISMATCH-001',
                    category: 'architecture',
                    severity: 'blocker',
                    title: 'Tech Stack Inconsistency — Contract Violation',
                    description: issue.description,
                    recommendation: 'Backend debe reimplementar con el stack del PROJECT_MANIFEST.json, o Lead debe corregir el manifest',
                    agent: issue.agent,
                });
            }
            parsed.certificate = 'REJECTED';
            parsed.certificate_reason = `Tech stack mismatch: ${techStackIssues.find(i => i.severity === 'critical')?.description.substring(0, 100)}`;
            parsed.compliance_score = Math.min(parsed.compliance_score ?? 30, 30);
        }

        // Gate 4: critical DoD items
        if (blockedDodItems.length > 0 && parsed.certificate !== 'REJECTED') {
            console.warn(`[Auditor] ⛔ DoD veto: ${blockedDodItems.length} critical items`);
            parsed.certificate = 'REJECTED';
            parsed.certificate_reason = `DoD veto: ${blockedDodItems.map((d: any) => d.id).join(', ')} not passed`;
            parsed.compliance_score = Math.min(parsed.compliance_score ?? 50, 40);
        }
        if (blockedDodItems.length > 0) {
            if (!parsed.findings) parsed.findings = [];
            for (const dod of blockedDodItems) {
                if (!parsed.findings.some((f: any) => f.id === `VETO-${dod.id}`)) {
                    parsed.findings.unshift({
                        id: `VETO-${dod.id}`,
                        category: 'architecture',
                        severity: 'blocker',
                        title: `DoD Crítico no cumplido: ${dod.id}`,
                        description: `${dod.description} — estado: ${dod.status}. Evidencia: ${dod.evidence || 'sin evidencia'}`,
                        recommendation: `Agente "${dod.responsible || 'devops'}" debe completar este criterio`,
                        agent: dod.responsible || 'devops',
                    });
                }
            }
        }

        // Gate 5: APPROVED requires score ≥ 90
        if (parsed.certificate === 'APPROVED' && (parsed.compliance_score ?? 0) < 90) {
            console.warn(`[Auditor] Score ${parsed.compliance_score} < 90 — downgrading to CONDITIONAL`);
            parsed.certificate = 'CONDITIONAL';
            parsed.certificate_reason = `Score ${parsed.compliance_score}/100 no alcanza umbral APPROVED (≥90 requerido)`;
        }

        // ── Determine next_agent_override ─────────────────────────────────────
        const nextAgentOverride: string | null = parsed.certificate === 'REJECTED'
            ? this.determineNextAgent(blockedDodItems, todoFindings, missingArtifacts, techStackIssues, parsed.findings || [])
            : null;
        const stopExecution = parsed.certificate === 'REJECTED' && nextAgentOverride === null;

        // ── Build AUDIT_REPORT.md ────────────────────────────────────────────
        const findings = parsed.findings || [];
        const blockers = findings.filter((f: any) => f.severity === 'blocker');
        const majors = findings.filter((f: any) => f.severity === 'major');
        const scores = parsed.category_scores || {};
        const certBadge = parsed.certificate === 'APPROVED' ? '✅' : parsed.certificate === 'CONDITIONAL' ? '⚠️' : '❌';

        const auditJsonBlock = {
            audit_status: parsed.certificate as string,
            score: parsed.compliance_score ?? 0,
            critical_failures: [
                ...blockedDodItems.map((d: any) => `${d.id}: ${d.description}`),
                ...todoFindings.slice(0, 3).map(t => `TODO at ${t.file}:${t.line} (${t.agent} agent)`),
                ...missingArtifacts.map(a => `Missing: ${a.artifact} (${a.agent} agent)`),
                ...techStackIssues.filter(i => i.severity === 'critical').map(i => `Stack: ${i.description.substring(0, 80)}`),
            ].slice(0, 10),
            next_agent_override: nextAgentOverride,
            stop_execution: stopExecution,
        };

        const reportContent = [
            `# Enterprise Compliance Audit Report — Zero Tolerance`,
            ``,
            `> ${certBadge} **${parsed.certificate}** | Score: **${parsed.compliance_score ?? 'N/A'}/100** | Threshold: **90/100 for APPROVED**`,
            ``,
            `## Summary`,
            parsed.certificate_reason || '',
            ``,
            `## Category Scores`,
            `| Category | Score | Max |`,
            `|----------|-------|-----|`,
            `| Requirements | ${scores.requirements ?? 'N/A'} | 30 |`,
            `| Code Quality | ${scores.code_quality ?? 'N/A'} | 25 |`,
            `| Documentation | ${scores.documentation ?? 'N/A'} | 20 |`,
            `| Architecture | ${scores.architecture ?? 'N/A'} | 15 |`,
            `| Operations | ${scores.operations ?? 'N/A'} | 10 |`,
            ``,
            `## Zero-Tolerance Scans`,
            ``,
            `### TODO/Placeholder Scanner`,
            todoFindings.length === 0
                ? `✅ **Clean** — zero violations`
                : `❌ **${todoFindings.length} violation(s)** — auto-REJECTED (zero tolerance policy)`,
            ...todoFindings.slice(0, 20).map(t =>
                `- **${t.agent} agent** | \`${t.file}:${t.line}\` | ${t.issue}: \`${t.text}\``
            ),
            todoFindings.length > 20 ? `- ... and ${todoFindings.length - 20} more` : '',
            ``,
            `### Artifact Verification`,
            artifactChecks.length === 0 ? `ℹ️ No handshake artifacts declared` :
                missingArtifacts.length === 0 ? `✅ All ${artifactChecks.length} claimed artifacts present` :
                `❌ ${missingArtifacts.length} missing artifacts`,
            ...missingArtifacts.map(a =>
                `- **${a.agent} agent** claimed \`${a.artifact}\` — NOT FOUND in workspace`
            ),
            ``,
            `### Tech Stack Consistency`,
            techStackIssues.length === 0 ? `✅ Stack matches manifest` :
                techStackIssues.map(i => `❌ [${i.severity.toUpperCase()}] **${i.agent} agent** — ${i.description}`).join('\n'),
            ``,
            `### Type Contract Consistency`,
            typeInconsistencies.length === 0 ? `✅ No type drift detected` :
                typeInconsistencies.map(i => `⚠️ ${i}`).join('\n'),
            ``,
            `## Automated Pre-checks`,
            ...preChecks.map(r => `- ${r.status === 'PASS' ? '✅' : r.status === 'FAIL' ? '❌' : '⚠️'} ${r.item}: ${r.note}`),
            ``,
            `## Findings (${findings.length} total — ${blockers.length} blockers, ${majors.length} major)`,
            ...findings.map((f: any) => [
                `### [${f.id}] ${f.title}`,
                `- **Severity:** \`${f.severity}\` | **Category:** ${f.category} | **Agent:** \`${f.agent || 'unknown'}\``,
                `- **Description:** ${f.description}`,
                `- **Recommendation:** ${f.recommendation}`,
                ``,
            ].join('\n')),
            `## Compliant Items`,
            ...(parsed.compliant_items || []).map((i: string) => `- ✅ ${i}`),
            ``,
            `---`,
            `## Audit Result`,
            `\`\`\`json`,
            JSON.stringify(auditJsonBlock, null, 2),
            `\`\`\``,
            ``,
            `*Auditor Agent — Zero Tolerance Mode — TheOffice AI Team*`,
        ].filter(l => l !== undefined).join('\n');

        const files = [{ path: 'AUDIT_REPORT.md', content: reportContent }];
        await this.writeWorkspaceFiles(task, { files });
        console.log(`[Auditor] Written AUDIT_REPORT.md`);

        // ── Update global_state.json ──────────────────────────────────────────
        if (wsSlug) {
            try {
                const gsWs = getWorkspace(wsSlug);
                let gs: any = {};
                try { gs = JSON.parse(await gsWs.readFile('global_state.json')); } catch {}
                gs.audit_result = auditJsonBlock;
                if (!gs.handshakes) gs.handshakes = {};
                gs.handshakes.auditor = {
                    done: true,
                    completed_at: new Date().toISOString(),
                    artifacts_delivered: ['AUDIT_REPORT.md'],
                    summary: `${parsed.certificate} (${parsed.compliance_score}/100)`,
                };
                gs.last_updated_by = 'auditor';
                gs.last_updated_at = new Date().toISOString();
                await gsWs.writeFile('global_state.json', JSON.stringify(gs, null, 2));
                console.log(`[Auditor] Updated global_state.json with audit_result`);
            } catch (err) {
                console.warn(`[Auditor] global_state update failed: ${(err as Error).message}`);
            }
        }

        // ── Create revision task if REJECTED ──────────────────────────────────
        if (parsed.certificate === 'REJECTED' && nextAgentOverride && wsSlug) {
            const requestId = task.request_id as string;
            const blockersForAgent = (findings as any[]).filter(f => f.severity === 'blocker' && f.agent === nextAgentOverride);
            const revisionDesc =
                `AUDIT REJECTED — Revision required\n\n` +
                `Score: ${parsed.compliance_score}/100 (minimum: 90)\n` +
                `Reason: ${parsed.certificate_reason}\n\n` +
                `Critical failures:\n${auditJsonBlock.critical_failures.map((f: string) => `- ${f}`).join('\n')}\n\n` +
                `Your specific findings:\n${blockersForAgent.length > 0
                    ? blockersForAgent.map((f: any) => `- [${f.id}] ${f.title}: ${f.recommendation}`).join('\n')
                    : '- See AUDIT_REPORT.md for full details'}`;
            try {
                await this.delegate(nextAgentOverride, revisionDesc, requestId, {
                    workspace_slug: wsSlug,
                    workspace_path: workspacePath,
                    is_revision: true,
                    audit_score: parsed.compliance_score,
                    audit_failures: auditJsonBlock.critical_failures,
                }, 'revision');
                console.log(`[Auditor] Delegated revision task to ${nextAgentOverride}`);
            } catch (err) {
                console.warn(`[Auditor] Could not delegate to ${nextAgentOverride}: ${(err as Error).message}`);
            }
        }

        console.log(`[Auditor] ${parsed.certificate} (${parsed.compliance_score}/100) — ${blockers.length} blockers — next: ${nextAgentOverride || 'none'}`);

        return JSON.stringify({
            compliance_score: parsed.compliance_score,
            certificate: parsed.certificate,
            certificate_reason: parsed.certificate_reason,
            category_scores: parsed.category_scores,
            blocker_count: blockers.length,
            total_findings: findings.length,
            todo_violations: todoFindings.length,
            missing_artifacts: missingArtifacts.length,
            tech_stack_issues: techStackIssues.length,
            next_agent_override: nextAgentOverride,
            stop_execution: stopExecution,
            files_written: files.map(f => f.path),
            summary: `Compliance audit: ${parsed.certificate} (${parsed.compliance_score}/100) — ${parsed.certificate_reason || ''}`,
        });
    }
}
