import { BaseAgent } from './base-agent';
import { stripCodeFences } from '../utils/llm-helpers';
import { getWorkspace } from '../tools/workspace';

const BATCH_SIZE = 3;

export class BackendAgent extends BaseAgent {
    constructor() {
        super('backend');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';

        // ── Read workspace contracts (sources of truth) ───────────────────────────
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};
        const ws = getWorkspace(wsSlug);

        try {
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[Backend] Read PROJECT_MANIFEST.json`);
        } catch {
            console.warn(`[Backend] Could not read PROJECT_MANIFEST.json`);
        }
        try {
            const raw = await ws.readFile('API_CONTRACTS.json');
            contracts = JSON.parse(raw);
            console.log(`[Backend] Read API_CONTRACTS.json`);
        } catch {
            console.warn(`[Backend] Could not read API_CONTRACTS.json`);
        }

        const apiPrefix = contracts.api_prefix || manifest.api_prefix || '/api';
        const orm = manifest.orm || 'Prisma';
        const types = contracts.types || {};
        const endpoints = contracts.endpoints || [];
        const brief = inputData?.project_brief as Record<string, any> | undefined;
        const isPrisma = orm.toLowerCase().includes('prisma');

        const typesContext = Object.keys(types).length > 0
            ? JSON.stringify(types, null, 2)
            : '(sin tipos definidos — inferir del request)';

        const endpointsContext = endpoints.length > 0
            ? JSON.stringify(endpoints, null, 2)
            : '(sin endpoints en contrato — inferir del request)';

        const briefContext = brief
            ? `Features: ${(brief.features || manifest.features || []).join('; ')}`
            : manifest.features ? `Features: ${(manifest.features || []).join('; ')}` : '';

        // ── Phase 0: Generate shared/types.ts FIRST ───────────────────────────────
        // This is the single source of truth for TypeScript types shared with frontend
        const typesPrompt = `
Eres un ingeniero backend senior. Tu primera tarea es generar el archivo de tipos compartidos.

## Contexto del proyecto:
Request: ${description}
API Prefix: ${apiPrefix}  ← FIJO, no cambiar
ORM: ${orm}
${briefContext}

## Tipos definidos en API_CONTRACTS.json:
${typesContext}

## Endpoints del contrato:
${endpointsContext.substring(0, 1500)}

## TU TAREA: Generar shared/types.ts

Este archivo es la FUENTE DE VERDAD de tipos TypeScript.
El frontend lo leerá e importará sus interfaces de aquí.

Requisitos:
- Exporta una interface por entidad del dominio (en camelCase)
- Exporta interfaces para request bodies y response envelopes
- Exporta enums si aplica
- Todos los tipos deben coincidir EXACTAMENTE con lo que el backend retorna

Ejemplo de estructura:
\`\`\`typescript
// Entidades del dominio
export interface Product {
  id: string;
  name: string;
  description: string | null;
  price: number;
  originalPrice: number | null;
  category: string;
  imageUrl: string | null;
  badge: string | null;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

// Envelopes de respuesta API
export interface ApiResponse<T> {
  data: T;
  message?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  totalPages: number;
}

// Request bodies
export interface CreateProductBody {
  name: string;
  description?: string;
  price: number;
  originalPrice?: number;
  category: string;
  imageUrl?: string;
  badge?: string;
}
\`\`\`

Responde SOLO en JSON:
{
  "files": [
    { "path": "shared/types.ts", "content": "// Shared TypeScript types\\n\\nexport interface..." }
  ]
}
`;

        try {
            const typesResult = await this.thinkJSONStateless<{ files: Array<{ path: string; content: string }> }>(
                typesPrompt, ['files']
            );
            if (typesResult.files?.length) {
                await this.writeWorkspaceFiles(task, typesResult);
                console.log(`[Backend] Phase 0: shared/types.ts written`);
            }
        } catch (err) {
            console.warn(`[Backend] Phase 0 (shared/types.ts) failed: ${(err as Error).message}`);
        }

        // ── Phase 1: Plan + foundation files ─────────────────────────────────────
        const planPrompt = `
Eres un ingeniero backend senior. Planifica e implementa el backend para:
${description}

## Contratos vinculantes:
API Prefix: ${apiPrefix}  ← NO CAMBIAR NUNCA
ORM: ${orm}
Tipos TypeScript (en shared/types.ts):
${typesContext.substring(0, 1000)}

Endpoints a implementar:
${endpointsContext.substring(0, 1500)}

${briefContext}

## Workspace: ${workspacePath}/

## FASE 1 — ARCHIVOS DE FUNDACIÓN

Genera AHORA los archivos base. TODOS son obligatorios.

OBLIGATORIO CRÍTICO:
1. "docker-compose.yml" path exacto: "${workspacePath}/docker-compose.yml"
   Incluye servicios: app (backend), postgres, y redis si aplica

2. "README.md" path exacto: "${workspacePath}/README.md"
   Incluye: prerequisites, variables de entorno (.env.example), comandos de instalación,
   comandos de migración BD, comandos de start (dev y prod)

3. "backend/package.json" — con todas las dependencias necesarias
4. "backend/tsconfig.json" — TypeScript strict
5. "backend/.env.example" — todas las variables con valores de ejemplo
6. "backend/Dockerfile" — multi-stage build

IMPORTANTE: file_plan debe tener MÁXIMO 8 archivos críticos de implementación.

Responde en JSON válido:
{
  "analysis": "descripción técnica de la solución",
  "api_prefix_used": "${apiPrefix}",
  "endpoints_summary": ["GET ${apiPrefix}/...", "POST ${apiPrefix}/..."],
  "file_plan": [
    { "path": "backend/src/routes/products.ts", "description": "endpoints de productos usando ${apiPrefix}" }
  ],
  "files": [
    { "path": "${workspacePath}/docker-compose.yml", "content": "services:\\n  app:\\n    build: ./backend\\n    ports:\\n      - \\"3001:3001\\"\\n  postgres:\\n    image: postgres:16-alpine\\n..." },
    { "path": "${workspacePath}/README.md", "content": "# ${manifest.title || description}\\n\\n## Prerequisites\\n\\n..." },
    { "path": "backend/package.json", "content": "{ \\"name\\": \\"backend\\", ... }" },
    { "path": "backend/tsconfig.json", "content": "{ \\"compilerOptions\\": { \\"strict\\": true, ... } }" },
    { "path": "backend/.env.example", "content": "DATABASE_URL=postgresql://...\\nPORT=3001\\n..." },
    { "path": "backend/Dockerfile", "content": "FROM node:20-alpine AS builder\\n..." }
  ]
}
`;

        let plan: {
            analysis?: string;
            api_prefix_used?: string;
            endpoints_summary?: string[];
            file_plan?: Array<{ path: string; description: string }>;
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
            const w = await this.writeWorkspaceFiles(task, { files: plan.files });
            allWritten.push(...w);
            console.log(`[Backend] Phase 1: wrote ${w.length} foundation files`);
            // Verify critical files
            const hasDockerCompose = w.some(f => f.includes('docker-compose'));
            const hasReadme = w.some(f => f.toLowerCase().includes('readme'));
            if (!hasDockerCompose) console.error(`[Backend] ⚠️  docker-compose.yml NOT written!`);
            if (!hasReadme) console.error(`[Backend] ⚠️  README.md NOT written!`);
        }

        // ── Phase 2: Implementation files in batches ──────────────────────────────
        const filePlan = plan.file_plan || [];
        const criticalFiles = [
            { path: 'backend/src/index.ts', description: `Express app entry point with all middleware and routes. API prefix: ${apiPrefix}` },
        ];
        const allFiles = [...criticalFiles, ...filePlan];
        const batches: Array<typeof allFiles> = [];
        for (let i = 0; i < allFiles.length; i += BATCH_SIZE) {
            batches.push(allFiles.slice(i, i + BATCH_SIZE));
        }

        for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
            const batch = batches[batchIdx];
            const batchPrompt = `
Eres un ingeniero backend senior. Genera código COMPLETO y funcional para ${batch.length} archivos.

## Contratos vinculantes (NO cambiar):
API Prefix: ${apiPrefix}  ← TODOS los endpoints usan este prefijo exactamente
ORM: ${orm}
Tipos compartidos (ya en shared/types.ts):
${typesContext.substring(0, 800)}

## Request original: ${description}

## Archivos a generar (batch ${batchIdx + 1}/${batches.length}):
${batch.map(f => `- ${f.path}: ${f.description}`).join('\n')}

Stack: Node.js 20, Express 4, TypeScript strict.
- Validación con express-validator o Zod
- Manejo de errores consistente con envelope estándar
- Logs estructurados
- Código COMPLETO. No uses placeholders ni TODO.

Responde SOLO en JSON (sin markdown):
{
  "files": [
    { "path": "backend/src/index.ts", "content": "import express from 'express'..." }
  ]
}
`;

            let batchFiles: Array<{ path: string; content: string }> = [];
            try {
                const parsed = await this.thinkJSONStateless<{ files: typeof batchFiles }>(batchPrompt, ['files']);
                batchFiles = parsed.files || [];
            } catch {
                const response = await this.thinkStateless(batchPrompt);
                batchFiles = this.extractFilesFromResponse(response.content);
            }

            if (batchFiles.length === 0) {
                console.warn(`[Backend] Batch ${batchIdx + 1} returned 0 files — retrying`);
                const retryResponse = await this.thinkStateless(
                    `Tu respuesta no contenía el array "files". ` +
                    `Genera estos ${batch.length} archivos: ${batch.map(f => f.path).join(', ')}. ` +
                    `API prefix: ${apiPrefix}. ` +
                    `Responde SOLO en JSON: { "files": [ { "path": "...", "content": "..." } ] }`
                );
                try {
                    const retryParsed = JSON.parse(stripCodeFences(retryResponse.content));
                    batchFiles = retryParsed.files || [];
                } catch {
                    batchFiles = this.extractFilesFromResponse(retryResponse.content);
                }
            }

            if (batchFiles.length > 0) {
                const written = await this.writeWorkspaceFiles(task, { files: batchFiles });
                allWritten.push(...written);
                console.log(`[Backend] Batch ${batchIdx + 1}/${batches.length}: wrote ${written.length} files`);
            }
        }

        console.log(`[Backend] Total: ${allWritten.length} files written`);
        const analysis = plan.analysis || 'Backend implementado';
        const endpointsSummary = (plan.endpoints_summary || []).join(', ');

        // ── Update global_state.json — Blackboard handshake ──────────────────
        if (wsSlug) {
            const hasCompose = allWritten.some(f => f.includes('docker-compose') && !f.includes('prod'));
            const hasSharedTypes = allWritten.some(f => f.includes('shared/types'));
            const hasReadme = allWritten.some(f => f.toLowerCase().includes('readme'));
            await this.updateGlobalState(wsSlug, {
                artifacts_delivered: allWritten,
                summary: `${analysis} — ${allWritten.length} archivos`,
                dod_updates: [
                    { id: 'DOD-INF-03', status: hasCompose ? 'pass' : 'fail', evidence: hasCompose ? `docker-compose.yml generado` : 'docker-compose.yml NO generado por Backend' },
                    { id: 'DOD-INF-04', status: hasSharedTypes ? 'pass' : 'fail', evidence: hasSharedTypes ? 'shared/types.ts generado' : 'shared/types.ts NO generado por Backend' },
                    { id: 'DOD-INF-02', status: hasReadme ? 'pass' : 'pending', evidence: hasReadme ? 'README.md generado por Backend' : 'README.md pendiente de DevOps' },
                ],
            });
        }

        return JSON.stringify({
            analysis,
            api_prefix: apiPrefix,
            endpoints_summary: plan.endpoints_summary || [],
            orm_used: orm,
            files_written: allWritten,
            summary: `${analysis}${endpointsSummary ? ` — ${endpointsSummary}` : ''} — ${allWritten.length} archivos`,
        });
    }
}
