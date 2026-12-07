import { AgentRegistry } from './agents/agent-registry';
import { createServer } from './api/server';
import { loadConfig } from './config/loader';
import { validateEnv } from './config/env';

async function main() {
    validateEnv();
    console.log('╔═══════════════════════════════════════╗');
    console.log('║     🏢 TheOffice — Orchestrator       ║');
    console.log('║     AI Virtual Office v1.0.0          ║');
    console.log('╚═══════════════════════════════════════╝');

    const config = loadConfig();
    console.log(`[Boot] Loaded ${Object.keys(config.agents).length} agent profiles`);

    const registry = new AgentRegistry();
    await registry.start();

    const { server } = createServer(registry);
    const port = 3001;

    server.listen(port, '0.0.0.0', () => {
        console.log(`[API] HTTP + WebSocket server on port ${port}`);
        console.log(`[API] Health: http://0.0.0.0:${port}/api/health`);
        console.log(`[API] WebSocket: ws://0.0.0.0:${port}/ws`);
        console.log('[Boot] ✅ TheOffice is operational');
    });

    const shutdown = async () => {
        console.log('\n[Shutdown] Graceful shutdown initiated...');
        registry.stop();
        server.close();
        process.exit(0);
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

main().catch((err) => {
    console.error('[Fatal]', err);
    process.exit(1);
});
