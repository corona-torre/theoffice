'use client';

import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
    const router = useRouter();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);

        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });

            if (res.ok) {
                router.push('/');
                router.refresh();
            } else {
                const data = await res.json();
                setError(data.error || 'Acceso denegado');
            }
        } catch {
            setError('Error de conexión');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="login-page">
            <div className="login-grid-bg" />
            <div className="login-scanlines" />

            <div className="login-card">
                <div className="login-logo">
                    <span className="login-logo-icon">🏢</span>
                    <h1 className="login-title">TheOffice</h1>
                    <p className="login-subtitle">COE Access Portal</p>
                </div>

                <form onSubmit={handleSubmit} className="login-form">
                    <div className="login-field">
                        <label>▸ USERNAME</label>
                        <input
                            type="text"
                            value={username}
                            onChange={e => setUsername(e.target.value)}
                            placeholder="identificador"
                            autoComplete="username"
                            disabled={loading}
                            required
                        />
                    </div>

                    <div className="login-field">
                        <label>▸ PASSWORD</label>
                        <input
                            type="password"
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder="••••••••"
                            autoComplete="current-password"
                            disabled={loading}
                            required
                        />
                    </div>

                    {error && (
                        <div className="login-error">✗ {error}</div>
                    )}

                    <button
                        type="submit"
                        className="login-submit"
                        disabled={loading || !username || !password}
                    >
                        {loading ? '...' : '▶ ENTER THE OFFICE'}
                    </button>
                </form>

                <div style={{ textAlign: 'center', marginTop: 20, fontSize: 9, color: 'var(--text-muted)', letterSpacing: 1 }}>
                    ⚡ SECURED · THEOFFICE AUTH
                </div>
            </div>
        </div>
    );
}
