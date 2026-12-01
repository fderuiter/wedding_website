import { ApiClient } from '@/lib/apiClient';
import { withBasePath } from '@/lib/basePath';


function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

export const apiClient = new ApiClient({
  onUnauthorized: () => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('isAdminLoggedIn');
      window.dispatchEvent(new Event('storage'));
      const loginPath = normalizePathname(withBasePath('/admin/login'));
      const currentPath = normalizePathname(window.location?.pathname || '');
      if (currentPath === loginPath || currentPath === '/admin/login') {
        return;
      }
      window.location.assign(new URL(withBasePath('/admin/login'), window.location.origin).href);
    }
  }
});
