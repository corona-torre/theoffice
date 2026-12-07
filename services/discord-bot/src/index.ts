import { DiscordBot } from './bot';

async function main() {
    console.log('╔═══════════════════════════════════════╗');
    console.log('║    🤖 TheOffice — Discord Bot         ║');
    console.log('╚═══════════════════════════════════════╝');

    const bot = new DiscordBot();
    await bot.start();

    const shutdown = () => {
        console.log('[Discord] Shutting down...');
        bot.stop();
        process.exit(0);
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

main().catch((err) => {
    console.error('[Fatal]', err);
    process.exit(1);
});
