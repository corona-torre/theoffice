// Todas las llamadas van al BFF proxy (Next.js API routes)
// que a su vez llama al orchestrator con la INTERNAL_API_KEY
// El browser nunca habla directamente con el orchestrator
const API_BASE = '/api/proxy';

export async function fetchApi<T = unknown>(path: string): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`);
    if (res.status === 401) {
        window.location.href = '/login';
        throw new Error('Session expired');
    }
    if (!res.ok) throw new Error(`API Error: ${res.status}`);
    return res.json();
}

export async function postApi<T = unknown>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (res.status === 401) {
        window.location.href = '/login';
        throw new Error('Session expired');
    }
    if (!res.ok) throw new Error(`API Error: ${res.status}`);
    return res.json();
}
