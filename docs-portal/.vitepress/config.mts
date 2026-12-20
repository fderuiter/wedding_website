import { fileURLToPath } from 'node:url';
import { defineConfig, type HeadConfig, type TransformContext } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';
import { ARCHITECTURAL_DOCS } from '../../scripts/check-doc-links';

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));

const SITE_TITLE = 'Wedding Platform — Self-Hosted Wedding Website & Custom Gift Registry';
const SOFTWARE_APPLICATION_NAME = 'Wedding Website & Custom Registry';
const SITE_DESCRIPTION =
  'Open-source, self-hosted wedding website and custom gift registry with 0% fees, multi-event RSVPs, interactive seating charts, and photo moderation built with Next.js and PostgreSQL.';
const DEFAULT_SITE_ORIGIN = 'https://fderuiter.github.io';
const REPO_URL = 'https://github.com/fderuiter/wedding_website';
const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';

export function normalizeBasePath(rawBase?: string): string {
  const normalized = (rawBase ?? '').trim().replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  return normalized ? `/${normalized}/` : '/';
}

function normalizeSiteOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin ?? '').trim();
  if (!trimmed) {
    return '';
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return '';
  }
}

export function resolveSiteOrigin(
  env: Record<string, string | undefined> = process.env
): string {
  const explicitOrigin =
    normalizeSiteOrigin(env.DOCS_SITE_URL) || normalizeSiteOrigin(env.PAGES_ORIGIN);
  if (explicitOrigin) {
    return explicitOrigin;
  }

  const rawRepo = (env.GITHUB_REPOSITORY ?? env.GH_REPO ?? '').trim();
  if (rawRepo.includes('/')) {
    const owner = rawRepo.slice(0, rawRepo.indexOf('/')).trim();
    if (owner) {
      return `https://${owner.toLowerCase()}.github.io`;
    }
  }

  return DEFAULT_SITE_ORIGIN;
}

export function resolveSiteBaseUrl(
  env: Record<string, string | undefined> = process.env
): string {
  const origin = resolveSiteOrigin(env);
  const basePath = normalizeBasePath(env.VITEPRESS_BASE);
  return `${origin}${basePath}`;
}

const STAGED_DEST_TO_SRC = new Map<string, string>(
  ARCHITECTURAL_DOCS.map((doc) => [doc.dest.replace(/\\/g, '/'), doc.src.replace(/\\/g, '/')])
);

export function resolveEditLinkUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const sourcePath = STAGED_DEST_TO_SRC.get(normalized) ?? `docs-portal/${normalized}`;
  return `${REPO_URL}/edit/main/${sourcePath}`;
}

const siteBaseUrl = resolveSiteBaseUrl(process.env);
const socialPreviewUrl = `${siteBaseUrl}docs/assets/social-preview.png`;

export default withMermaid(
  defineConfig({
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    base: normalizeBasePath(process.env.VITEPRESS_BASE),
    sitemap: {
      hostname: siteBaseUrl
    },
    transformPageData(pageData) {
      const normalized = pageData.filePath.replace(/\\/g, '/').replace(/^\/+/, '');
      const sourcePath = STAGED_DEST_TO_SRC.get(normalized) ?? `docs-portal/${normalized}`;
      pageData.frontmatter.editLinkSourcePath = sourcePath;
    },
    transformHead(context: TransformContext): HeadConfig[] {
      const { pageData } = context;
      const normalizedRelPath = pageData.relativePath
        .replace(/\\/g, '/')
        .replace(/(^|\/)index\.md$/, '$1')
        .replace(/\.md$/, '.html');
      const canonicalUrl = `${siteBaseUrl}${normalizedRelPath}`;
      const isHome = pageData.relativePath === 'index.md';
      const pageTitle =
        pageData.title && pageData.title !== SITE_TITLE
          ? `${pageData.title} | ${SITE_TITLE}`
          : SITE_TITLE;
      const pageDescription = pageData.description || context.description || SITE_DESCRIPTION;

      const headTags: HeadConfig[] = [
        ['link', { rel: 'canonical', href: canonicalUrl }],
        ['meta', { property: 'og:type', content: isHome ? 'website' : 'article' }],
        ['meta', { property: 'og:site_name', content: SITE_TITLE }],
        ['meta', { property: 'og:title', content: pageTitle }],
        ['meta', { property: 'og:description', content: pageDescription }],
        ['meta', { property: 'og:url', content: canonicalUrl }],
        ['meta', { property: 'og:image', content: socialPreviewUrl }],
        ['meta', { property: 'og:image:width', content: '1280' }],
        ['meta', { property: 'og:image:height', content: '640' }],
        ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
        ['meta', { name: 'twitter:title', content: pageTitle }],
        ['meta', { name: 'twitter:description', content: pageDescription }],
        ['meta', { name: 'twitter:image', content: socialPreviewUrl }]
      ];

      if (isHome) {
        const rootJsonLd = {
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: SOFTWARE_APPLICATION_NAME,
          applicationCategory: 'WebApplication',
          operatingSystem: 'Web, Docker, Node.js',
          description: pageDescription,
          url: canonicalUrl,
          image: socialPreviewUrl,
          license: LICENSE_URL,
          codeRepository: REPO_URL,
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: 'USD'
          }
        };
        const serializedJsonLd = JSON.stringify(rootJsonLd).replace(/</g, '\\u003c');
        headTags.push(['script', { type: 'application/ld+json' }, serializedJsonLd]);
      }

      return headTags;
    },
    ignoreDeadLinks: [/^\/demo(?:\/|$)/, /^\/storybook(?:\/|$)/],
    markdown: {
      languageAlias: {
        env: 'dotenv',
        caddy: 'nginx',
        cron: 'shellscript'
      },
      config(md) {
        const defaultCodeInline = md.renderer.rules.code_inline!;
        md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
          tokens[idx].attrSet('v-pre', '');
          return defaultCodeInline(tokens, idx, options, env, self);
        };
      }
    },
    themeConfig: {
      siteTitle: 'Wedding Platform',
      nav: [
        { text: 'Live Demo', link: '/demo/', target: '_self' },
        { text: 'Storybook', link: '/storybook/', target: '_blank', rel: 'noopener noreferrer' },
        {
          text: 'Docs',
          items: [
            { text: 'Architecture', link: '/architecture/architecture' },
            { text: 'Deployment', link: '/deployment/deployment' },
            { text: 'Development', link: '/development/developer-setup' },
            { text: 'Features', link: '/features/feature-modules' },
            { text: 'Security', link: '/security/security' },
            { text: 'Guides', link: '/guides/upgrading' }
          ]
        },
        { text: 'API Explorer', link: '/api/' },
        {
          text: 'Star on GitHub',
          link: 'https://github.com/fderuiter/wedding_website',
          target: '_blank',
          rel: 'noopener noreferrer'
        }
      ],
      sidebar: [
        {
          text: 'Architecture',
          collapsed: false,
          items: [
            { text: 'System Architecture', link: '/architecture/architecture' },
            { text: 'Runtime Contract', link: '/architecture/runtime-contract' }
          ]
        },
        {
          text: 'Deployment',
          collapsed: false,
          items: [
            { text: 'Deployment Strategy', link: '/deployment/deployment' },
            { text: 'Deployment Recipes Overview', link: '/deployment/recipes' },
            { text: 'Generic Docker / VPS', link: '/deployment/docker-vps' },
            { text: 'Google Cloud Run', link: '/deployment/gcp-cloud-run' },
            { text: 'Railway & Render', link: '/deployment/railway-render' },
            { text: 'Vercel', link: '/deployment/vercel' }
          ]
        },
        {
          text: 'Development',
          collapsed: false,
          items: [
            { text: 'Project Overview', link: '/development/readme' },
            { text: 'Local Environment Setup', link: '/development/developer-setup' },
            { text: 'Testing Strategy', link: '/development/testing' },
            { text: 'Contribution Guidelines', link: '/development/contributing' },
            { text: 'Agent & Contributor Guidelines', link: '/development/agents' }
          ]
        },
        {
          text: 'Features',
          collapsed: false,
          items: [
            { text: 'Feature Modules', link: '/features/feature-modules' },
            { text: 'Asset Storage', link: '/features/asset-storage' },
            { text: '3D Technical Guide', link: '/features/3d-technical-guide' },
            { text: 'Web Scraper Pipeline', link: '/features/scraper' },
            { text: 'Guest Broadcasts & Messaging', link: '/features/broadcasts' }
          ]
        },
        {
          text: 'Security',
          collapsed: false,
          items: [
            { text: 'Security Policy', link: '/security/security' },
            { text: 'Threat Model', link: '/security/threat-model' }
          ]
        },
        {
          text: 'Guides',
          collapsed: false,
          items: [
            { text: 'Upgrading Guide', link: '/guides/upgrading' },
            { text: 'Versioning Policy', link: '/guides/versioning' },
            { text: 'Changelog', link: '/guides/changelog' }
          ]
        },
        {
          text: 'API Reference',
          collapsed: false,
          items: [
            { text: 'Interactive API Explorer', link: '/api/' }
          ]
        }
      ],
      search: {
        provider: 'local',
        options: {
          miniSearch: {
            searchOptions: {
              combineWith: 'AND',
              fuzzy: 0.2
            }
          }
        }
      },
      editLink: {
        pattern: ({ filePath, frontmatter }) => {
          const sourcePath =
            typeof frontmatter?.editLinkSourcePath === 'string' && frontmatter.editLinkSourcePath
              ? frontmatter.editLinkSourcePath
              : `docs-portal/${filePath}`;
          return `https://github.com/fderuiter/wedding_website/edit/main/${sourcePath}`;
        },
        text: 'Edit this page on GitHub'
      },
      socialLinks: [
        { icon: 'github', link: REPO_URL }
      ],
      footer: {
        message:
          `Released under the <a href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">AGPL-3.0 License</a>. View source on <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>.`,
        copyright: 'Copyright © 2026 Wedding Platform Contributors'
      }
    },
    mermaid: {
      theme: 'default'
    },
    vite: {
      resolve: {
        alias: [
          {
            find: /^@\/features\/(content|wedding-party|attractions|registry)$/,
            replacement: `${srcDir}/features/$1/schemas.ts`
          },
          {
            find: '@',
            replacement: srcDir
          }
        ]
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
        'process.env.STATIC_EXPORT': JSON.stringify('true'),
        'process.env.NEXT_PUBLIC_BASE_PATH': JSON.stringify(''),
        'process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY': JSON.stringify(''),
        'process.env.STRIPE_SECRET_KEY': JSON.stringify(''),
        'process.env.npm_lifecycle_event': JSON.stringify('docs:build')
      },
      optimizeDeps: {
        include: ['mermaid']
      }
    }
  })
);
