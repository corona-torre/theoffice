import Redis from 'ioredis';

export interface BusMessage {
    id: string;
    type: string;
    payload: Record<string, unknown>;
    timestamp: number;
    source: string;
}

type MessageHandler = (message: BusMessage) => void | Promise<void>;

export class RedisBus {
    private publisher: Redis;
    private subscriber: Redis;
    private handlers: Map<string, MessageHandler[]> = new Map();

    constructor() {
        const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
        this.publisher = new Redis(redisUrl);
        this.subscriber = new Redis(redisUrl);

        this.publisher.on('error', (err) => console.error('[Redis Publisher]', err.message));
        this.subscriber.on('error', (err) => console.error('[Redis Subscriber]', err.message));

        // Registrar el listener de mensajes una sola vez
        this.setupMessageListener();
    }

    async publish(channel: string, message: Omit<BusMessage, 'timestamp'>): Promise<void> {
        const fullMessage: BusMessage = {
            ...message,
            timestamp: Date.now(),
        };
        await this.publisher.publish(channel, JSON.stringify(fullMessage));

        await this.publisher.xadd(
            `stream:${channel}`,
            'MAXLEN', '~', '10000',
            '*',
            'data', JSON.stringify(fullMessage)
        );
    }

    async subscribe(channel: string, handler: MessageHandler): Promise<void> {
        if (!this.handlers.has(channel)) {
            this.handlers.set(channel, []);
            await this.subscriber.subscribe(channel);
        }
        this.handlers.get(channel)!.push(handler);

        // El listener de 'message' se registra una sola vez en el constructor
        // para evitar duplicados al suscribir múltiples handlers al mismo canal
    }

    private setupMessageListener(): void {
        this.subscriber.on('message', (channel, data) => {
            try {
                const message = JSON.parse(data) as BusMessage;
                const handlers = this.handlers.get(channel) || [];
                handlers.forEach(h => {
                    try { h(message); } catch (err) { console.error(`[Bus Handler Error] ${channel}:`, err); }
                });
            } catch (err) {
                console.error(`[Bus Parse Error] ${channel}:`, err);
            }
        });
    }

    async getStreamHistory(channel: string, count = 100): Promise<BusMessage[]> {
        const results = await this.publisher.xrevrange(`stream:${channel}`, '+', '-', 'COUNT', count);
        return results.map(([, fields]) => {
            const dataIdx = fields.indexOf('data');
            return JSON.parse(fields[dataIdx + 1]) as BusMessage;
        });
    }

    async healthCheck(): Promise<boolean> {
        try {
            const result = await this.publisher.ping();
            return result === 'PONG';
        } catch {
            return false;
        }
    }

    async close(): Promise<void> {
        await this.subscriber.quit();
        await this.publisher.quit();
    }
}

let busInstance: RedisBus | null = null;

export function getBus(): RedisBus {
    if (!busInstance) {
        busInstance = new RedisBus();
    }
    return busInstance;
}
