import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'yaml';

export interface AgentConfig {
    name: string;
    role: string;
    model: string;
    fallback_model: string;
    avatar: string;
    color: string;
    position: { x: number; y: number };
    system_prompt: string;
    can_delegate_to: string[];
    max_tokens_per_task: number;
}

export interface CostConfig {
    input: number;
    output: number;
}

export interface AppConfig {
    agents: Record<string, AgentConfig>;
    cost_per_million_tokens: Record<string, CostConfig>;
    scheduler_interval_minutes: number;
}

let configCache: AppConfig | null = null;

export function loadConfig(): AppConfig {
    if (configCache) return configCache;

    const configPaths = [
        path.resolve('/app/config/agents.yml'),
        path.resolve(process.cwd(), 'config/agents.yml'),
        path.resolve(process.cwd(), '../../config/agents.yml'),
    ];

    let configPath = '';
    for (const p of configPaths) {
        if (fs.existsSync(p)) {
            configPath = p;
            break;
        }
    }

    if (!configPath) {
        throw new Error(`Config file not found. Searched: ${configPaths.join(', ')}`);
    }

    const raw = fs.readFileSync(configPath, 'utf-8');
    configCache = yaml.parse(raw) as AppConfig;
    console.log(`[Config] Loaded from ${configPath} — ${Object.keys(configCache.agents).length} agents`);
    return configCache;
}

export function getAgentConfig(agentId: string): AgentConfig {
    const config = loadConfig();
    const agent = config.agents[agentId];
    if (!agent) throw new Error(`Agent config not found: ${agentId}`);
    return agent;
}

export function getCostForModel(model: string): CostConfig {
    const config = loadConfig();
    return config.cost_per_million_tokens[model] || { input: 0, output: 0 };
}

export function calculateCost(model: string, inputTokens: number, outputTokens: number): number {
    const costs = getCostForModel(model);
    return (inputTokens * costs.input + outputTokens * costs.output) / 1_000_000;
}
