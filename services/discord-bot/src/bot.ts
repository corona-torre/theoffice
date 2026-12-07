import { Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder } from 'discord.js';
import Redis from 'ioredis';

const commands = [
    new SlashCommandBuilder()
        .setName('request')
        .setDescription('Enviar un request al equipo de IA')
        .addStringOption(opt => opt.setName('task').setDescription('Descripción de la tarea').setRequired(true)),
    new SlashCommandBuilder()
        .setName('status')
        .setDescription('Ver el estado actual de la oficina'),
    new SlashCommandBuilder()
        .setName('logs')
        .setDescription('Ver los últimos logs de actividad')
        .addStringOption(opt => opt.setName('agent').setDescription('Filtrar por agente').setRequired(false)),
];

export class DiscordBot {
    private client: Client;
    private publisher: Redis;
    private subscriber: Redis;

    constructor() {
        this.client = new Client({
            intents: [
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMessages,
                GatewayIntentBits.MessageContent,
            ],
        });

        const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
        this.publisher = new Redis(redisUrl);
        this.subscriber = new Redis(redisUrl);
    }

    async start(): Promise<void> {
        const token = process.env.DISCORD_BOT_TOKEN;
        if (!token) {
            console.log('[Discord] No DISCORD_BOT_TOKEN set — bot disabled');
            return;
        }

        await this.registerCommands(token);
        this.setupEventHandlers();
        await this.setupResponseListener();
        await this.client.login(token);
        console.log('[Discord] Bot connected');
    }

    private async registerCommands(token: string): Promise<void> {
        const rest = new REST({ version: '10' }).setToken(token);
        try {
            const clientId = Buffer.from(token.split('.')[0], 'base64').toString();
            await rest.put(Routes.applicationCommands(clientId), { body: commands.map(c => c.toJSON()) });
            console.log('[Discord] Slash commands registered');
        } catch (err) {
            console.error('[Discord] Failed to register commands:', (err as Error).message);
        }
    }

    private setupEventHandlers(): void {
        this.client.on(Events.ClientReady, (c) => {
            console.log(`[Discord] Logged in as ${c.user.tag}`);
        });

        this.client.on(Events.InteractionCreate, async (interaction) => {
            if (!interaction.isChatInputCommand()) return;

            const { commandName } = interaction;

            if (commandName === 'request') {
                const task = interaction.options.getString('task', true);
                await interaction.deferReply();

                await this.publisher.publish('requests', JSON.stringify({
                    id: interaction.id,
                    type: 'request:new',
                    payload: {
                        source: 'discord',
                        content: task,
                        channel_id: interaction.channelId,
                        user_id: interaction.user.id,
                    },
                    timestamp: Date.now(),
                    source: 'discord',
                }));

                await interaction.editReply(`📨 Request recibido: "${task}"\n🤖 El Lead está analizando tu solicitud...`);
            }

            if (commandName === 'status') {
                await interaction.deferReply();
                try {
                    const response = await fetch(`http://orchestrator:3001/api/stats`);
                    const stats = await response.json() as any;
                    const agentLines = stats.agents?.map((a: any) =>
                        `${a.status === 'working' ? '🟢' : '⚪'} **${a.agent_id}** — ${a.status} | ${a.tasks_completed} tasks | $${parseFloat(a.total_cost).toFixed(4)}`
                    ).join('\n') || 'No agents found';

                    await interaction.editReply(
                        `🏢 **TheOffice Status**\n\n` +
                        `📊 Requests: ${stats.requests?.total || 0} total | ${stats.requests?.active || 0} active\n` +
                        `💰 Total cost: $${parseFloat(stats.activity?.total_cost || 0).toFixed(4)}\n` +
                        `🔤 Total tokens: ${stats.activity?.total_tokens || 0}\n\n` +
                        `**Agents:**\n${agentLines}`
                    );
                } catch {
                    await interaction.editReply('❌ Could not fetch status from orchestrator');
                }
            }

            if (commandName === 'logs') {
                await interaction.deferReply();
                const agent = interaction.options.getString('agent');
                try {
                    const url = agent
                        ? `http://orchestrator:3001/api/activity/${agent}`
                        : `http://orchestrator:3001/api/activity?limit=10`;
                    const response = await fetch(url);
                    const logs = await response.json() as any[];
                    const lines = logs.slice(0, 10).map((log: any) =>
                        `\`${new Date(log.timestamp).toLocaleTimeString()}\` **${log.agent_id}** [${log.event_type}] ${log.message || ''}`
                    ).join('\n') || 'No logs found';

                    await interaction.editReply(`📋 **Activity Log** ${agent ? `(${agent})` : ''}\n\n${lines}`);
                } catch {
                    await interaction.editReply('❌ Could not fetch logs');
                }
            }
        });
    }

    private async setupResponseListener(): Promise<void> {
        await this.subscriber.subscribe('responses');
        this.subscriber.on('message', async (_channel, data) => {
            try {
                const message = JSON.parse(data);
                if (message.payload?.request_id) {
                    const channelId = process.env.DISCORD_CHANNEL_ID;
                    if (channelId && this.client.isReady()) {
                        const channel = await this.client.channels.fetch(channelId);
                        if (channel && 'send' in channel) {
                            const agentId = message.payload.agent_id || 'system';
                            await (channel as any).send(
                                `🤖 **${agentId}** completó una tarea:\n${(message.payload.message || '').substring(0, 1800)}`
                            );
                        }
                    }
                }
            } catch (err) {
                console.error('[Discord] Response listener error:', (err as Error).message);
            }
        });
    }

    stop(): void {
        this.client.destroy();
        this.publisher.disconnect();
        this.subscriber.disconnect();
    }
}
