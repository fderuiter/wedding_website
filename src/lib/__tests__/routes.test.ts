import { isProtectedRoute, getNavLinks } from '../routes';

describe('routes', () => {
  describe('getNavLinks', () => {
    it('includes the public Guest Portal (/guest) and Travel & Stay (/things-to-do) navigation links for public and admin roles', () => {
      const publicLinks = getNavLinks('public');
      expect(publicLinks).toContainEqual({ href: '/guest', label: 'Guest Portal' });
      expect(publicLinks).toContainEqual({ href: '/things-to-do', label: 'Travel & Stay' });

      const adminLinks = getNavLinks('admin');
      expect(adminLinks).toContainEqual({ href: '/guest', label: 'Guest Portal' });
      expect(adminLinks).toContainEqual({ href: '/things-to-do', label: 'Travel & Stay' });

      expect(isProtectedRoute('/guest', 'GET')).toBe(false);
      expect(isProtectedRoute('/things-to-do', 'GET')).toBe(false);
    });

    it('omits /archive, /admin/login, /admin/setup, and /photos/slideshow from public and admin header navigation while preserving route protection', () => {
      const publicHrefs = getNavLinks('public').map((link) => link.href);
      expect(publicHrefs).not.toContain('/archive');
      expect(publicHrefs).not.toContain('/admin/login');
      expect(publicHrefs).not.toContain('/admin/setup');
      expect(publicHrefs).not.toContain('/photos/slideshow');

      const adminHrefs = getNavLinks('admin').map((link) => link.href);
      expect(adminHrefs).not.toContain('/archive');
      expect(adminHrefs).not.toContain('/admin/login');
      expect(adminHrefs).not.toContain('/admin/setup');
      expect(adminHrefs).toContain('/admin/dashboard');

      expect(isProtectedRoute('/archive', 'GET')).toBe(false);
      expect(isProtectedRoute('/admin/login', 'GET')).toBe(false);
      expect(isProtectedRoute('/admin/setup', 'GET')).toBe(true);
      expect(isProtectedRoute('/admin/setup/', 'GET')).toBe(true);
      expect(isProtectedRoute('/admin/dashboard/registry', 'GET')).toBe(true);
    });

    it('includes /heart (Heart 3D) when interactive3D is enabled and omits it when interactive3D is disabled', () => {
      expect(getNavLinks('public')).toContainEqual({ href: '/heart', label: 'Heart 3D' });
      expect(getNavLinks('admin', { interactive3D: true })).toContainEqual({
        href: '/heart',
        label: 'Heart 3D',
      });

      const disabledPublicHrefs = getNavLinks('public', { interactive3D: false }).map((l) => l.href);
      const disabledAdminHrefs = getNavLinks('admin', { interactive3D: false }).map((l) => l.href);
      expect(disabledPublicHrefs).not.toContain('/heart');
      expect(disabledAdminHrefs).not.toContain('/heart');
      expect(isProtectedRoute('/heart', 'GET')).toBe(false);
    });

    it('derives the /heart nav label from scene3dAsset and falls back to Heart 3D for unknown assets', () => {
      expect(getNavLinks('public', { interactive3D: true }, 'floral-crest')).toContainEqual({
        href: '/heart',
        label: 'Floral Crest 3D',
      });
      expect(getNavLinks('public', { interactive3D: true }, 'interlocked-rings')).toContainEqual({
        href: '/heart',
        label: 'Rings 3D',
      });
      expect(getNavLinks('public', { interactive3D: true }, 'monogram-medallion')).toContainEqual({
        href: '/heart',
        label: 'Monogram 3D',
      });
      expect(getNavLinks('public', { interactive3D: true }, 'champagne-flutes')).toContainEqual({
        href: '/heart',
        label: 'Flutes 3D',
      });
      expect(getNavLinks('public', { interactive3D: true }, 'unknown-asset')).toContainEqual({
        href: '/heart',
        label: 'Heart 3D',
      });
      expect(getNavLinks('public', { interactive3D: true }, null)).toContainEqual({
        href: '/heart',
        label: 'Heart 3D',
      });
    });
  });

  describe('isProtectedRoute', () => {
    it('should test media routes correctly', () => {
      expect(isProtectedRoute('/api/media', 'GET')).toBe(true);
      expect(isProtectedRoute('/api/media/', 'GET')).toBe(true);
      expect(isProtectedRoute('/api/media', 'POST')).toBe(true);
      expect(isProtectedRoute('/api/media/123', 'GET')).toBe(true);
      expect(isProtectedRoute('/api/media/123', 'PUT')).toBe(true);
      expect(isProtectedRoute('/api/media/123', 'DELETE')).toBe(true);
    });

    it('should normalize evaluated request paths with trailing slashes prior to matching', () => {
      // /api/registry/scrape is exact: true, admin route.
      // /api/registry/scrape/ with trailing slash should be recognized as protected.
      expect(isProtectedRoute('/api/registry/scrape/', 'POST')).toBe(true);
      expect(isProtectedRoute('/api/registry/scrape//', 'POST')).toBe(true);
    });

    it('should handle registry items route protections by method correctly', () => {
      expect(isProtectedRoute('/api/registry/items', 'GET')).toBe(false);
      expect(isProtectedRoute('/api/registry/items', 'POST')).toBe(true);
      expect(isProtectedRoute('/api/registry/items', 'PUT')).toBe(true);
      expect(isProtectedRoute('/api/registry/items', 'DELETE')).toBe(true);
    });

    it('should correctly handle trailing slashes on prefix-based protected routes', () => {
      // /admin/dashboard is exact: false, admin route.
      expect(isProtectedRoute('/admin/dashboard/', 'GET')).toBe(true);
      expect(isProtectedRoute('/admin/dashboard//', 'GET')).toBe(true);
    });

    it('should maintain route selection specificity based on path complexity after normalization', () => {
      // /api/admin/login is exact: true, public route.
      // /api/admin is exact: false, admin route.
      // A request to /api/admin/login/ has complexity matching /api/admin/login (more specific)
      // and should therefore NOT be protected (since login is public).
      expect(isProtectedRoute('/api/admin/login/', 'POST')).toBe(false);
      expect(isProtectedRoute('/api/admin/login', 'POST')).toBe(false);

      // A request to any other path under /api/admin should match the prefix route and be protected
      expect(isProtectedRoute('/api/admin/other-action', 'POST')).toBe(true);
      expect(isProtectedRoute('/api/admin/other-action/', 'POST')).toBe(true);
    });

    it('should correctly handle the root path', () => {
      expect(isProtectedRoute('/', 'GET')).toBe(false);
      expect(isProtectedRoute('///', 'GET')).toBe(false);
    });
  });
});

