import { BaseAgent } from './base-agent';
import { stripCodeFences } from '../utils/llm-helpers';
import { getWorkspace } from '../tools/workspace';

const BATCH_SIZE = 3;

export class DevOpsAgent extends BaseAgent {
    constructor() {
        super('devops');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';

        const ws = getWorkspace(wsSlug);
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};

        try {
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[DevOps] Read PROJECT_MANIFEST.json`);
        } catch {
            console.warn(`[DevOps] Could not read PROJECT_MANIFEST.json`);
        }
        try {
            const raw = await ws.readFile('API_CONTRACTS.json');
            contracts = JSON.parse(raw);
        } catch {
            console.warn(`[DevOps] Could not read API_CONTRACTS.json`);
        }

        // ── Read existing docker-compose for reference ─────────────────────────
        let dockerComposeContent = '';
        try {
            dockerComposeContent = await ws.readFile(`${workspacePath}/docker-compose.yml`);
        } catch {}

        const orm = manifest.orm || 'Prisma';
        const tier = (manifest.tier as number) || 3;
        const title = manifest.title || description;
        const agents = (manifest.agents as string[]) || [];
        const hasFrontend = agents.includes('frontend') || tier < 4;
        const hasDatabase = orm !== 'none';
        const apiPrefix = contracts.api_prefix || manifest.api_prefix || '/api';

        // ── Phase 1: Core CI/CD files ──────────────────────────────────────────
        const planPrompt = `
Eres un ingeniero DevOps senior con 10 años de experiencia en CI/CD, IaC y SRE.
Eres riguroso, automatizas todo lo automatizable, y piensas en reliability y zero-downtime.

## Proyecto:
${description}

## Contexto técnico:
Título: ${title}
Tier: ${tier}
ORM: ${orm}
Has Frontend: ${hasFrontend}
Has Database: ${hasDatabase}
API Prefix: ${apiPrefix}
Workspace path: ${workspacePath}

## docker-compose.yml existente (referencia para producción):
${dockerComposeContent ? dockerComposeContent.substring(0, 1000) : '(No disponible — inferir de la arquitectura)'}

## ENTREGABLES REQUERIDOS

### 1. GitHub Actions — CI Pipeline (.github/workflows/ci.yml)
Triggers: push y pull_request a main y develop
Jobs en orden:
  lint:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4 (node-version: '20')
    - npm ci --workspace=backend (o cd backend && npm ci)
    - npx tsc --noEmit
    - npx eslint . (si hay eslint config, sino skip)
  test:
    - needs: [lint]
    - npm test (si hay tests, sino placeholder con echo)
  build:
    - needs: [test]
    - docker build para verificar que compila

### 2. GitHub Actions — CD Pipeline (.github/workflows/cd.yml)
Trigger: push a main (solo producción)
Jobs:
  build-and-push:
    - Login a GHCR (ghcr.io) con GITHUB_TOKEN
    - Build y push imagen backend (ghcr.io/\${{ github.repository }}/backend:\${{ github.sha }})
    - Build y push imagen frontend si aplica
  deploy:
    - needs: [build-and-push]
    - SSH al servidor usando secrets (SERVER_HOST, SERVER_USER, SSH_PRIVATE_KEY)
    - docker compose pull + up --no-deps --force-recreate
    - Health check post-deploy

### 3. docker-compose.prod.yml (en ${workspacePath}/)
Diferencias vs dev:
- Usa imágenes del registry (image: ghcr.io/...) en lugar de build:
- restart: unless-stopped
- healthcheck en cada servicio
- mem_limit en cada servicio
- Sin volumes de código fuente
- Variables de entorno via env_file: .env.production

### 4. scripts/deploy.sh
Bash script completo para deployment manual:
- Verifica que el servidor tiene Docker y docker compose
- Pull latest images
- Run migrations (si hay DB): docker compose run --rm backend npx prisma migrate deploy
- Rolling restart: docker compose up -d --no-deps --force-recreate <servicios>
- Health check: curl con retry (hasta 30s)
- Rollback automático si health check falla

### 5. scripts/healthcheck.sh
Verifica que todos los servicios están up:
- Backend: curl -f http://localhost:3001/api/health
- Frontend: curl -f http://localhost:3000 (si aplica)
- Database: pg_isready o docker compose exec postgres pg_isready
- Exit 0 si todo OK, exit 1 si algo falla

### 6. Makefile (en ${workspacePath}/)
Comandos del equipo:
  dev: Levanta en desarrollo
  prod: Levanta en producción
  test: Corre tests
  migrate: Corre migraciones
  deploy: Ejecuta scripts/deploy.sh
  logs: docker compose logs -f
  ps: docker compose ps
  clean: Para y limpia todo
  rollback: Rollback al anterior

IMPORTANTE: Código COMPLETO y funcional. No uses placeholders ni TODOs genéricos.
Los scripts deben ser listos para producción desde el primer commit.

Responde en JSON válido (sin markdown):
{
  "pipeline_summary": "descripción del pipeline en 2-3 oraciones",
  "environments": ["development", "staging", "production"],
  "required_secrets": [
    { "name": "SERVER_HOST", "description": "IP o dominio del servidor de producción" }
  ],
  "files": [
    { "path": ".github/workflows/ci.yml", "content": "name: CI\\n..." },
    { "path": ".github/workflows/cd.yml", "content": "name: CD\\n..." },
    { "path": "${workspacePath}/docker-compose.prod.yml", "content": "services:\\n..." },
    { "path": "scripts/deploy.sh", "content": "#!/bin/bash\\nset -e\\n..." },
    { "path": "scripts/healthcheck.sh", "content": "#!/bin/bash\\n..." },
    { "path": "${workspacePath}/Makefile", "content": ".PHONY: dev\\n..." }
  ]
}
`;

        let plan: {
            pipeline_summary?: string;
            environments?: string[];
            required_secrets?: Array<{ name: string; description: string }>;
            files?: Array<{ path: string; content: string }>;
        } = {};

        try {
            plan = await this.thinkJSON<typeof plan>(planPrompt, ['files']);
        } catch {
            const response = await this.think(planPrompt);
            plan = { files: this.extractFilesFromResponse(response.content) };
        }

        const allWritten: string[] = [];
        if (plan.files?.length) {
            const written = await this.writeWorkspaceFiles(task, { files: plan.files });
            allWritten.push(...written);
            console.log(`[DevOps] Phase 1: wrote ${written.length} CI/CD files`);

            // Verify key files
            const hasCi = written.some(f => f.includes('ci.yml'));
            const hasCd = written.some(f => f.includes('cd.yml'));
            const hasProdCompose = written.some(f => f.includes('docker-compose.prod'));
            if (!hasCi) console.error(`[DevOps] ⚠️  ci.yml NOT written!`);
            if (!hasCd) console.error(`[DevOps] ⚠️  cd.yml NOT written!`);
            if (!hasProdCompose) console.error(`[DevOps] ⚠️  docker-compose.prod.yml NOT written!`);
        }

        // ── Phase 2: DEVOPS_REPORT.md ──────────────────────────────────────────
        const reportPrompt = `
Genera el reporte DevOps para el equipo. Documento operacional que el equipo usará
para operar el proyecto en producción.

## Pipeline implementado:
${plan.pipeline_summary || 'CI/CD con GitHub Actions'}

## Archivos generados:
${allWritten.join(', ')}

## Secrets requeridos en GitHub:
${(plan.required_secrets || []).map(s => `- ${s.name}: ${s.description}`).join('\n') || 'Ver DEVOPS_REPORT.md'}

## Proyecto: ${title}
## Tier: ${tier}

El reporte debe incluir:
1. Overview del pipeline CI/CD (qué hace cada job)
2. Secrets que hay que configurar en GitHub Settings → Secrets
3. Variables de entorno requeridas en el servidor de producción
4. Runbook de deployment manual (paso a paso)
5. Runbook de rollback
6. Checklist de primera puesta en producción

Responde en JSON:
{
  "files": [
    {
      "path": "DEVOPS_REPORT.md",
      "content": "# DevOps Runbook — ${title}\\n\\n## CI/CD Pipeline\\n..."
    }
  ]
}
`;

        try {
            const reportResult = await this.thinkJSONStateless<{ files: Array<{ path: string; content: string }> }>(
                reportPrompt, ['files']
            );
            if (reportResult.files?.length) {
                const written = await this.writeWorkspaceFiles(task, reportResult);
                allWritten.push(...written);
                console.log(`[DevOps] DEVOPS_REPORT.md written`);
            }
        } catch (err) {
            console.warn(`[DevOps] Could not write DEVOPS_REPORT.md: ${(err as Error).message}`);
        }

        // ── Phase 3: Additional files if needed (monitoring, etc.) ─────────────
        const additionalFiles = [
            {
                path: '.github/PULL_REQUEST_TEMPLATE.md',
                description: 'PR template with checklist for code review and deployment readiness',
            },
            {
                path: 'scripts/migrate.sh',
                description: `Database migration script using ${orm} — safe for production with dry-run option`,
            },
        ];

        const additionalPrompt = `
Genera estos ${additionalFiles.length} archivos adicionales de DevOps para el proyecto "${title}":
${additionalFiles.map(f => `- ${f.path}: ${f.description}`).join('\n')}

ORM: ${orm}. Workspace: ${workspacePath}.

Responde en JSON:
{ "files": [ { "path": "...", "content": "..." } ] }
`;

        try {
            const parsed = await this.thinkJSONStateless<{ files: typeof additionalFiles }>(
                additionalPrompt, ['files']
            );
            if (parsed.files?.length) {
                const written = await this.writeWorkspaceFiles(task, { files: parsed.files as any });
                allWritten.push(...written);
                console.log(`[DevOps] Phase 3: wrote ${written.length} additional files`);
            }
        } catch {
            // Non-critical phase — skip
        }

        console.log(`[DevOps] Total: ${allWritten.length} files written`);

        // ── Ensure root Dockerfile exists (mandatory DoD for ALL tiers) ───────
        // If no Dockerfile was written to the workspace root, generate one now
        if (wsSlug) {
            const ws3 = getWorkspace(wsSlug);
            const wsFiles = await ws3.listFiles().catch(() => [] as string[]);
            const hasRootDockerfile = wsFiles.some(f => f === 'Dockerfile');
            if (!hasRootDockerfile) {
                // Generate a simple Dockerfile for the detected stack
                const hasFrontendDir = wsFiles.some(f => f.startsWith('frontend/'));
                const hasBackendDir = wsFiles.some(f => f.startsWith('backend/'));
                const dockerfileContent = hasFrontendDir && !hasBackendDir
                    ? `FROM node:20-alpine AS builder\nWORKDIR /app\nCOPY frontend/package*.json ./\nRUN npm ci\nCOPY frontend/ .\nRUN npm run build\n\nFROM node:20-alpine AS runner\nWORKDIR /app\nENV NODE_ENV=production\nCOPY --from=builder /app/.next/standalone ./\nCOPY --from=builder /app/.next/static ./.next/static\nCOPY --from=builder /app/public ./public\nEXPOSE 3000\nCMD ["node", "server.js"]\n`
                    : hasFrontendDir
                    ? `FROM node:20-alpine AS builder\nWORKDIR /app\nCOPY backend/package*.json ./backend/\nCOPY frontend/package*.json ./frontend/\nRUN cd backend && npm ci && cd ../frontend && npm ci\nCOPY . .\nRUN cd backend && npm run build && cd ../frontend && npm run build\n\nFROM node:20-alpine\nWORKDIR /app\nENV NODE_ENV=production\nCOPY --from=builder /app/backend/dist ./backend/dist\nCOPY --from=builder /app/backend/node_modules ./backend/node_modules\nEXPOSE 3001\nCMD ["node", "backend/dist/index.js"]\n`
                    : `FROM node:20-alpine AS builder\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build\n\nFROM node:20-alpine\nWORKDIR /app\nENV NODE_ENV=production\nCOPY --from=builder /app/dist ./dist\nCOPY --from=builder /app/node_modules ./node_modules\nEXPOSE 3000\nCMD ["node", "dist/index.js"]\n`;
                await ws3.writeFile('Dockerfile', dockerfileContent);
                allWritten.push('Dockerfile');
                console.log(`[DevOps] ⚡ Root Dockerfile auto-generated (was missing)`);
            }
        }

        // ── Update global_state.json — Blackboard handshake ──────────────────
        if (wsSlug) {
            const hasDockerfile = allWritten.some(f => f === 'Dockerfile' || f.endsWith('/Dockerfile'));
            const hasReadme = allWritten.some(f => f.toLowerCase().includes('readme'));
            await this.updateGlobalState(wsSlug, {
                artifacts_delivered: allWritten,
                summary: plan.pipeline_summary || `${allWritten.length} CI/CD files generated`,
                dod_updates: [
                    { id: 'DOD-INF-01', status: hasDockerfile ? 'pass' : 'fail', evidence: hasDockerfile ? `Dockerfile generado: ${allWritten.find(f => f.includes('Dockerfile'))}` : 'Dockerfile NOT generated — blocker' },
                    { id: 'DOD-INF-02', status: hasReadme ? 'pass' : 'pending', evidence: hasReadme ? 'README.md generado por DevOps' : 'README.md pendiente' },
                ],
            });
        }

        return JSON.stringify({
            pipeline_summary: plan.pipeline_summary,
            environments: plan.environments || ['development', 'production'],
            required_secrets: plan.required_secrets || [],
            files_written: allWritten,
            summary: `${plan.pipeline_summary || 'CI/CD pipeline'} — ${allWritten.length} files generated`,
        });
    }
}
