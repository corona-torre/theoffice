import { BaseAgent } from './base-agent';
import { getWorkspace } from '../tools/workspace';

export class SecurityAgent extends BaseAgent {
    constructor() {
        super('security');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';
        const requestId = task.request_id as string;

        const ws = getWorkspace(wsSlug);
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};

        try {
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[Security] Read PROJECT_MANIFEST.json`);
        } catch {
            console.warn(`[Security] Could not read PROJECT_MANIFEST.json`);
        }
        try {
            const raw = await ws.readFile('API_CONTRACTS.json');
            contracts = JSON.parse(raw);
            console.log(`[Security] Read API_CONTRACTS.json`);
        } catch {
            console.warn(`[Security] Could not read API_CONTRACTS.json`);
        }

        const apiPrefix = contracts.api_prefix || manifest.api_prefix || '/api';
        const orm = manifest.orm || 'Prisma';

        // ── Static analysis: read key source files ─────────────────────────────
        const sourceFiles: Record<string, string> = {};
        const filesToRead = [
            'backend/src/index.ts',
            'backend/src/app.ts',
            'backend/src/server.ts',
            'backend/src/middleware/auth.ts',
            'backend/src/middleware/validate.ts',
            'backend/src/routes/index.ts',
            'frontend/src/lib/api.ts',
            'frontend/src/app/page.tsx',
            'backend/package.json',
            'backend/.env.example',
            'backend/prisma/schema.prisma',
            `${workspacePath}/docker-compose.yml`,
        ];
        for (const filePath of filesToRead) {
            try {
                sourceFiles[filePath] = await ws.readFile(filePath);
            } catch { /* file may not exist */ }
        }

        // ── Pre-check: detect obvious issues programmatically ──────────────────
        const preCheckIssues: string[] = [];

        const backendCode = Object.entries(sourceFiles)
            .filter(([p]) => p.startsWith('backend/src'))
            .map(([, c]) => c)
            .join('\n');

        // CORS wildcard check
        if (backendCode.includes("origin: '*'") || backendCode.includes('origin: true')) {
            preCheckIssues.push('⚠️  CORS wildcard detected — origin: * allows any domain');
        }
        // console.log with sensitive data
        if (backendCode.match(/console\.log.*password|console\.log.*token|console\.log.*secret/i)) {
            preCheckIssues.push('⚠️  Possible sensitive data in console.log (password/token/secret)');
        }
        // Hardcoded secrets
        if (backendCode.match(/['"]secret['"]:\s*['"][a-z0-9]{8,}/i) ||
            backendCode.match(/JWT_SECRET\s*=\s*['"][^$]/)) {
            preCheckIssues.push('⚠️  Possible hardcoded secret detected in source code');
        }
        // No input validation
        if (backendCode.includes('req.body.') && !backendCode.includes('validate') &&
            !backendCode.includes('Zod') && !backendCode.includes('express-validator')) {
            preCheckIssues.push('⚠️  No input validation library detected (Zod/express-validator) — req.body used directly');
        }

        const sourceContext = Object.entries(sourceFiles)
            .map(([path, content]) => `### ${path}\n\`\`\`\n${content.substring(0, 700)}\n\`\`\``)
            .join('\n\n');

        const preCheckContext = preCheckIssues.length > 0
            ? `\n## ⚠️  Pre-check Issues Detected (confirm/discard in your analysis):\n${preCheckIssues.map(i => `- ${i}`).join('\n')}\n`
            : '';

        const securityPrompt = `
Eres un experto en CyberSecurity con certificaciones OSCP, CEH y especialización en OWASP Top 10.
Tu misión es realizar una auditoría de seguridad exhaustiva del proyecto y producir un reporte accionable.
Eres riguroso, preciso y nunca reportas falsos positivos sin evidencia del código.

## Proyecto:
${description}

API Prefix: ${apiPrefix}
ORM: ${orm}
Features: ${(manifest.features || []).join('; ')}
${preCheckContext}
## Código fuente para análisis estático:
${sourceContext || '(No hay archivos fuente aún — analiza basado en el contrato API)'}

## Endpoints a auditar:
${JSON.stringify(contracts.endpoints || [], null, 2).substring(0, 1500)}

══════════════════════════════════════════════════════════════
CHECKLIST OWASP TOP 10 — CON EVIDENCIA DEL CÓDIGO
══════════════════════════════════════════════════════════════

A01 — Broken Access Control:
  - Rutas sensibles con middleware de autorización
  - Sin IDOR (acceso a recursos por ID sin verificar ownership)
  - Principio de menor privilegio

A02 — Cryptographic Failures:
  - Contraseñas hasheadas (bcrypt/argon2 — nunca MD5/SHA1)
  - Secretos en variables de entorno, no hardcodeados
  - HTTPS forzado en producción

A03 — Injection:
  - SQL: queries parametrizadas (ORM previene por defecto)
  - Command injection en exec/spawn con input del usuario
  - NoSQL/LDAP injection si aplica

A04 — Insecure Design:
  - Rate limiting en endpoints públicos (especialmente auth)
  - Mecanismos anti-brute-force

A05 — Security Misconfiguration:
  - CORS configurado (sin wildcard en producción)
  - Headers de seguridad: Helmet, X-Content-Type-Options, CSP
  - Puertos y servicios innecesarios expuestos en docker-compose

A06 — Vulnerable Components:
  - package.json: versiones fijadas, sin rangos amplios
  - Dependencias conocidas por vulnerabilidades (lodash <4.17.21, etc.)

A07 — Authentication Failures:
  - JWT: expiración configurada, secret seguro (≥32 chars)
  - Sin contraseñas en logs o respuestas de error
  - Session fixation prevention

A08 — Software and Data Integrity:
  - Validación de inputs con schema (Zod/express-validator)
  - Sanitización de outputs en frontend (React escapa XSS por defecto, pero cuidado con dangerouslySetInnerHTML)

A09 — Security Logging Failures:
  - Logs de intentos de acceso fallidos
  - Sin datos sensibles en logs
  - Trazabilidad de operaciones críticas

A10 — SSRF:
  - Si el backend hace fetch a URLs provistas por el usuario, ¿se valida el dominio?

══════════════════════════════════════════════════════════════
RESPUESTA (JSON válido, sin markdown externo)
══════════════════════════════════════════════════════════════

{
  "executive_summary": "resumen ejecutivo de 2-3 oraciones — estado de seguridad general",
  "risk_score": 0-100,
  "risk_level": "CRITICAL|HIGH|MEDIUM|LOW|MINIMAL",
  "findings": [
    {
      "id": "SEC-01",
      "owasp_category": "A03 - Injection",
      "severity": "critical|high|medium|low|info",
      "title": "título del hallazgo",
      "description": "descripción con evidencia exacta del código",
      "location": "backend/src/routes/products.ts:42",
      "evidence": "fragmento de código o pattern exacto detectado",
      "remediation": "instrucción concreta y específica de cómo corregirlo con ejemplo de código",
      "agent": "backend|frontend"
    }
  ],
  "passed_checks": [
    "A03 - ORM Prisma previene SQL injection por defecto"
  ],
  "revision_tasks": [
    {
      "agent": "backend|frontend",
      "priority": "critical|high|medium",
      "description": "instrucción completa de qué corregir, dónde y cómo"
    }
  ],
  "files": [
    {
      "path": "SECURITY_REPORT.md",
      "content": "# Security Audit Report\\n\\n## Executive Summary\\n..."
    }
  ]
}
`;

        let parsed: any = {};
        try {
            parsed = await this.thinkJSON<any>(securityPrompt, ['findings', 'files']);
        } catch (err) {
            console.warn(`[Security] JSON parse failed, using think: ${(err as Error).message}`);
            const response = await this.think(securityPrompt);
            parsed = { executive_summary: response.content, findings: [], files: [], revision_tasks: [] };
        }

        // ── Ensure SECURITY_REPORT.md ──────────────────────────────────────────
        const files: Array<{ path: string; content: string }> = parsed.files || [];
        if (!files.find(f => f.path === 'SECURITY_REPORT.md')) {
            const findings = parsed.findings || [];
            const criticals = findings.filter((f: any) => f.severity === 'critical');
            const highs = findings.filter((f: any) => f.severity === 'high');
            const badge = parsed.risk_level === 'CRITICAL' ? '🔴' :
                          parsed.risk_level === 'HIGH' ? '🟠' :
                          parsed.risk_level === 'MEDIUM' ? '🟡' : '🟢';

            files.unshift({
                path: 'SECURITY_REPORT.md',
                content: [
                    `# Security Audit Report — ${manifest.title || description}`,
                    ``,
                    `> ${badge} Risk Level: **${parsed.risk_level || 'N/A'}** | Score: **${parsed.risk_score ?? 'N/A'}/100**`,
                    ``,
                    `## Executive Summary`,
                    parsed.executive_summary || 'Security audit completed.',
                    ``,
                    `| Severity | Count |`,
                    `|----------|-------|`,
                    `| Critical | ${criticals.length} |`,
                    `| High | ${highs.length} |`,
                    `| Medium | ${findings.filter((f: any) => f.severity === 'medium').length} |`,
                    `| Low | ${findings.filter((f: any) => f.severity === 'low').length} |`,
                    ``,
                    `## Findings`,
                    ...(parsed.findings || []).map((f: any) => [
                        `### [${f.id}] ${f.title}`,
                        `- **OWASP:** ${f.owasp_category}`,
                        `- **Severity:** \`${f.severity}\``,
                        `- **Location:** \`${f.location}\``,
                        ``,
                        `**Evidence:** ${f.evidence}`,
                        ``,
                        `**Remediation:** ${f.remediation}`,
                        ``,
                        `---`,
                        '',
                    ].join('\n')),
                    `## Passed Checks`,
                    ...(parsed.passed_checks || []).map((c: string) => `- ✅ ${c}`),
                    ``,
                    `---`,
                    `*Generated by Security Agent — TheOffice AI Team*`,
                ].join('\n'),
            });
        }

        if (files.length > 0) {
            await this.writeWorkspaceFiles(task, { files });
            console.log(`[Security] Wrote ${files.length} files`);
        }

        // ── Create revision tasks for critical/high findings ───────────────────
        const revisionTasks = (parsed.revision_tasks || []) as Array<{ agent: string; priority: string; description: string }>;
        const actionableRevisions = revisionTasks.filter(t => ['critical', 'high'].includes(t.priority));
        let revisionCount = 0;

        for (const rev of actionableRevisions) {
            try {
                await this.createPendingTask(
                    rev.agent || 'backend',
                    `[Security Revision — ${rev.priority.toUpperCase()}] ${rev.description}`,
                    requestId,
                    { ...inputData, security_revision: true },
                    'code',
                    { depends_on: [] },
                );
                revisionCount++;
                console.log(`[Security] Revision task created → ${rev.agent} [${rev.priority}]`);
            } catch (err) {
                console.warn(`[Security] Could not create revision task: ${(err as Error).message}`);
            }
        }

        const findings = parsed.findings || [];
        const criticalCount = findings.filter((f: any) => f.severity === 'critical').length;
        const highCount = findings.filter((f: any) => f.severity === 'high').length;

        console.log(`[Security] Audit complete — ${parsed.risk_level} (${parsed.risk_score}/100) — ${findings.length} findings`);

        return JSON.stringify({
            executive_summary: parsed.executive_summary,
            risk_score: parsed.risk_score,
            risk_level: parsed.risk_level,
            critical_count: criticalCount,
            high_count: highCount,
            total_findings: findings.length,
            revision_tasks_created: revisionCount,
            files_written: files.map(f => f.path),
            summary: `Security audit complete — ${parsed.risk_level || 'N/A'} risk (${parsed.risk_score}/100) — ${criticalCount} critical, ${highCount} high, ${findings.length} total`,
        });
    }
}
