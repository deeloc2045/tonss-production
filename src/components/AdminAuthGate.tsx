import React, { useState, useEffect } from 'react';
import { Lock, Loader2, ShieldAlert, KeyRound } from 'lucide-react';
import { supabase } from '../lib/supabase';

interface AdminAuthGateProps {
  onAuthenticated: () => void;
}

export const AdminAuthGate: React.FC<AdminAuthGateProps> = ({ onAuthenticated }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState(''); // Honeypot
  const [totpCode, setTotpCode] = useState('');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [blockedSeconds, setBlockedSeconds] = useState<number>(0);

  useEffect(() => {
    if (blockedSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setBlockedSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [blockedSeconds]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockedSeconds > 0) return;

    setIsLoading(true);
    setError('');

    try {
      const payload: Record<string, string> = {
        email: email.trim(),
        password,
        website_url: websiteUrl,
      };
      if (requiresMfa && totpCode.trim()) {
        payload.totpCode = totpCode.trim();
      }

      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (data.blocked) {
        setBlockedSeconds(Number(data.retryAfterSeconds) || 900);
        setError(data.error || 'Accès temporairement bloqué (15 minutes).');
        return;
      }

      if (data.requiresMfa) {
        setRequiresMfa(true);
        setError('');
        return;
      }

      if (!res.ok || !data.success || !data.session) {
        const remaining =
          typeof data.remainingAttempts === 'number'
            ? ` (${data.remainingAttempts} tentative(s) restante(s))`
            : '';
        setError((data.error || 'Identifiants invalides.') + remaining);
        return;
      }

      await supabase.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      });

      onAuthenticated();
    } catch {
      setError('Impossible de vérifier les identifiants.');
    } finally {
      setIsLoading(false);
    }
  };

  const formatCountdown = (seconds: number): string => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-[#0c0c0c] text-slate-100 flex items-center justify-center p-4 font-['Poppins',sans-serif]">
      <div className="w-full max-w-md rounded-xl bg-[#141414] border border-white/10 p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-lg bg-[#FFD700]/10 border border-[#FFD700]/30 flex items-center justify-center text-[#FFD700]">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-white uppercase tracking-wider font-['Montserrat']">
              Authentification Requise
            </h1>
            <p className="text-[11px] text-slate-400">
              Accès restreint — Session chiffrée
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" autoComplete="off">
          {/* Champ piège (Honeypot) invisible pour bloquer les robots */}
          <div style={{ display: 'none' }} aria-hidden="true">
            <label htmlFor="website_url">Website URL</label>
            <input
              id="website_url"
              name="website_url"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-300 uppercase tracking-widest mb-1.5">
              Identifiant
            </label>
            <input
              type="email"
              required
              disabled={blockedSeconds > 0 || requiresMfa}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="identifiant@domaine.com"
              className="w-full px-4 py-3 rounded-lg bg-white/5 border border-white/10 focus:border-[#FFD700] text-white text-sm focus:outline-none disabled:opacity-50"
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-300 uppercase tracking-widest mb-1.5">
              Mot de passe
            </label>
            <input
              type="password"
              required
              disabled={blockedSeconds > 0 || requiresMfa}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-4 py-3 rounded-lg bg-white/5 border border-white/10 focus:border-[#FFD700] text-white text-sm focus:outline-none disabled:opacity-50"
            />
          </div>

          {requiresMfa && (
            <div>
              <label className="flex items-center gap-1.5 text-[10px] font-bold text-[#FFD700] uppercase tracking-widest mb-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                Code 2FA (Authentificateur)
              </label>
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                autoFocus
                disabled={blockedSeconds > 0}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full px-4 py-3 rounded-lg bg-white/5 border border-[#FFD700]/40 focus:border-[#FFD700] text-white text-center font-mono text-lg tracking-[0.4em] focus:outline-none"
              />
            </div>
          )}

          {blockedSeconds > 0 && (
            <div className="p-3 rounded-lg bg-red-950/80 border border-red-500/50 text-red-200 text-xs flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 text-red-400" />
              <span>
                Accès bloqué par sécurité. Réessayez dans{' '}
                <strong className="font-mono">{formatCountdown(blockedSeconds)}</strong>.
              </span>
            </div>
          )}

          {error && blockedSeconds === 0 && (
            <div className="p-3 rounded-lg bg-red-950/70 border border-red-500/40 text-red-300 text-xs text-center">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading || blockedSeconds > 0}
            className="w-full py-3 rounded-lg bg-[#FFD700] hover:bg-yellow-400 disabled:opacity-40 disabled:cursor-not-allowed text-[#121212] font-black text-xs uppercase tracking-widest transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
            {requiresMfa ? 'Vérifier le code 2FA' : 'Valider'}
          </button>
        </form>
      </div>
    </div>
  );
};
