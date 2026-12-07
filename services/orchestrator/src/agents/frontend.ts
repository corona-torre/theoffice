import { BaseAgent } from './base-agent';
import { stripCodeFences } from '../utils/llm-helpers';
import { getWorkspace } from '../tools/workspace';

const BATCH_SIZE = 3;

export class FrontendAgent extends BaseAgent {
    constructor() {
        super('frontend');
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const description = task.description as string;
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const wsSlug = (inputData?.workspace_slug as string) || '';
        const workspacePath = (inputData?.workspace_path as string) || 'workspace';

        // ── Read ALL workspace contracts (sources of truth) ───────────────────────
        let manifest: Record<string, any> = (inputData?.manifest as Record<string, any>) || {};
        let contracts: Record<string, any> = {};
        let sharedTypes = '';
        const ws = getWorkspace(wsSlug);

        try {
            const raw = await ws.readFile('PROJECT_MANIFEST.json');
            manifest = JSON.parse(raw);
            console.log(`[Frontend] Read PROJECT_MANIFEST.json`);
        } catch {
            console.warn(`[Frontend] Could not read PROJECT_MANIFEST.json`);
        }

        try {
            const raw = await ws.readFile('API_CONTRACTS.json');
            contracts = JSON.parse(raw);
            console.log(`[Frontend] Read API_CONTRACTS.json`);
        } catch {
            console.warn(`[Frontend] Could not read API_CONTRACTS.json`);
        }

        try {
            sharedTypes = await ws.readFile('shared/types.ts');
            console.log(`[Frontend] Read shared/types.ts (${sharedTypes.length} chars)`);
        } catch {
            console.warn(`[Frontend] Could not read shared/types.ts — will infer types from contracts`);
        }

        const apiPrefix = contracts.api_prefix || manifest.api_prefix || '/api';
        const types = contracts.types || {};
        const endpoints = contracts.endpoints || [];
        const brief = manifest;

        // ── Build rich context strings ─────────────────────────────────────────────
        const typesContext = sharedTypes
            ? `## shared/types.ts (FUENTE DE VERDAD — importa desde aquí, NO inventes tipos):\n\`\`\`typescript\n${sharedTypes.substring(0, 2000)}\n\`\`\``
            : Object.keys(types).length > 0
                ? `## Tipos del contrato (API_CONTRACTS.json):\n${JSON.stringify(types, null, 2).substring(0, 1500)}`
                : '';

        const endpointsContext = endpoints.length > 0
            ? `## Endpoints disponibles (api_prefix: ${apiPrefix}):\n${JSON.stringify(endpoints, null, 2).substring(0, 1500)}`
            : '';

        const briefContext = `## Project Brief:
Título: ${manifest.title || description}
Features: ${(manifest.features || []).join('; ')}
Acceptance Criteria: ${(manifest.acceptance_criteria || []).join('; ')}`;

        // ── Phase 1: Plan + config files ──────────────────────────────────────────
        const planPrompt = `
Eres un desarrollador frontend senior. Planifica e implementa el frontend para:
${description}

${briefContext}

${endpointsContext}

${typesContext}

## REGLA CRÍTICA DE TIPOS:
${sharedTypes
    ? `El archivo shared/types.ts YA EXISTE en el workspace. Importa desde "@/types/shared" o copia los tipos EXACTOS de ahí. NO inventes nombres de campos.`
    : `Usa los tipos del contrato EXACTAMENTE como están definidos. Todos en camelCase.`
}
API base URL: process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001"
Todos los fetch apuntan a: [API_URL]${apiPrefix}/[recurso]

Workspace: ${workspacePath}/frontend/

## FASE 1 — PLAN + ARCHIVOS DE CONFIGURACIÓN

Genera AHORA los archivos de configuración (package.json, tsconfig, next.config, tailwind, globals.css).
También el plan de componentes.

IMPORTANTE:
- component_plan: MÁXIMO 8 componentes (solo los críticos)
- Si hay shared/types.ts en workspace, crea frontend/src/types/index.ts que re-exporte desde "@/../shared/types" o que copie las interfaces exactas
- La API lib (frontend/src/lib/api.ts) usa ${apiPrefix} como base de ruta

Responde en JSON válido:
{
  "approach": "descripción del enfoque técnico y de diseño",
  "component_plan": [
    { "path": "frontend/src/components/NombreComponente.tsx", "description": "qué hace" }
  ],
  "files": [
    { "path": "frontend/package.json", "content": "{ \\"name\\": \\"frontend\\", ... }" },
    { "path": "frontend/tsconfig.json", "content": "{ \\"compilerOptions\\": { \\"strict\\": true, ... } }" },
    { "path": "frontend/next.config.js", "content": "..." },
    { "path": "frontend/tailwind.config.js", "content": "..." },
    { "path": "frontend/postcss.config.js", "content": "..." },
    { "path": "frontend/.env.example", "content": "NEXT_PUBLIC_API_URL=http://localhost:3001\\n" },
    { "path": "frontend/src/app/globals.css", "content": "@tailwind base;\\n..." },
    { "path": "frontend/src/lib/api.ts", "content": "const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';\\n\\nexport const api = {\\n  get: (path: string) => fetch(\`\${API_BASE}${apiPrefix}\${path}\`)..." },
    { "path": "frontend/src/types/index.ts", "content": "// Re-export shared types\\n..." }
  ]
}
`;

        let plan: {
            approach?: string;
            component_plan?: Array<{ path: string; description: string }>;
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
            console.log(`[Frontend] Phase 1: wrote ${w.length} config files`);
        }

        // ── Phase 2: Generate components in batches ───────────────────────────────
        const components = plan.component_plan || [];
        const criticalFiles = [
            { path: 'frontend/src/app/layout.tsx', description: 'Root layout with metadata, fonts, and providers' },
            { path: 'frontend/src/app/page.tsx', description: 'Main page assembling all sections and components' },
        ];
        const allComponents = [...criticalFiles, ...components];
        const batches: Array<typeof allComponents> = [];
        for (let i = 0; i < allComponents.length; i += BATCH_SIZE) {
            batches.push(allComponents.slice(i, i + BATCH_SIZE));
        }

        // Build a compact types reference for batch prompts
        const typesReference = sharedTypes
            ? `Tipos disponibles (de shared/types.ts — usa estos nombres EXACTOS):\n${sharedTypes.substring(0, 800)}`
            : Object.keys(types).length > 0
                ? `Tipos del contrato (nombres EXACTOS):\n${JSON.stringify(types, null, 2).substring(0, 600)}`
                : '';

        for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
            const batch = batches[batchIdx];
            const batchPrompt = `
Eres un desarrollador frontend senior. Genera código COMPLETO y funcional para ${batch.length} archivos.

## Contexto:
Request: ${description}
API Base: [API_URL]${apiPrefix}  ← usa este prefijo exactamente en todos los fetch

${typesReference}

## Archivos a generar (batch ${batchIdx + 1}/${batches.length}):
${batch.map(f => `- ${f.path}: ${f.description}`).join('\n')}

Stack: Next.js 14 App Router, TypeScript strict, Tailwind CSS.
- Server Components para SEO y data fetching inicial
- Client Components ("use client") solo para interactividad real
- Código COMPLETO. No uses placeholders.
- Para los tipos, usa los nombres EXACTOS del contrato (camelCase: createdAt, originalPrice, imageUrl)

Responde SOLO en JSON (sin markdown):
{
  "files": [
    { "path": "frontend/src/app/layout.tsx", "content": "import type { Metadata } from 'next'\\n..." }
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
                console.warn(`[Frontend] Batch ${batchIdx + 1} returned 0 files — retrying`);
                const retryResponse = await this.thinkStateless(
                    `Tu respuesta no contenía el array "files". ` +
                    `Genera estos ${batch.length} archivos: ${batch.map(f => f.path).join(', ')}. ` +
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
                console.log(`[Frontend] Batch ${batchIdx + 1}/${batches.length}: wrote ${written.length} files`);
            }
        }

        console.log(`[Frontend] Total: ${allWritten.length} files written`);

        // ── Update global_state.json — Blackboard handshake ──────────────────
        if (wsSlug) {
            await this.updateGlobalState(wsSlug, {
                artifacts_delivered: allWritten,
                summary: `${plan.approach || 'Frontend implementado'} — ${allWritten.length} archivos`,
            });
        }

        return JSON.stringify({
            approach: plan.approach || 'Frontend implementado',
            api_prefix_used: apiPrefix,
            files_written: allWritten,
            summary: `${plan.approach || 'Frontend implementado'} — ${allWritten.length} archivos generados`,
        });
    }
}
