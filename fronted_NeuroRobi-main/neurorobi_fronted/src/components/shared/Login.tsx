import React, { useState } from 'react';
import axios from 'axios';
import { useAuth } from '../../context/AuthContext';
import { Logo } from '../brand/Logo';
import { User, Lock, Eye, EyeOff, AlertCircle, ArrowRight } from 'lucide-react';

interface LoginProps {
  onSuccess: () => void;
}

export const Login: React.FC<LoginProps> = ({ onSuccess }) => {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [shouldShake, setShouldShake] = useState(false);
  const [mode, setMode] = useState<'login' | 'forgot' | 'reset'>(() => new URLSearchParams(window.location.search).has('reset') ? 'reset' : 'login');
  const [resetToken] = useState(() => new URLSearchParams(window.location.search).get('reset') || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage('');
    setIsLoading(true);

    try {
      if (mode === 'forgot') {
        const { data } = await axios.post(`${import.meta.env.VITE_API_URL}/api/auth/forgot-password`, { email });
        setSuccessMessage(data.message || 'Si el correo corresponde a una cuenta activa, enviaremos un enlace de recuperacion.');
        setIsLoading(false);
        return;
      }
      if (mode === 'reset') {
        if (newPassword !== confirmPassword) throw new Error('Las contrasenas no coinciden.');
        const { data } = await axios.post(`${import.meta.env.VITE_API_URL}/api/auth/reset-password`, { token: resetToken, password: newPassword });
        setSuccessMessage(data.message || 'Contrasena actualizada. Ya puedes iniciar sesion.');
        setPassword(''); setNewPassword(''); setConfirmPassword(''); setMode('login');
        window.history.replaceState({}, '', window.location.pathname);
        setIsLoading(false);
        return;
      }
      const success = await login(email, password);
      setIsLoading(false);
      
      if (success) {
        onSuccess();
      } else {
        setError('Las credenciales ingresadas son incorrectas o no están autorizadas.');
        setShouldShake(true);
        setTimeout(() => setShouldShake(false), 600);
      }
    } catch (error) {
      setIsLoading(false);
      const serverMessage = error instanceof Error && !axios.isAxiosError(error)
        ? error.message
        : axios.isAxiosError(error) && typeof error.response?.data?.error === 'string'
        ? error.response.data.error
        : null;
      setError(serverMessage || 'No se pudo conectar con el servidor. Revisa la conexión e inténtalo de nuevo.');
      setShouldShake(true);
      setTimeout(() => setShouldShake(false), 600);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900 overflow-auto font-sans p-4">
      {/* Background glowing mesh colors */}
      <div className="absolute inset-0">
        <div className="absolute top-[-10%] left-[-10%] h-[60%] w-[60%] rounded-full bg-teal-600/20 blur-[130px] animate-pulse duration-[10s]" />
        <div className="absolute bottom-[-10%] right-[-10%] h-[60%] w-[60%] rounded-full bg-indigo-600/20 blur-[130px] animate-pulse duration-[8s]" />
        <div className="absolute top-[30%] right-[20%] h-[40%] w-[40%] rounded-full bg-rose-600/10 blur-[120px] animate-pulse duration-[12s]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0f172a_1px,transparent_1px),linear-gradient(to_bottom,#0f172a_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_50%,#000_70%,transparent_100%)] opacity-35" />
      </div>

      {/* Main card wrapper */}
      <div
        className={`relative w-full max-w-2xl z-10 transition-all duration-500 ${
          shouldShake ? 'animate-bounce' : ''
        }`}
        style={{
          animationIterationCount: shouldShake ? '2' : 'unset',
          animationDuration: shouldShake ? '0.2s' : 'unset'
        }}
      >
        {/* Glassmorphic Container Card */}
        <div className="bg-slate-900/60 backdrop-blur-2xl border border-white/10 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/40">
          
          {/* Logo Header */}
          <div className="flex flex-col items-center mb-6 sm:mb-8">
            <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 shadow-lg mb-4 hover:scale-105 transition-transform duration-500">
              <Logo size={64} showText={false} />
            </div>
            
            <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight text-center">
              Acceso Clínico Neurorobi
            </h2>
            <p className="text-slate-400 text-xs font-semibold mt-1 text-center">
              Plataforma IoT — Centro de Psicología · Acción Social Cuenca
            </p>
          </div>

          {/* Error Message */}
          {error && (
            <div className="bg-rose-500/15 border border-rose-500/25 rounded-2xl p-4 flex items-start gap-3 text-rose-200 text-xs font-bold leading-relaxed mb-6">
              <AlertCircle size={16} className="shrink-0 text-rose-400 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

              {successMessage && <p role="status" className="mb-5 rounded-xl border border-emerald-400/20 bg-emerald-500/10 p-3 text-xs font-semibold text-emerald-200">{successMessage}</p>}
              <form onSubmit={handleSubmit} className="space-y-4 mt-4 animate-in fade-in slide-in-from-top-2 duration-300">

                {/* Email input field */}
                {mode !== 'reset' && <div className="space-y-1.5">
                  <label htmlFor="email" className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Correo electrónico
                  </label>
                  <div className="relative group">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500 group-focus-within:text-teal-400 transition-colors">
                      <User size={16} />
                    </div>
                    <input
                      id="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@neurorobi.local"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                      className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950/65 border border-white/5 text-white placeholder-slate-500 text-sm focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20 focus:outline-none transition-all duration-300 shadow-inner"
                    />
                  </div>
                </div>}

                {/* Password input field */}
                {mode === 'login' && <div className="space-y-1.5">
                  <label htmlFor="password" className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Contraseña
                  </label>
                  <div className="relative group">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500 group-focus-within:text-teal-400 transition-colors">
                      <Lock size={16} />
                    </div>
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      required
                      className="w-full pl-10 pr-10 py-3 rounded-xl bg-slate-950/65 border border-white/5 text-white placeholder-slate-500 text-sm focus:border-teal-500/50 focus:ring-2 focus:ring-teal-500/20 focus:outline-none transition-all duration-300 shadow-inner"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-500 hover:text-slate-300 transition-colors"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>}
                {mode === 'reset' && <>
                  <label className="block text-xs font-bold text-slate-300">Nueva contrasena<input required minLength={12} maxLength={128} type="password" autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950/65 p-3 text-sm text-white" /></label>
                  <label className="block text-xs font-bold text-slate-300">Confirma la contrasena<input required minLength={12} maxLength={128} type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950/65 p-3 text-sm text-white" /></label>
                </>}

                {/* Login button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="relative w-full py-3.5 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-teal-500 to-indigo-500 hover:from-teal-400 hover:to-indigo-400 shadow-lg shadow-teal-500/10 active:scale-[0.98] transition-all duration-300 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
                >
                  {isLoading ? (
                    <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <span>{mode === 'login' ? 'Ingresar al Sistema' : mode === 'forgot' ? 'Enviar enlace de recuperacion' : 'Guardar contrasena nueva'}</span>
                      <ArrowRight size={16} />
                    </>
                  )}
                </button>
                {mode === 'login' && <button type="button" onClick={() => { setError(null); setSuccessMessage(''); setMode('forgot'); }} className="w-full py-2 text-xs font-semibold text-teal-300 hover:text-teal-200">¿Olvidaste tu contrasena?</button>}
                {mode !== 'login' && <button type="button" onClick={() => { setError(null); setSuccessMessage(''); setMode('login'); window.history.replaceState({}, '', window.location.pathname); }} className="w-full py-2 text-xs font-semibold text-slate-300 hover:text-white">Volver a iniciar sesion</button>}
              </form>
        </div>
      </div>
    </div>
  );
};
