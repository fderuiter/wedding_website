'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { m, Variants } from 'framer-motion';
import { MotionProvider } from '@/components/ui/MotionProvider';
// eslint-disable-next-line no-restricted-imports
import { apiClient } from '@/features/admin/apiClient';
import { ApiError } from '@/lib/apiClient';

const fadeUp: Variants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.6,
      ease: [0.22, 1, 0.36, 1] // Custom cubic-bezier for smoother feel
    }
  }
};

/**
 * @page LoginPage
 * @description The login page for administrators.
 *
 * This client component provides a form for an administrator to enter a password.
 * On submission, it sends the password to the `/api/admin/login` endpoint.
 * If the login is successful, the user is redirected to the admin dashboard.
 * Otherwise, an error message is displayed.
 *
 * @returns {JSX.Element} The rendered login page.
 */
export default function LoginPage() {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [failureCount, setFailureCount] = useState(0);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);

  useEffect(() => {
    if (failureCount === 0 || loading) {
      return;
    }
    const target =
      passwordInputRef.current ??
      (typeof document !== 'undefined'
        ? (document.getElementById('password') as HTMLInputElement | null)
        : null);
    target?.focus();
  }, [failureCount, loading]);

  const handleLogin = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const loginResult = await apiClient.post<{ success?: boolean; requiresSetup?: boolean }>(
        '/api/admin/login',
        { password },
        { skipAuthRedirect: true }
      );
      localStorage.setItem('isAdminLoggedIn', 'true');
      window.dispatchEvent(new Event('storage'));
      router.push(loginResult?.requiresSetup === true ? '/admin/setup' : '/admin/dashboard');
    } catch (err: unknown) {
      setFailureCount((count) => count + 1);
      if (err instanceof ApiError) {
        setError(err.message || 'Login failed.');
      } else {
        setError('Network error.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDemoAdminLogin = () => {
    if (!demo?.isDemoMode) {
      return;
    }
    setError('');
    try {
      localStorage.setItem('isAdminLoggedIn', 'true');
      window.dispatchEvent(new Event('storage'));
    } catch {
      // Ignore storage access errors in restricted browser environments
    }
    demo.setPersona('admin', { navigateTo: '/admin/dashboard' });
  };

  const passwordDescribedBy =
    [error ? 'login-error' : null, isDemoMode ? 'demo-password-hint' : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <MotionProvider>
      <div
        className={`min-h-screen flex items-center justify-center bg-[var(--color-background)] px-4 text-[var(--color-foreground)] ${
          isDemoMode ? 'pt-6 pb-44' : 'py-12'
        }`}
      >
        <m.div
          initial="hidden"
          animate="visible"
          variants={fadeUp}
          className="w-full max-w-md"
        >
          <Link
            href="/"
            className={`inline-flex items-center text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-primary transition group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 rounded-md px-2 py-1 ${
              isDemoMode ? 'mb-4' : 'mb-8'
            }`}
          >
            <Icon name="ArrowLeft" size={16} className="mr-2 transition-transform group-hover:-translate-x-1" />
            Back to home
          </Link>

          <div
            className={`bg-white dark:bg-gray-800 rounded-3xl shadow-2xl flex flex-col border border-gray-100 dark:border-gray-700 relative overflow-hidden ${
              isDemoMode ? 'p-6 sm:p-7 gap-4' : 'p-8 sm:p-10 gap-6'
            }`}
          >
            {/* Subtle accent line at the top */}
            <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-primary to-secondary" />

            <div className="text-center space-y-1.5">
              <h1 className="text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-primary to-secondary dark:from-primary-light dark:to-secondary-light tracking-tight py-1">
                Admin Login
              </h1>
              <p className="text-gray-500 dark:text-gray-400 text-sm">
                Enter your password to access the dashboard.
              </p>
            </div>

            {isDemoMode && (
              <>
                <div
                  data-testid="demo-admin-login-callout"
                  className="rounded-2xl bg-primary/5 dark:bg-primary/15 border border-primary/20 dark:border-primary/30 p-4 flex flex-col gap-3"
                >
                  <p className="text-sm text-gray-700 dark:text-gray-200 leading-relaxed text-center">
                    Interactive Demo Mode — no password required to explore the dashboard.
                  </p>
                  <button
                    type="button"
                    onClick={handleDemoAdminLogin}
                    disabled={loading}
                    data-testid="demo-continue-admin-button"
                    className="w-full bg-primary bg-gradient-to-r from-primary to-secondary text-white px-5 py-3 rounded-2xl font-bold text-base shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-75 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>Continue as Couple Admin</span>
                    <Icon name="ArrowRight" size={18} />
                  </button>
                </div>

                <div aria-hidden="true" className="relative flex items-center">
                  <div className="flex-grow border-t border-gray-200 dark:border-gray-700" />
                  <span className="flex-shrink mx-3 text-xs font-medium text-gray-600 dark:text-gray-300">
                    or test password login
                  </span>
                  <div className="flex-grow border-t border-gray-200 dark:border-gray-700" />
                </div>
              </>
            )}

            <form
              onSubmit={handleLogin}
              className={`flex flex-col ${isDemoMode ? 'gap-4' : 'gap-6'}`}
            >
              {error && (
                <m.p
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  id="login-error"
                  role="alert"
                  className="text-red-700 dark:text-red-200 text-sm font-medium bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800/50 p-3 rounded-xl text-center"
                >
                  {error}
                </m.p>
              )}

              <div className="flex flex-col gap-1.5">
                <label htmlFor="password" className="block text-gray-700 dark:text-gray-300 font-semibold text-sm ml-1">
                  Password
                </label>
                <div className="relative group">
                  <input
                    ref={passwordInputRef}
                    type={showPassword ? 'text' : 'password'}
                    id="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={`border ${error ? 'border-red-500 dark:border-red-400 ring-2 ring-red-500/20 focus:ring-red-600 dark:focus:ring-red-400 focus-visible:ring-red-600 dark:focus-visible:ring-red-400' : 'border-gray-200 dark:border-gray-400 focus:ring-primary focus-visible:ring-primary'} ${isDemoMode ? 'px-4 py-3' : 'p-4'} rounded-2xl w-full focus:ring-2 focus-visible:ring-2 focus:outline-none focus-visible:outline-none focus:ring-offset-2 focus-visible:ring-offset-2 bg-gray-50/50 dark:bg-gray-700/50 text-lg text-gray-800 dark:text-gray-100 pr-12 transition-all hover:bg-gray-100 dark:hover:bg-gray-700`}
                    required
                    autoComplete="current-password"
                    placeholder="••••••••"
                    aria-invalid={error ? 'true' : undefined}
                    aria-describedby={passwordDescribedBy}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-text hover:text-primary dark:text-gray-400 dark:hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-full p-1"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <Icon name="EyeOff" size={22} /> : <Icon name="Eye" size={22} />}
                  </button>
                </div>
                {isDemoMode && (
                  <p id="demo-password-hint" className="text-xs text-gray-600 dark:text-gray-300 ml-1">
                    Any password works in demo mode.
                  </p>
                )}
              </div>

              <button
                type="submit"
                className={
                  isDemoMode
                    ? 'w-full bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-500 text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-600 px-6 py-3 rounded-2xl font-semibold text-base transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-center overflow-hidden relative cursor-pointer'
                    : 'w-full bg-primary bg-gradient-to-r from-primary to-secondary text-white px-6 py-4 rounded-2xl font-bold text-lg shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-center overflow-hidden relative'
                }
                disabled={loading}
                aria-busy={loading}
              >
                <span className={loading ? 'opacity-0' : 'opacity-100'}>Login</span>
                {loading && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Icon name="Loader2" className="animate-spin h-6 w-6" aria-hidden="true" />
                  </div>
                )}
              </button>
            </form>
          </div>
        </m.div>
      </div>
    </MotionProvider>
  );
}
