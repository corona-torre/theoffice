# TheOffice

> Oficina virtual de IA: un equipo multi-agente (Lead, Architect, DBA, Backend, Frontend, QA, Security, DevOps, Auditor, Scheduler) que recibe un requerimiento en lenguaje natural y entrega un proyecto de software completo, versionado y desplegable con Docker.

![Node](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/typescript-5.x-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/next.js-14-000000?logo=next.js)
![PostgreSQL](https://img.shields.io/badge/postgres-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/redis-7-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

---

## Tabla de contenidos

1. [Visión general](#visión-general)
2. [Características](#características)
3. [Arquitectura](#arquitectura)
4. [Casos de uso](#casos-de-uso)
5. [Flujo de un request](#flujo-de-un-request)
6. [Equipo de agentes](#equipo-de-agentes)
7. [Clasificación por tiers y DAG de tareas](#clasificación-por-tiers-y-dag-de-tareas)
8. [Protocolo Blackboard](#protocolo-blackboard)
9. [Ciclo de vida de tareas y requests](#ciclo-de-vida-de-tareas-y-requests)
10. [Modelo de datos](#modelo-de-datos)
11. [Bus de eventos (Redis)](#bus-de-eventos-redis)
12. [API REST y WebSocket](#api-rest-y-websocket)
13. [Router LLM](#router-llm)
14. [Estructura del repositorio](#estructura-del-repositorio)
15. [Requisitos](#requisitos)
16. [Instalación y despliegue](#instalación-y-despliegue)
17. [Desarrollo local](#desarrollo-local)
18. [Variables de entorno](#variables-de-entorno)
19. [Seguridad](#seguridad)
20. [Operación y troubleshooting](#operación-y-troubleshooting)
21. [Limitaciones conocidas y roadmap](#limitaciones-conocidas-y-roadmap)
22. [Qué se versiona y qué no](#qué-se-versiona-y-qué-no)
23. [Licencia](#licencia)

---

## Visión general

TheOffice es un monorepo TypeScript con tres servicios y un paquete compartido:

| Servicio | Stack | Puerto | Responsabilidad |
|---|---|---|---|
| `orchestrator` | Node 22, Express 4, `ws`, `pg`, `ioredis`, `yaml` | 3001 | Motor de agentes, planificación DAG, API REST, WebSocket `/ws`, despliegue de workspaces |
| `dashboard` | Next.js 14 (App Router), React 18, `jose` | 3000 | UI "oficina" en tiempo real, login COE (JWT), BFF proxy hacia el orchestrator |
| `discord-bot` | discord.js 14, `ioredis` | — | Interfaz conversacional vía slash commands |
| `postgres` | postgres:16-alpine | 5432 | Estado persistente (requests, tasks, logs, contexto, caché de docs) |
| `redis` | redis:7-alpine | 6379 | Pub/Sub + Streams entre servicios |

Cada requerimiento genera un **workspace** (`workspaces/<slug>/`) con su propio repositorio git, donde cada agente commitea sus archivos firmando como autor (`backend@theoffice.local`, etc.).

---

## Características

- **Planificación automática por tiers**: el Lead clasifica el requerimiento (landing, backend ligero, full-stack, API pura o consulta) y arma el equipo mínimo necesario.
- **Ejecución en DAG**: las tareas se crean con dependencias (`depends_on`) y se despachan solo cuando sus predecesoras terminan; los fallos y cancelaciones se propagan en cascada.
- **Protocolo Blackboard**: `global_state.json` en cada workspace concentra Definition of Done, handshakes y issues abiertos.
- **Quality gates**: QA itera hasta 3 veces creando tareas de revisión; Security audita OWASP Top 10; el Auditor emite `APPROVED | CONDITIONAL | REJECTED` con poder de veto.
- **Multi-proveedor LLM** con fallback por agente (Anthropic, DeepSeek, OpenAI), pool de API keys con rotación ante `429`, reintentos con backoff y continuación automática de respuestas truncadas.
- **Contexto técnico** inyectado desde [Context7](https://context7.com) con caché en Postgres (pre-warm al arrancar).
- **Memoria por agente y request** (`agent_context`) para conversaciones multi-turno.
- **Despliegue one-click** de un workspace como contenedor Docker (puertos 4000–4999).
- **Dashboard en tiempo real**: oficina animada con sprites, burbujas de diálogo, monitor de tokens/costo, trazas por request, chat libre ("Ask"), pausa/reanudación/cancelación.
- **Discord**: `/request`, `/status`, `/logs`.
- **Recuperación tras reinicio**: re-despacha tareas pendientes y marca como fallidas las que quedan colgadas >30 min.

---

## Arquitectura

### Diagrama de contexto

```mermaid
flowchart LR
    user((Usuario COE))
    discordUser((Usuario Discord))

    subgraph Edge["Traefik (red externa)"]
        tr[Router HTTPS + Let's Encrypt]
    end

    subgraph TheOffice["Docker Compose — red theoffice_internal"]
        dash["dashboard<br/>Next.js :3000"]
        orch["orchestrator<br/>Express + WS :3001"]
        bot["discord-bot"]
        pg[(PostgreSQL 16)]
        rd[(Redis 7)]
        ws[/"./workspaces<br/>(volumen)"/]
    end

    subgraph External["Servicios externos"]
        anth[Anthropic API]
        ds[DeepSeek API]
        oai[OpenAI API]
        c7[Context7 MCP]
        disc[Discord Gateway]
        li[LinkedIn API]
    end

    docker[["Docker daemon del host<br/>/var/run/docker.sock"]]

    user -->|HTTPS| tr
    tr -->|"/"| dash
    tr -->|"/ws"| orch
    dash -->|"BFF /api/proxy + X-API-Key"| orch
    discordUser --> disc --> bot
    bot -->|"PUBLISH requests"| rd
    bot -->|"GET /api/stats, /api/activity"| orch
    orch <--> rd
    orch <--> pg
    orch --> ws
    orch --> anth & ds & oai & c7
    orch -.-> li
    orch -->|"docker build / run"| docker
```

### Componentes internos del orchestrator

```mermaid
flowchart TB
    subgraph API["api/server.ts"]
        rest[REST Express]
        wss[WebSocketServer /ws]
        mw["middleware: apiKeyAuth + rateLimiter"]
    end

    subgraph Core["agents/"]
        reg[AgentRegistry]
        q[KeyedAsyncQueue<br/>1 tarea a la vez por agente]
        base[BaseAgent<br/>think / thinkJSON / delegate / blackboard]
        agents["Lead · Architect · DBA · Backend · Frontend<br/>QA · Security · DevOps · Auditor · Scheduler"]
        router[llm-router<br/>key pool · retry · fallback · continuation]
    end

    subgraph Infra
        bus[bus/redis-bus.ts<br/>Pub/Sub + Streams]
        db[db/client.ts + repositories.ts]
        audit[audit/audit-logger.ts]
        wsTool[tools/workspace.ts<br/>FS + git por workspace]
        c7[tools/context7-client.ts]
        cfg[config/loader.ts<br/>config/agents.yml]
    end

    rest --> mw --> reg
    reg --> q --> agents
    agents --> base
    base --> router
    base --> wsTool
    base --> c7
    base --> audit --> db
    audit --> bus
    reg --> bus
    bus --> wss
    base --> cfg
    router --> cfg
```

---

## Casos de uso

```mermaid
flowchart LR
    coe((Operador COE))
    dsc((Usuario Discord))
    sch((Scheduler<br/>automático))

    subgraph Sistema["TheOffice"]
        UC1([UC-01 Iniciar sesión])
        UC2([UC-02 Crear proyecto nuevo])
        UC3([UC-03 Continuar proyecto existente])
        UC4([UC-04 Monitorear oficina en tiempo real])
        UC5([UC-05 Pausar / reanudar / cancelar request])
        UC6([UC-06 Consultar traza de un request])
        UC7([UC-07 Desplegar workspace como contenedor])
        UC8([UC-08 Chat libre Ask])
        UC9([UC-09 Consultar costos y tokens])
        UC10([UC-10 Reset total de datos])
        UC11([UC-11 Enviar request por Discord])
        UC12([UC-12 Ver estado / logs por Discord])
        UC13([UC-13 Detectar tareas bloqueadas])
    end

    coe --> UC1 & UC2 & UC3 & UC4 & UC5 & UC6 & UC7 & UC8 & UC9 & UC10
    dsc --> UC11 & UC12
    sch --> UC13
    UC2 -.include.-> UC1
    UC3 -.extend.-> UC2
```

| ID | Caso de uso | Actor | Precondición | Flujo principal | Resultado |
|---|---|---|---|---|---|
| UC-01 | Iniciar sesión | COE | `COE_USERNAME`, `COE_PASSWORD`, `AUTH_SECRET` configurados | `POST /api/auth/login` → cookie `auth_token` (JWT HS256, 7 días, httpOnly) | Acceso al dashboard |
| UC-02 | Crear proyecto | COE | Sesión válida | Modo **Build** → `POST /api/requests` → Lead clasifica tier y crea DAG | Workspace `workspaces/<slug>` con código, Dockerfile, README y reportes |
| UC-03 | Continuar proyecto | COE | Workspace existente | `POST /api/requests` con `workspace_slug` → Lead lee manifest, log y archivos | Cambios incrementales sobre el mismo repo git |
| UC-04 | Monitorear | COE | Sesión válida | WebSocket `/ws` emite `audit`, `agent_state`, `tasks`, `responses` | Sprites, burbujas, actividad y pipeline en vivo |
| UC-05 | Controlar ejecución | COE | Request activo | `POST /api/requests/:id/{pause,resume,cancel}` o `/cancel-all` | Despacho detenido / reanudado / abortado (incluye `AbortController` del LLM) |
| UC-06 | Traza | COE | Request existente | `GET /api/requests/:id/trace` | Árbol de tareas, mensajes, duración y costo |
| UC-07 | Desplegar | COE | Workspace con `Dockerfile` | `POST /api/requests/:id/deploy` → `docker build` + `docker run -p <4000-4999>:3000` | URL `http://DEPLOY_HOST:<puerto>` |
| UC-08 | Ask | COE | — | Modo **Ask** → `POST /api/ask` con historial (10 turnos) y contexto del workspace | Respuesta conversacional (Claude → fallback DeepSeek) |
| UC-09 | Costos | COE | — | Pestañas *Agent Usage* y *Token Monitor* (`/api/stats`, `/api/agents`) | Tokens y USD por agente/modelo |
| UC-10 | Reset | COE | — | `POST /api/reset` → `TRUNCATE` + re-seed de `agent_state` | Base limpia (los workspaces en disco se conservan) |
| UC-11 | Request por Discord | Usuario Discord | Bot invitado, `DISCORD_CHANNEL_ID` | `/request task:<texto>` → `PUBLISH requests` | Respuestas de agentes publicadas en el canal |
| UC-12 | Estado/logs Discord | Usuario Discord | — | `/status`, `/logs [agent]` | Resumen de stats / actividad |
| UC-13 | Watchdog | Scheduler | `scheduler_interval_minutes` | Revisión periódica de handshakes > 5 min y tareas colgadas | Escalamiento al Lead / timeout a 30 min |

---

## Flujo de un request

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuario
    participant D as Dashboard (BFF)
    participant O as Orchestrator API
    participant R as AgentRegistry
    participant L as Lead
    participant A as Agentes (DAG)
    participant DB as PostgreSQL
    participant B as Redis Bus
    participant W as Workspace (FS + git)
    participant LLM as Proveedor LLM

    U->>D: Build "Necesito un sistema de ..."
    D->>O: POST /api/proxy/api/requests (X-API-Key)
    O->>R: handleNewRequest()
    R->>DB: INSERT requests / tasks(lead)
    R->>W: mkdir + git init
    R-->>O: 201 request
    O-->>D: request
    R->>L: taskQueue.run('lead')
    L->>LLM: Clasificar tier + PROJECT_MANIFEST
    L->>W: PROJECT_MANIFEST.json, global_state.json, PROJECT_LOG.md
    L->>DB: createPendingTask(...) con depends_on
    L->>B: task:assigned (tareas raíz)
    B->>R: task:assigned
    loop Por cada tarea lista
        R->>A: run(task + dependency_outputs)
        A->>LLM: think / thinkJSON (+ docs Context7)
        A->>W: writeFile + git commit (autor = agente)
        A->>W: updateGlobalState(handshake, DoD)
        A->>DB: tasks.status = done
        A->>B: task:completed
        B->>R: checkAndDispatchReady()
    end
    R->>DB: requests.status = done
    B-->>D: eventos vía WebSocket /ws
    D-->>U: Oficina animada + notificación de finalización
```

---

## Equipo de agentes

Definidos en [`config/agents.yml`](config/agents.yml) (modelo, fallback, prompt, delegación, presupuesto de tokens, color/posición en la oficina) e implementados en `services/orchestrator/src/agents/`.

| Agente | Rol | Modelo primario → fallback | Entregables principales | Puede delegar a |
|---|---|---|---|---|
| **Lead** | Task Lead / PM | claude-sonnet-4-6 → deepseek-chat | `PROJECT_MANIFEST.json`, `global_state.json`, `PROJECT_LOG.md`, DAG de tareas | backend, frontend, qa, architect, dba |
| **Architect** | Arquitecto de sistemas | gpt-4o → claude-sonnet-4-6 | `API_CONTRACTS.json`, `docs/ARCHITECTURE.md` | backend, frontend, qa |
| **DBA** | Administrador de BD | deepseek-chat → claude-sonnet-4-6 | `schema.prisma` **o** migraciones SQL idempotentes | qa |
| **Backend** | Backend & Infra | deepseek-chat → claude-sonnet-4-6 | `shared/types.ts`, `backend/**`, `docker-compose.yml`, `README.md` | qa |
| **Frontend** | UI/UX | claude-sonnet-4-6 → deepseek-chat | `frontend/**` (Next.js + Tailwind), generado en lotes | qa |
| **QA** | Verificación DoD | deepseek-chat → claude-sonnet-4-6 | `QA_REPORT.md`, tareas de revisión (máx. 3 iteraciones) | backend, frontend, dba, architect |
| **Security** | OWASP Top 10 | claude-sonnet-4-6 → deepseek-chat | `SECURITY_REPORT.md` | backend, frontend |
| **DevOps** | CI/CD & Docker | claude-sonnet-4-6 → deepseek-chat | `Dockerfile` (obligatorio), compose, `.github/workflows`, `Makefile`, `DEVOPS_REPORT.md` | — |
| **Auditor** | Gatekeeper | claude-sonnet-4-6 → deepseek-chat | `AUDIT_REPORT.md`, veredicto + `next_agent_override` | backend, frontend, devops, qa, security |
| **Scheduler** | Watchdog | deepseek-chat | Reporte de handshakes pendientes / bloqueos | lead |
| **Content** | LinkedIn | claude-sonnet-4-6 | Posts (tabla `linkedin_posts`) — **deshabilitado** en el registry | — |

Reglas del Auditor (zero tolerance): `APPROVED` solo si score ≥ 90, todos los DoD críticos en `pass` y **cero** `TODO/FIXME/placeholder`; `CONDITIONAL` entre 70–89; `REJECTED` si falta `Dockerfile` o `README`, si hay inconsistencia de stack o artefactos prometidos inexistentes. Un `REJECTED` con `next_agent_override` bloquea el despacho de cualquier otra tarea del request salvo la del agente indicado.

---

## Clasificación por tiers y DAG de tareas

| Tier | Tipo de proyecto | Equipo |
|---|---|---|
| — | Consulta directa | Lead responde sin crear tareas |
| 1 | Solo frontend (landing, catálogo, portfolio) | frontend → qa, devops |
| 2 | Backend ligero (1–3 tablas, sin roles) | backend → frontend → qa / security / devops |
| 3 | Full-stack (auth, roles, 4+ entidades) | architect → dba → backend → frontend → qa / security / devops → auditor |
| 4 | Solo API / bot / microservicio | architect → backend → qa / security / devops |

DAG completo (Tier 3), tal como lo construye `lead.ts`:

```mermaid
flowchart LR
    arch[Architect] --> dba[DBA]
    arch --> be[Backend]
    dba --> be
    arch --> fe[Frontend]
    be --> fe
    arch & dba & be & fe --> qa[QA]
    be & fe --> sec[Security]
    arch & be & fe --> dev[DevOps]
    qa & sec --> aud[Auditor]
    qa -. "rejected (iter < 3)" .-> rev["Tareas de revisión<br/>backend / frontend / dba"]
    rev -.-> qa
```

---

## Protocolo Blackboard

Cada workspace contiene un estado compartido que todos los agentes leen al inicio y actualizan al terminar (`BaseAgent.updateGlobalState`):

```jsonc
// workspaces/<slug>/global_state.json (estructura simplificada)
{
  "phase": "coding",
  "dod": [
    { "id": "DOD-INF-01", "description": "Dockerfile funcional", "owner": "devops",
      "priority": "critical", "status": "pass", "evidence": "...", "verified_by": "qa" }
  ],
  "handshakes": {
    "backend": { "done": true, "artifacts_delivered": ["shared/types.ts", "..."], "open_issues": [] }
  },
  "open_issues": [{ "issue": "...", "reported_by": "frontend", "status": "open" }],
  "audit_result": { "audit_status": "REJECTED", "next_agent_override": "devops" },
  "last_updated_by": "qa"
}
```

Artefactos típicos de un workspace: `PROJECT_MANIFEST.json`, `API_CONTRACTS.json`, `global_state.json`, `PROJECT_LOG.md`, `shared/types.ts`, `backend/`, `frontend/`, `Dockerfile`, `docker-compose.yml`, `README.md`, `QA_REPORT.md`, `SECURITY_REPORT.md`, `AUDIT_REPORT.md`, `DEVOPS_REPORT.md`.

---

## Ciclo de vida de tareas y requests

```mermaid
stateDiagram-v2
    [*] --> pending: createPendingTask
    pending --> queued: atomicSetQueued (deps done)
    pending --> failed: dependencia falló
    pending --> cancelled: dependencia cancelada / cancel
    queued --> working: agent.run()
    queued --> cancelled: cancel
    working --> done: processTask OK
    working --> failed: error / timeout 30 min
    working --> cancelled: AbortController
    done --> [*]
    failed --> [*]
    cancelled --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> received
    received --> analyzing: Lead toma el request
    analyzing --> in_progress: DAG creado
    analyzing --> done: consulta directa / error
    in_progress --> in_progress: pause / resume (flag paused)
    in_progress --> done: todas las tareas en estado terminal
    in_progress --> cancelled: cancel / cancel-all
```

---

## Modelo de datos

Schema base en [`services/orchestrator/src/db/schema.sql`](services/orchestrator/src/db/schema.sql) (cargado por `docker-entrypoint-initdb.d` en el primer arranque). Migraciones incrementales en `db/migrations/` y migraciones idempotentes en runtime (`AgentRegistry.runMigrations`: `docs_cache`, columnas DAG `depends_on`, `iteration`, `max_iterations`, `original_agent_id`, `updated_at`, y `requests.paused`).

```mermaid
erDiagram
    requests ||--o{ tasks : "contiene"
    tasks ||--o{ tasks : "parent_task_id"
    requests ||--o{ activity_log : "registra"
    tasks ||--o{ activity_log : "registra"
    requests ||--o{ agent_messages : ""
    tasks ||--o{ agent_messages : ""
    requests ||--o{ agent_context : "memoria"
    requests ||--o{ linkedin_posts : ""
    tasks ||--o{ linkedin_posts : ""
    tasks |o--o| agent_state : "current_task_id"

    requests {
        uuid id PK
        varchar source
        text content
        varchar status
        int priority
        varchar assigned_to
        bool paused
        timestamptz created_at
    }
    tasks {
        uuid id PK
        uuid request_id FK
        varchar agent_id
        varchar type
        varchar status
        jsonb input_data
        jsonb output_data
        uuid parent_task_id FK
        text_array depends_on
        int iteration
        int max_iterations
    }
    activity_log {
        bigserial id PK
        varchar agent_id
        varchar event_type
        text message
        int tokens_input
        int tokens_output
        decimal cost_usd
    }
    agent_state {
        varchar agent_id PK
        varchar status
        uuid current_task_id FK
        bigint total_tokens
        decimal total_cost
        int tasks_completed
    }
    agent_messages {
        bigserial id PK
        varchar from_agent
        varchar to_agent
        varchar message_type
        text content
    }
    agent_context {
        bigserial id PK
        varchar agent_id
        uuid request_id FK
        varchar role
        text content
        int seq
    }
    linkedin_posts {
        uuid id PK
        text content
        jsonb hashtags
        varchar status
    }
    docs_cache {
        bigserial id PK
        varchar library_id
        varchar topic
        text content
        timestamptz fetched_at
    }
```

---

## Bus de eventos (Redis)

`RedisBus` publica cada mensaje por **Pub/Sub** y además lo persiste en un **Stream** (`stream:<canal>`, `MAXLEN ~10000`).

| Canal | Eventos | Productor | Consumidor |
|---|---|---|---|
| `requests` | `request:new` | discord-bot | AgentRegistry |
| `tasks` | `task:assigned`, `task:dispatched`, `task:completed` | Agentes / Registry | Registry, WebSocket |
| `responses` | `agent:response` | BaseAgent.respond | WebSocket, discord-bot |
| `audit` | `activity_log` | AuditLogger | WebSocket |
| `agent_state` | `state:update`, `agent_state` | BaseAgent / reset | WebSocket |

El WebSocket `/ws` re-emite `audit`, `agent_state`, `tasks` y `responses` como `{ "type": <canal>, "data": <BusMessage> }`.

---

## API REST y WebSocket

Base: `http://orchestrator:3001` (red interna). Todas las rutas excepto `/api/health` y `/ws` requieren header `X-API-Key: $INTERNAL_API_KEY`. El navegador nunca llama al orchestrator directamente: usa el BFF del dashboard `/api/proxy/<ruta>`, que valida la cookie JWT y agrega la API key. `POST /api/requests` está limitado a **10 req/min por IP**.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/health` | Estado de DB, Redis, pools LLM, agentes y colas |
| GET | `/api/config` | Configuración pública de agentes (sin prompts) y costos |
| GET | `/api/agents` · `/api/agents/:id` | Estado + config de agentes |
| POST | `/api/requests` | Crear request `{ content, source?, workspace_slug? }` |
| GET | `/api/requests` · `/api/requests/active` | Últimos 50 / activos |
| GET | `/api/requests/:id` | Request + tareas |
| GET | `/api/requests/:id/trace` | Traza completa (tareas, mensajes, duración, agente) |
| POST | `/api/requests/:id/cancel` · `/pause` · `/resume` | Control de ejecución |
| POST | `/api/requests/cancel-all` | Cancela todos los activos |
| GET/POST/DELETE | `/api/requests/:id/deploy` | Estado / build+run / stop del contenedor del workspace (`{ workspace_slug }`) |
| POST | `/api/ask` | Chat libre `{ question, workspace_slug?, history? }` |
| GET | `/api/activity` · `/api/activity/:agentId` | Log de actividad (`?limit=`) |
| GET | `/api/messages` | Mensajes entre agentes |
| GET | `/api/stats` | Estadísticas agregadas |
| GET | `/api/linkedin` | Posts generados |
| POST | `/api/reset` | **Destructivo**: vacía requests, tasks, logs y contexto |

Ejemplo:

```bash
curl -s -X POST http://localhost:3001/api/requests \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $INTERNAL_API_KEY" \
  -d '{"source":"api","content":"Landing page para una cafetería con menú y contacto"}'
```

Rutas del dashboard: `/login`, `/` (oficina), `POST /api/auth/login`, `POST /api/auth/logout`, `/api/proxy/[...path]`.

---

## Router LLM

`services/orchestrator/src/agents/llm-router.ts`:

```mermaid
flowchart TD
    start([routeLLM agentId, messages]) --> cfg[Modelo primario desde agents.yml]
    cfg --> pick[ApiKeyPool.pick<br/>round-robin entre llaves no limitadas]
    pick --> call[callAnthropic / callDeepSeek / callOpenAI]
    call -->|OK| trunc{¿stop_reason = max_tokens?}
    trunc -->|sí, < 3 veces| cont[Continuación multi-turno] --> call
    trunc -->|no| cost[calculateCost + audit] --> fin([LLMResponse])
    call -->|429 / 5xx / timeout| retry[markRateLimited + backoff] --> pick
    call -->|error persistente| fb{¿fallback_model con llave?}
    fb -->|sí| call2[Mismo flujo con fallback] --> fin
    fb -->|no| err([throw])
    call -->|AbortError| abort([cancelado — sin fallback])
```

- Proveedor inferido por prefijo del modelo (`claude*` → Anthropic, `deepseek*` → DeepSeek, resto → OpenAI-compatible vía `OPENAI_API_URL`).
- Pool de llaves: `ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY_2` … `_10` (igual para `OPENAI_` y `DEEPSEEK_`).
- Recorte de historial al presupuesto de tokens y costo calculado con `cost_per_million_tokens`.

---

## Estructura del repositorio

```
theoffice/
├── config/
│   └── agents.yml                 # Agentes: modelo, fallback, prompt, delegación, costos
├── packages/
│   └── shared/                    # Tipos y constantes TS compartidos (@theoffice/shared)
├── services/
│   ├── orchestrator/
│   │   ├── Dockerfile             # Multi-stage node:22-alpine
│   │   └── src/
│   │       ├── index.ts           # Bootstrap: validateEnv → loadConfig → registry → server
│   │       ├── agents/            # BaseAgent, 11 agentes, AgentRegistry, llm-router
│   │       ├── api/server.ts      # REST + WebSocket + deploy + ask
│   │       ├── audit/             # AuditLogger (DB + bus)
│   │       ├── bus/               # RedisBus (pub/sub + streams)
│   │       ├── config/            # env.ts (validación), loader.ts (YAML + costos)
│   │       ├── db/                # client, repositories, schema.sql, migrations/
│   │       ├── integrations/      # LinkedIn UGC API
│   │       ├── middleware/        # auth (X-API-Key), rateLimit
│   │       ├── tools/             # workspace (FS+git), context7-client (MCP)
│   │       └── utils/             # keyed-async-queue, llm-helpers
│   ├── dashboard/
│   │   └── src/
│   │       ├── app/               # page.tsx (oficina), login/, api/auth, api/proxy
│   │       ├── components/office/ # OfficeScene, AgentSprite
│   │       ├── hooks/             # useWebSocket, useAgentState, useSpeechBubbles, useRequestTrace
│   │       ├── lib/               # api (BFF client), auth (JWT), agentBanter
│   │       └── middleware.ts      # Protección de rutas por cookie JWT
│   └── discord-bot/
│       └── src/                   # bot.ts (slash commands), index.ts
├── traefik/traefik.yml            # Config de referencia para un Traefik standalone
├── backups/                       # Dumps locales (ignorados, solo .gitkeep)
├── workspaces/                    # Proyectos generados (ignorados, solo .gitkeep)
├── docker-compose.yml
├── .env.example
└── .gitignore
```

---

## Requisitos

- Docker Engine 24+ y Docker Compose v2.
- Un Traefik en ejecución con red externa (por defecto `marketplace_marketplace`) y un `certresolver` llamado `letsencrypt`. Ajustar en `docker-compose.yml` si difiere.
- Dominio apuntando al host, definido en `APP_DOMAIN` (lo usan las reglas `Host(...)` de Traefik en `docker-compose.yml`).
- API keys: Anthropic (obligatoria), DeepSeek (recomendada: varios agentes la usan como primario), OpenAI (Architect), Discord (bot), Context7 y LinkedIn (opcionales).
- Para desarrollo sin Docker: Node.js 22+ y npm.

---

## Instalación y despliegue

```bash
git clone <repo-url> theoffice && cd theoffice
cp .env.example .env

# Generar secretos
openssl rand -base64 24   # POSTGRES_PASSWORD
openssl rand -base64 32   # AUTH_SECRET
openssl rand -hex 32      # INTERNAL_API_KEY

# Editar .env (APP_DOMAIN, llaves, secretos) y, si aplica, la red de Traefik en docker-compose.yml
docker compose build
docker compose up -d
docker compose logs -f orchestrator
```

Verificación:

```bash
docker compose exec orchestrator wget -qO- http://localhost:3001/api/health
```

Para instancias existentes, aplicar migraciones manuales si el volumen de Postgres ya existía:

```bash
docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  < services/orchestrator/src/db/migrations/002-phase2.sql
```

> El orchestrator monta `/var/run/docker.sock` y `./workspaces`. `HOST_WORKSPACES_PATH` debe ser la ruta **del host** a `./workspaces` (el `docker build` lo ejecuta el daemon del host).

---

## Desarrollo local

```bash
# Infraestructura
docker compose up -d postgres redis

# Orchestrator (POSTGRES_HOST=localhost, REDIS_URL=redis://localhost:6379)
cd services/orchestrator && npm install && npm run dev

# Dashboard (ORCHESTRATOR_URL=http://localhost:3001)
cd services/dashboard && npm install && npm run dev

# Discord bot
cd services/discord-bot && npm install && npm run dev
```

> En local el `postgres` no publica el puerto 5432 por defecto: añadir `ports: ["5432:5432"]` (y `6379` en redis) en un `docker-compose.override.yml` no versionado.
> Los workspaces se escriben en `/opt/theoffice/workspaces` (ruta fija en `tools/workspace.ts`).

Type-check:

```bash
cd services/orchestrator && npx tsc --noEmit
cd services/dashboard   && npx tsc --noEmit
```

---

## Variables de entorno

| Variable | Servicio | Obligatoria | Descripción |
|---|---|---|---|
| `ANTHROPIC_API_KEY` (`_2`…`_10`) | orchestrator | ✅ | Claude. Llaves adicionales activan el pool |
| `DEEPSEEK_API_KEY` (`_2`…`_10`) | orchestrator | Recomendada | Modelo primario de Backend, DBA, QA, Scheduler |
| `OPENAI_API_KEY` (`_2`…`_10`) | orchestrator | Opcional | Architect (gpt-4o) |
| `OPENAI_API_URL` | orchestrator | Opcional | Endpoint OpenAI-compatible |
| `CONTEXT7_API_KEY` | orchestrator | Opcional | Pre-warm e inyección de documentación |
| `POSTGRES_HOST/PORT/DB/USER/PASSWORD` | orchestrator, postgres | ✅ | Conexión a BD |
| `REDIS_URL` | orchestrator, bot | ✅ | Bus de eventos |
| `INTERNAL_API_KEY` | orchestrator, dashboard | ✅ | Auth servicio-a-servicio (`X-API-Key`) |
| `AUTH_SECRET` | dashboard | ✅ | Firma de JWT |
| `COE_USERNAME` / `COE_PASSWORD` | dashboard | ✅ | Credenciales del dashboard |
| `ORCHESTRATOR_URL` | dashboard | Auto | `http://orchestrator:3001` en compose |
| `DISCORD_BOT_TOKEN` / `DISCORD_CHANNEL_ID` | discord-bot | Para el bot | Bot y canal de respuestas |
| `LINKEDIN_ACCESS_TOKEN` / `LINKEDIN_PERSON_ID` | orchestrator | Opcional | Publicación del Content agent |
| `APP_DOMAIN` | compose (Traefik) | ✅ | Dominio público del dashboard y `/ws` |
| `DEPLOY_HOST` | orchestrator | Opcional | Host usado en las URLs de despliegue |
| `HOST_WORKSPACES_PATH` | orchestrator | Opcional | Ruta del host a `./workspaces` |
| `ADMIN_EMAIL` | traefik | Opcional | Notificaciones de Let's Encrypt |
| `NODE_ENV` | todos | — | `production` activa cookies `secure` |

---

## Seguridad

**Controles implementados**

- `.env` y certificados (`acme.json`) fuera del control de versiones.
- Validación de variables obligatorias al arrancar (`config/env.ts`) — falla rápido.
- Orchestrator sin CORS (`origin: false`) y protegido por `X-API-Key`; solo el WebSocket se expone por Traefik.
- Dashboard: JWT HS256 en cookie `httpOnly`, `sameSite=lax`, `secure` en producción; middleware de rutas; BFF que oculta la API key al navegador; retardo de 500 ms ante credenciales inválidas.
- Rate limiting en creación de requests.
- Protección de *path traversal* en `Workspace.readFile/writeFile`; validación de `workspace_slug` (`^[a-z0-9-]+$`) antes de `docker build`.

**Riesgos conocidos (revisar antes de exponer en producción)**

| Riesgo | Detalle | Mitigación sugerida |
|---|---|---|
| Docker socket montado | El orchestrator puede controlar el daemon del host | Docker socket proxy con permisos mínimos o builder aislado (rootless/Kaniko) |
| WebSocket `/ws` sin autenticación | Emite actividad, mensajes y salidas de agentes a cualquiera que conozca la URL | Validar cookie JWT o token firmado en el handshake |
| Código generado por LLM | Los workspaces se construyen y ejecutan como contenedores | Revisar antes de desplegar; limitar recursos y red de los contenedores |
| Comparación de credenciales no constante | `username === …` en login | `crypto.timingSafeEqual` y hash de contraseña |
| Rate limiter en memoria | Se reinicia con el proceso y no escala horizontalmente | Mover a Redis |
| `POST /api/reset` | Borrado total sin confirmación de servidor | Restringir por rol o deshabilitar en producción |

---

## Operación y troubleshooting

| Síntoma | Causa probable | Acción |
|---|---|---|
| `FATAL: Missing required environment variables` | `.env` incompleto | Completar según `.env.example` |
| `Config file not found` | `config/` no montado | Verificar volumen `./config:/app/config:ro` |
| `relation "agent_context" does not exist` | Volumen de Postgres anterior al schema actual | Aplicar `migrations/002-phase2.sql` |
| Tareas en `working` indefinidamente | LLM colgado / reinicio | El watchdog las falla a los 30 min; o `POST /api/requests/:id/cancel` |
| `No Dockerfile found in workspace` al desplegar | DevOps no terminó o falló | Revisar traza; continuar el proyecto pidiendo el Dockerfile |
| Dashboard redirige siempre a `/login` | `AUTH_SECRET` cambió o cookie expirada | Volver a iniciar sesión |
| `401 Unauthorized` desde el proxy | `INTERNAL_API_KEY` distinto entre servicios | Mismo `.env` para ambos |
| Pool de llaves agotado (429) | Límite del proveedor | Agregar `*_API_KEY_2…`; revisar `/api/health` → `llm` |

Logs útiles:

```bash
docker compose logs -f orchestrator | grep -E "Registry|LLM Router|KeyPool|TimeoutWatcher"
docker compose exec postgres psql -U theoffice -c "SELECT agent_id,status,total_tokens,total_cost FROM agent_state;"
```

Backup de la base:

```bash
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > backups/theoffice-$(date +%F).sql.gz
```

---

## Limitaciones conocidas y roadmap

- `packages/shared` está desactualizado respecto al orchestrator (lista solo 6 agentes y modelos antiguos); los servicios no lo importan aún.
- `schema.sql` siembra 6 agentes; los 5 restantes se siembran en runtime (`runMigrations`). Unificar en una migración.
- `traefik/traefik.yml` es una referencia standalone (resolver `le`, red `theoffice_internal`) y no coincide con los labels de compose (`letsencrypt`, `marketplace_marketplace`).
- El registro de despliegues (`deployedWorkspaces`) vive en memoria: se pierde al reiniciar el orchestrator.
- Ruta de workspaces fija (`/opt/theoffice/workspaces`): parametrizar vía variable de entorno.
- Sin suite de tests automatizados ni pipeline CI para el propio monorepo.
- Agente Content deshabilitado.

Próximos pasos sugeridos: tests unitarios de `KeyedAsyncQueue`, `llm-helpers` y del despacho DAG; CI con type-check y build de imágenes; autenticación del WebSocket; persistencia de despliegues en BD.

---

## Qué se versiona y qué no

| Se versiona | No se versiona (`.gitignore`) |
|---|---|
| Código fuente de `services/` y `packages/` | `.env`, `.env.*` (excepto `.env.example`) |
| `config/agents.yml`, `docker-compose.yml`, `traefik/traefik.yml` | `traefik/acme.json`, `*.pem`, `*.key` |
| `schema.sql` y migraciones | `.claude/` y configuración local de asistentes IA |
| `.env.example`, `README.md` | `node_modules/`, `dist/`, `.next/`, `*.tsbuildinfo` |
| `package-lock.json` | `workspaces/*` (salida generada en runtime) |
| `backups/.gitkeep`, `workspaces/.gitkeep` | `backups/*` (dumps), logs, cobertura, archivos de SO/editor |

---

## Licencia

Distribuido bajo licencia [MIT](LICENSE).
