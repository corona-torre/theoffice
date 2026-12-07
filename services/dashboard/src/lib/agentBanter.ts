// ─── Agent Banter Library ─────────────────────────────────────────────────────
// Casual, colloquial Spanish phrases for each agent's speech bubbles.
// Phrases are contextual (keyword-matched from task descriptions) and
// personality-driven — each agent has their own voice.

type EventCategory = 'thinking' | 'working' | 'done' | 'error' | 'idle';

const BANTER: Record<EventCategory, Record<string, string[]>> = {
    thinking: {
        lead: [
            'A ver qué nos llegó hoy...',
            'Mmm, esto tiene miga...',
            '¿Para qué tier va esto?',
            'Déjame entender qué necesitan...',
            'Bien, armemos el plan...',
            'Interesante pedido...',
            'Analizando el contexto...',
        ],
        backend: [
            'Veamos cómo modelar esto...',
            'Hmm, ¿API REST o qué?',
            'Déjame pensar la lógica...',
            '¿Cómo organizo los endpoints?',
            'Primero el modelo de datos...',
            'Hay varias formas de hacerlo...',
        ],
        frontend: [
            '¿Cómo lo hago visualmente?',
            'Mmm, ¿qué paleta le va?',
            'Me imagino el layout...',
            'Vamos con algo limpio y moderno',
            '¿Mobile first o desktop?',
            'Pensando la UX...',
        ],
        qa: [
            '¿Qué puede salir mal acá?',
            'Preparando mi lista de casos...',
            'Hmm, ¿edge cases?',
            'A ver qué me mandaron...',
            'Vamos a destruir esto 😏',
            '¿Dónde está el bug escondido?',
        ],
        architect: [
            '¿Qué patrón le va mejor?',
            'Pensando la estructura...',
            'Necesito ver el panorama completo',
            '¿Microservicios o monolito?',
            'Diseñando la arquitectura...',
            '¿Cómo escala esto?',
        ],
        dba: [
            '¿Cómo modelo las tablas?',
            'A ver el esquema que necesitamos...',
            'Pensando los índices...',
            '¿Relacional o NoSQL acá?',
            'Las relaciones entre entidades...',
            '¿Cuántas transacciones por segundo?',
        ],
        security: [
            '¿Qué vectores de ataque hay?',
            'Analizando la superficie...',
            'Checando el OWASP Top 10...',
            '¿Dónde puede filtrarse info?',
            'Primero los riesgos críticos...',
            'Hmm, esto necesita revisión...',
        ],
        auditor: [
            'Revisando el expediente...',
            '¿Cumple con todos los criterios?',
            'A ver qué entregaron...',
            'Analizando la documentación...',
            '¿Todo en regla?',
            'Preparando la auditoría...',
        ],
        devops: [
            '¿Cómo armamos el pipeline?',
            'Pensando el CI/CD...',
            '¿Qué infraestructura necesita?',
            'A ver el docker-compose...',
            'Planificando el deploy...',
            '¿Zero-downtime posible?',
        ],
        scheduler: [
            'Organizando las prioridades...',
            '¿Quién está libre?',
            'Calculando tiempos...',
            'Coordinando el equipo...',
        ],
        content: [
            '¿Qué mensaje queremos transmitir?',
            'Pensando el tono...',
            '¿A quién le hablamos?',
            'Armando la estructura del copy...',
        ],
        default: [
            'Analizando el pedido...',
            'Déjame pensar...',
            'Mmm, interesante...',
        ],
    },

    working: {
        lead: [
            'Asignando tareas al equipo...',
            'Armando el plan de ataque',
            'Coordinando a todos...',
            'Definiendo los entregables...',
            'Distribuyendo el trabajo...',
            'El equipo sabe qué hacer',
        ],
        backend: [
            'Armando los endpoints...',
            'Escribiendo la lógica de negocio...',
            'Conectando con la base de datos...',
            'Implementando la API...',
            'Configurando el servidor...',
            'Esto va quedando prolijo...',
        ],
        frontend: [
            'Armando los componentes...',
            'Aplicando los estilos...',
            'Haciendo el responsive...',
            'Esto va quedando lindo... 🎨',
            'Animando los elementos...',
            'Puliendo los detalles visuales...',
        ],
        qa: [
            'Corriendo los tests...',
            'Buscando bugs... hay uno escondido',
            'Probando casos extremos...',
            'Validando el flujo completo...',
            'Documentando los resultados...',
            'A ver si se rompe con esto...',
        ],
        architect: [
            'Diseñando los contratos...',
            'Definiendo la estructura...',
            'Documentando la arquitectura...',
            'Armando el diagrama...',
            'Definiendo los límites del sistema...',
        ],
        dba: [
            'Creando las tablas...',
            'Optimizando las queries...',
            'Escribiendo las migraciones...',
            'Revisando los índices...',
            'Modelando las relaciones...',
        ],
        security: [
            'Escaneando vulnerabilidades...',
            'Revisando el código...',
            'Analizando los endpoints...',
            'Checando autenticación...',
            'Revisando los permisos...',
            'Auditando el flujo de datos...',
        ],
        auditor: [
            'Evaluando cada criterio...',
            'Revisando la documentación...',
            'Checando los entregables...',
            'Comparando contra el estándar...',
            'Calculando el score...',
            'Revisando cada punto...',
        ],
        devops: [
            'Armando el pipeline...',
            'Configurando los containers...',
            'Escribiendo los workflows...',
            'Probando el deploy...',
            'Configurando el CI...',
            'Scripts de deployment listos...',
        ],
        scheduler: [
            'Asignando prioridades...',
            'Ajustando el calendario...',
            'Organizando la cola...',
        ],
        content: [
            'Redactando el copy...',
            'Puliendo el tono...',
            'Escribiendo el contenido...',
        ],
        default: [
            'Trabajando en esto...',
            'En proceso...',
            'Casi listo...',
        ],
    },

    done: {
        lead: [
            '¡El equipo ya tiene su plan! ✓',
            'Plan definido, a trabajar todos',
            'Misión cumplida de mi parte',
            '¡Excelente! Que empiece el build',
            'El team tiene todo claro',
        ],
        backend: [
            '¡API lista! Backend terminado ✓',
            'Servidor corriendo, todo en verde',
            'Los endpoints están funcionando',
            'El backend está sólido',
            '¡Terminé! Que lo revise QA',
        ],
        frontend: [
            '¡Quedó hermoso! 🎨',
            'La UI está impecable ✓',
            '¡Mirá qué lindo quedó!',
            'Responsive y todo, listo',
            '¡Terminé! Que lo vea QA',
        ],
        qa: [
            'Todos los tests en verde ✅',
            'Pasó todo, está aprobado',
            'Sin bugs críticos, va bien',
            'QA aprobado, puede seguir',
            'Revisado y aprobado 👍',
        ],
        architect: [
            'La arquitectura está definida ✓',
            'Estructura sólida, pueden construir',
            'Los contratos están listos',
            'Arquitectura documentada',
        ],
        dba: [
            'Migraciones listas, BD configurada ✓',
            'El esquema está optimizado',
            'Índices creados, queries rápidas',
            'Base de datos lista para prod',
        ],
        security: [
            'Auditoría completada 🔐',
            'Sin vulnerabilidades críticas ✓',
            'El reporte de seguridad está listo',
            'El código está seguro, pueden seguir',
        ],
        auditor: [
            'Auditoría finalizada 📋',
            'El proyecto cumple los estándares ✓',
            'Certificado emitido',
            'Todo en orden, aprobado',
        ],
        devops: [
            'Pipeline configurado 🚀',
            'CI/CD listo para producción ✓',
            'El deploy está automatizado',
            'Infraestructura lista',
        ],
        scheduler: [
            'Todo coordinado ⏰',
            'El equipo tiene su agenda',
            'Prioridades asignadas ✓',
        ],
        content: [
            '¡El copy está listo! ✍️',
            'Contenido redactado y pulido ✓',
            '¡Quedó muy bien!',
        ],
        default: [
            '¡Listo! ✓',
            'Tarea completada',
            'Terminé, siguiente...',
        ],
    },

    error: {
        lead: [
            'Ups, algo salió mal...',
            'Hay un problema, investigando...',
            'Esto no era lo esperado...',
        ],
        backend: [
            'Hmm, algo falla en el servidor...',
            'Error en el código, revisando...',
            'Esto necesita debug...',
        ],
        frontend: [
            'Algo se rompió en la UI...',
            'Error de renderizado, viendo...',
            'Mmm, no funciona como esperaba...',
        ],
        qa: [
            '¡Encontré algo! Bug confirmado',
            'Esto no pasa los tests',
            'Hay un problema, lo reporto',
        ],
        security: [
            '¡Alerta! Vulnerabilidad encontrada',
            'Riesgo detectado, notificando...',
            'Esto es un problema de seguridad',
        ],
        devops: [
            'El build falló, revisando logs...',
            'Pipeline con error, investigando...',
            'El container no levanta...',
        ],
        default: [
            'Ups, algo salió mal...',
            'Error detectado, revisando...',
            'Necesito reintentarlo...',
        ],
    },

    idle: {
        lead: [
            '¿Cómo van todos con la carga?',
            'Bien tranqui por ahora...',
            'Esperando el próximo pedido',
            'El equipo está en modo standby',
            'Buen ritmo el de hoy',
        ],
        backend: [
            'La API está lista para lo que venga',
            'Todo tranqui por acá...',
            'Leyendo sobre los nuevos features de Node',
            'Los logs se ven bien hoy',
        ],
        frontend: [
            'Ideas para el próximo proyecto... 💡',
            'Leyendo sobre React 19',
            'Tranqui, esperando trabajo...',
            'Probando animaciones nuevas',
        ],
        qa: [
            'Listo para romper lo que sea 😄',
            'Sin bugs en mi radar por ahora',
            'Esperando algo para testear...',
            'La cobertura de tests está bien',
        ],
        architect: [
            '¿Alguien quiere refactorizar algo? 🤔',
            'Revisando los patrones de diseño',
            'Leyendo sobre event sourcing',
            'La arquitectura está sólida',
        ],
        dba: [
            'Los logs de la BD se ven impecables',
            'Nada como una BD bien indexada',
            'Revisando el plan de backups',
            'VACUUM ANALYZE completado ✓',
        ],
        security: [
            'Monitoreando el sistema...',
            'Todo en calma en el perímetro',
            'Sin amenazas detectadas',
            'Rotando las API keys 🔑',
        ],
        auditor: [
            'Toda la documentación al día 📋',
            'Los procesos están en orden',
            'Revisando los estándares actualizados',
        ],
        devops: [
            'La infra está estable 🟢',
            'Revisando los logs por si acaso...',
            'Todo en producción funciona bien',
            'Uptime al 99.9% esta semana',
        ],
        scheduler: [
            'La cola está vacía, buen día',
            'Todo coordinado por ahora ⏰',
        ],
        content: [
            'Pensando ideas para el próximo copy ✍️',
            'Leyendo sobre tendencias de contenido',
        ],
        default: [
            'En standby...',
            'Listo para el próximo task',
            'Esperando instrucciones...',
        ],
    },
};

// ─── Topic-aware phrase overrides ─────────────────────────────────────────────
// When task description matches keywords, use more specific/contextual phrases
const TOPIC_OVERRIDES: Array<{
    keywords: string[];
    phrases: Partial<Record<string, { thinking?: string[]; working?: string[] }>>;
}> = [
    {
        keywords: ['login', 'auth', 'usuario', 'contraseña', 'jwt', 'token', 'sesion', 'session', 'registro'],
        phrases: {
            backend: { working: ['Implementando el sistema de auth...', 'Armando el JWT y los tokens...', 'Configurando la seguridad del login...'] },
            frontend: { working: ['Diseñando el formulario de login...', 'Armando la pantalla de registro...'] },
            security: { thinking: ['Auth necesita revisión cuidadosa...', 'Ojo con el sistema de login...'], working: ['Chequeando el JWT implementation...', 'Revisando el flujo de sesiones...'] },
        },
    },
    {
        keywords: ['landing', 'pagina', 'página', 'web', 'sitio', 'home', 'page', 'hosting'],
        phrases: {
            frontend: { thinking: ['Me imagino una landing que impacte...', 'Vamos con algo visualmente fuerte...'], working: ['Armando el hero section...', 'La landing va a quedar increíble...', 'Diseñando la sección de precios...'] },
            backend: { working: ['Preparando las APIs para el front...', 'Configurando el servidor estático...'] },
        },
    },
    {
        keywords: ['precio', 'plan', 'suscripcion', 'suscripción', 'pago', 'stripe', 'factura', 'cobro', 'costo'],
        phrases: {
            backend: { working: ['Implementando la lógica de precios...', 'Configurando los planes de suscripción...'] },
            frontend: { working: ['Armando la tabla comparativa de precios...', 'El pricing section va a quedar claro...'] },
            security: { working: ['Los pagos necesitan SSL obligatorio...', 'Revisando el flujo de pagos...'] },
        },
    },
    {
        keywords: ['docker', 'deploy', 'produccion', 'producción', 'servidor', 'kubernetes', 'container', 'k8s'],
        phrases: {
            devops: { thinking: ['¿Cómo containerizamos esto?', 'Pensando la estrategia de deploy...'], working: ['Docker compose listo...', 'El pipeline va a funcionar perfecto...', 'Configurando el ambiente de producción...'] },
            backend: { working: ['Adaptando el código para el container...', 'Revisando las variables de entorno...'] },
        },
    },
    {
        keywords: ['base de datos', 'database', 'tabla', 'sql', 'mysql', 'postgres', 'mongodb', 'esquema', 'migracion'],
        phrases: {
            dba: { thinking: ['A ver el esquema que necesitamos...', '¿Cómo normalizo esto?'], working: ['Diseñando las relaciones entre tablas...', 'Los índices van a acelerar todo...', 'Optimizando el modelo de datos...'] },
            backend: { working: ['Configurando la conexión a la BD...', 'Armando el ORM...'] },
        },
    },
    {
        keywords: ['dashboard', 'panel', 'admin', 'metricas', 'métricas', 'analytics', 'graficos', 'gráficos', 'reportes'],
        phrases: {
            frontend: { working: ['El dashboard va a quedar muy visual...', 'Armando los gráficos y métricas...', 'Los charts van a quedar lindos...'] },
            backend: { working: ['Exponiendo los datos para el dashboard...', 'Armando los endpoints de estadísticas...'] },
        },
    },
    {
        keywords: ['api', 'rest', 'endpoint', 'crud', 'servicio', 'microservicio', 'graphql'],
        phrases: {
            backend: { thinking: ['¿Cómo diseño esta API?', 'Pensando la estructura de endpoints...'], working: ['Implementando los endpoints CRUD...', 'La API va a estar bien documentada...'] },
            architect: { thinking: ['Definiendo los contratos de la API...', 'Pensando la estructura de servicios...'] },
        },
    },
    {
        keywords: ['chat', 'mensaje', 'mensaje', 'notificacion', 'notificación', 'tiempo real', 'websocket', 'socket'],
        phrases: {
            backend: { working: ['Configurando el WebSocket...', 'Implementando el sistema de mensajería...'] },
            frontend: { working: ['Armando la UI del chat...', 'Conectando el WebSocket al front...'] },
        },
    },
    {
        keywords: ['ecommerce', 'tienda', 'carrito', 'producto', 'compra', 'checkout', 'venta'],
        phrases: {
            backend: { working: ['Implementando el carrito de compras...', 'Armando el sistema de órdenes...'] },
            frontend: { working: ['Diseñando la tienda online...', 'El carrito va a ser muy fluido...'] },
            security: { working: ['E-commerce requiere seguridad extra...', 'Revisando el flujo de pagos...'] },
        },
    },
];

// ─── Idle cross-agent chatter ─────────────────────────────────────────────────
// Ambient phrases that play randomly when no tasks are active
export const IDLE_CROSS_CHATTER: Array<{ agent: string; text: string }> = [
    { agent: 'frontend', text: '¿Alguien vio las nuevas features de React 19?' },
    { agent: 'backend', text: 'TypeScript 5.4 tiene mejoras muy buenas' },
    { agent: 'qa', text: '¿Cuándo van a escribir más tests? 😅' },
    { agent: 'security', text: 'Recuerden rotar las API keys 🔑' },
    { agent: 'devops', text: 'Uptime al 99.9% esta semana 🟢' },
    { agent: 'lead', text: 'Buen trabajo a todos el sprint anterior' },
    { agent: 'architect', text: 'Tengo ganas de refactorizar algo... 🤔' },
    { agent: 'dba', text: 'Los logs de la BD se ven impecables' },
    { agent: 'frontend', text: '¿Hacemos dark mode en todo? 🌙' },
    { agent: 'backend', text: 'El caching redujo la latencia un 40%' },
    { agent: 'qa', text: 'Suite de tests al 87% de cobertura 📊' },
    { agent: 'scheduler', text: 'El daily es en 5 minutos ⏰' },
    { agent: 'content', text: 'El último copy que hice quedó muy bien ✍️' },
    { agent: 'security', text: 'Nadie usa password123 acá, ¿no? 😂' },
    { agent: 'devops', text: 'Nuevo tag de Docker en producción ✅' },
    { agent: 'lead', text: 'Muy contento con el rendimiento del equipo' },
    { agent: 'auditor', text: 'Toda la documentación al día, como debe ser 📋' },
    { agent: 'dba', text: 'VACUUM ANALYZE completado, BD optimizada 💪' },
    { agent: 'architect', text: '¿Vieron el paper sobre event sourcing?' },
    { agent: 'frontend', text: 'Los Core Web Vitals mejoraron esta semana 🚀' },
    { agent: 'backend', text: 'Zero errores 500 en los últimos 3 días' },
    { agent: 'security', text: 'Scaneé los containers, todo limpio 🔐' },
    { agent: 'devops', text: 'El rollback automático funciona perfecto' },
    { agent: 'lead', text: '¿Alguien necesita unblock? Avisen' },
    { agent: 'qa', text: 'Los tests de regresión corren en 2 minutos ahora ⚡' },
];

// ─── Main picker function ─────────────────────────────────────────────────────
function mapEventToCategory(eventType: string): EventCategory {
    const e = eventType.toLowerCase();
    if (e === 'thinking') return 'thinking';
    if (e === 'done') return 'done';
    if (e === 'error') return 'error';
    if (e === 'idle') return 'idle';
    // working, responding, delegating → working
    return 'working';
}

function pick(arr: string[]): string {
    return arr[Math.floor(Math.random() * arr.length)];
}

export function pickBanterPhrase(
    agentId: string,
    eventType: string,
    context?: string,
): string {
    const category = mapEventToCategory(eventType);

    // Try topic overrides first (thinking + working only, when context available)
    if (context && (category === 'thinking' || category === 'working')) {
        const lower = context.toLowerCase();
        for (const topic of TOPIC_OVERRIDES) {
            if (topic.keywords.some(kw => lower.includes(kw))) {
                const agentOverrides = topic.phrases[agentId];
                if (agentOverrides) {
                    const categoryPhrases = agentOverrides[category];
                    if (categoryPhrases && categoryPhrases.length > 0) {
                        return pick(categoryPhrases);
                    }
                }
            }
        }
    }

    // Per-agent phrases
    const agentBank = BANTER[category][agentId] || BANTER[category].default || BANTER.working.default;
    return pick(agentBank);
}

export function getIdleChatter(availableAgents: string[]): Array<{ agent: string; text: string }> {
    const filtered = IDLE_CROSS_CHATTER.filter(c => availableAgents.includes(c.agent));
    const shuffled = [...filtered].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, 1 + Math.floor(Math.random() * 2));
}
