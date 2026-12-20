'use client';

import { m } from 'framer-motion';
import { MotionProvider } from '@/components/ui/MotionProvider';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { Icon } from '@/components/ui/Icon';
import { hasSiblingShowcasePortals, resolveShowcasePath } from '@/lib/basePath';

const features = [
  { icon: '📅', label: 'Multi-event RSVPs & guest portal' },
  { icon: '🪑', label: 'Interactive seating charts' },
  { icon: '📸', label: 'Guest photo uploads & moderation' },
  { icon: '📣', label: 'Scheduled email & SMS broadcasts' },
  { icon: '✨', label: 'Interactive 3D scenes & theme presets' },
  { icon: '🎁', label: 'Customizable gift registry' },
  { icon: '♿', label: 'WCAG 2.2 AA accessibility' },
  { icon: '🧩', label: 'AGPL-licensed open-source code' },
];

const techStack = [
  { name: 'Next.js (App Router)', type: 'Framework' },
  { name: 'TypeScript & React', type: 'Language' },
  { name: 'Tailwind CSS', type: 'Styling' },
  { name: 'React Three Fiber, Drei & Rapier', type: '3D & Physics' },
  { name: 'TanStack Query & Zod', type: 'State & Validation' },
  { name: 'Node.js API Routes', type: 'Backend' },
  { name: 'Prisma & PostgreSQL', type: 'Data Layer' },
];

const SHOWCASE_ACTION_CLASS =
  'inline-flex items-center gap-1.5 min-h-[32px] min-w-[32px] px-4 py-2 rounded-lg text-sm font-semibold border border-slate-300 dark:border-slate-600 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100';

const INLINE_EXTERNAL_LINK_CLASS =
  'underline font-medium text-slate-900 dark:text-slate-100 hover:text-slate-700 dark:hover:text-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100 rounded-xs';

const sectionVariants = {
  hidden: { opacity: 0, y: 40 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.7 } },
};

/**
 * @page ProjectInfo
 * @description A page that provides detailed information about the wedding website project itself.
 *
 * This component serves as a portfolio piece, outlining the project's key features,
 * the technology stack used, an overview of the architecture, and information on
 * deployment and contributing to the open-source project.
 *
 * @returns {JSX.Element} The rendered project information page.
 */
const ProjectInfo = () => {
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const showShowcaseLinks = hasSiblingShowcasePortals();
  const docsHref = resolveShowcasePath('/');
  const apiHref = resolveShowcasePath('/api/');
  const storybookHref = resolveShowcasePath('/storybook/');

  return (
    <MotionProvider>
      <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-foreground)] selection:bg-primary selection:text-[var(--color-text-on-primary)] dark:selection:bg-primary pb-24">
        {/* Hero Section */}
        <m.div
          className="max-w-3xl mx-auto text-center py-20 px-4"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={sectionVariants}
        >
          <h1 className="text-5xl font-extrabold mb-4 bg-gradient-to-r from-primary to-secondary text-transparent bg-clip-text">About This Project</h1>
          <p className="text-lg text-gray-700 dark:text-gray-300 mb-6">
            An open-source, self-hosted wedding website and event platform built for couples and developers. It combines multi-event RSVPs, a customizable gift registry, interactive seating charts, photo moderation, and scheduled guest broadcasts.
          </p>
          <AccessibleExternalLink
            href="https://github.com/fderuiter/wedding_website"
            className="inline-flex items-center gap-2 min-h-[32px] min-w-[32px] px-6 py-2 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-semibold shadow-lg hover:scale-105 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-slate-900 dark:focus-visible:ring-slate-100"
          >
            <svg aria-hidden="true" className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20"><path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" /><path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" /></svg>
            View on GitHub
          </AccessibleExternalLink>

          {isDemoMode && showShowcaseLinks && (
            <nav
              aria-label="Project showcase navigation"
              data-testid="project-info-showcase-links"
              className="mt-8 p-4 rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/80 flex flex-wrap items-center justify-center gap-3"
            >
              <a
                href={docsHref}
                data-testid="project-info-link-docs"
                data-static-demo-bypass="true"
                className={SHOWCASE_ACTION_CLASS}
              >
                <Icon name="ArrowLeft" className="w-4 h-4" />
                <span>Documentation Portal</span>
              </a>
              <a
                href={apiHref}
                data-testid="project-info-link-api"
                data-static-demo-bypass="true"
                className={SHOWCASE_ACTION_CLASS}
              >
                <Icon name="Globe" className="w-4 h-4" />
                <span>API Explorer</span>
              </a>
              <AccessibleExternalLink
                href={storybookHref}
                data-testid="project-info-link-storybook"
                data-static-demo-bypass="true"
                showIcon
                iconClassName="w-4 h-4 ml-0.5"
                className={SHOWCASE_ACTION_CLASS}
              >
                <span>Storybook</span>
              </AccessibleExternalLink>
            </nav>
          )}
        </m.div>

        {/* Features & Tech Stack */}
        <m.div
          className="max-w-5xl mx-auto grid md:grid-cols-2 gap-10 px-4"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={sectionVariants}
          custom={1}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-6 sm:p-10 min-w-0 flex flex-col items-center border border-primary dark:border-gray-700">
            <h2 className="text-2xl font-bold mb-6 text-gray-900 dark:text-gray-100 tracking-tight">Key Features</h2>
            <ul className="space-y-4 w-full">
              {features.map(f => (
                <li key={f.label} className="flex items-start text-base sm:text-lg text-gray-700 dark:text-gray-300">
                  <span aria-hidden="true" className="mr-3 text-2xl shrink-0">{f.icon}</span>
                  <span className="min-w-0 break-words">{f.label}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-6 sm:p-10 min-w-0 flex flex-col items-center border border-secondary dark:border-gray-700">
            <h2 className="text-2xl font-bold mb-6 text-gray-900 dark:text-gray-100 tracking-tight">Technology Stack</h2>
            <ul className="space-y-4 w-full">
              {techStack.map(t => (
                <li key={t.name} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-base sm:text-lg text-gray-700 dark:text-gray-300">
                  <span className="font-semibold text-gray-800 dark:text-gray-200 w-full max-w-44">{t.type}:</span>
                  <span className="min-w-0 break-words">{t.name}</span>
                </li>
              ))}
            </ul>
          </div>
        </m.div>

        {/* Architecture & Structure */}
        <m.div
          className="max-w-4xl mx-auto mt-16 px-4"
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={sectionVariants}
          custom={2}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-6 sm:p-10 min-w-0 border border-gray-200 dark:border-gray-700">
            <h2 className="text-2xl font-bold mb-4 text-gray-900 dark:text-gray-100 tracking-tight">Architecture Overview</h2>
            <ul className="list-disc pl-6 text-gray-700 dark:text-gray-300 space-y-2">
              <li><strong>Guest Portal &amp; Multi-Event RSVPs:</strong> Household invitation codes, per-event RSVP tracking, dietary notes, and postal address intake.</li>
              <li><strong>Gift Registry &amp; Group Gifting:</strong> Browse, search, and filter physical gifts or cash funds with URL metadata scraping and administrative controls.</li>
              <li><strong>Interactive Seating Charts:</strong> Floorplan layout editor with table capacity tracking, household assignments, and guest table lookup.</li>
              <li><strong>Photo Uploads &amp; Moderation:</strong> Mobile-friendly guest photo gallery with HEIC/HEIF transcoding, local or S3/R2 storage, and admin moderation queues.</li>
              <li><strong>Scheduled Broadcasts:</strong> Cohort-filtered email and SMS announcements via SMTP, Resend, SendGrid, and Twilio adapters.</li>
              <li><strong>3D Scenes &amp; Theme Presets:</strong> Interactive React Three Fiber and Rapier 3D keepsake scenes with 2D fallbacks, 5 theme presets, light/dark modes, and automated WCAG 2.2 AA audits.</li>
              <li><strong>API &amp; Data Layer:</strong> Next.js App Router Route Handlers backed by Prisma and portable PostgreSQL (compatible with local PostgreSQL, Neon, Supabase, RDS, etc.).</li>
              <li><strong>Open Source:</strong> Distributed under the GNU AGPLv3 license.</li>
            </ul>
          </div>
        </m.div>

        {/* Deployment & Contribution */}
        <div className="max-w-4xl mx-auto mt-12 px-4 grid md:grid-cols-2 gap-8">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-6 sm:p-8 min-w-0 flex flex-col border border-gray-200 dark:border-gray-700">
            <h2 className="text-xl font-bold mb-3 text-gray-900 dark:text-gray-100">Deployment</h2>
            <ul className="list-disc pl-6 text-gray-700 dark:text-gray-300 space-y-2">
              <li>Deploy on Docker / VPS, <AccessibleExternalLink href="https://cloud.google.com/run" className={INLINE_EXTERNAL_LINK_CLASS}>Google Cloud Run</AccessibleExternalLink>, <AccessibleExternalLink href="https://vercel.com/" className={INLINE_EXTERNAL_LINK_CLASS}>Vercel</AccessibleExternalLink>, or Railway &amp; Render.</li>
              <li>Run <code>npm ci</code> and <code>npm run dev</code> to start locally.</li>
              <li>Configure environment variables via <code>.env.example</code>.</li>
              <li>See <AccessibleExternalLink href="https://github.com/fderuiter/wedding_website#readme" className={INLINE_EXTERNAL_LINK_CLASS}>README</AccessibleExternalLink> for full setup instructions.</li>
            </ul>
          </div>
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-6 sm:p-8 min-w-0 flex flex-col border border-gray-200 dark:border-gray-700">
            <h2 className="text-xl font-bold mb-3 text-gray-900 dark:text-gray-100">Contributing</h2>
            <ul className="list-disc pl-6 text-gray-700 dark:text-gray-300 space-y-2">
              <li>The project is open source and available on GitHub.</li>
              <li>See <AccessibleExternalLink href="https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md" className={INLINE_EXTERNAL_LINK_CLASS}>CONTRIBUTING.md</AccessibleExternalLink> for guidelines.</li>
              <li>Report issues or submit improvements through pull requests.</li>
            </ul>
          </div>
        </div>

        <div className="text-center text-gray-600 dark:text-gray-300 mt-16 text-sm">
          Made with <span aria-hidden="true" className="text-rose-700 dark:text-rose-400">♥</span> &bull; Open Source on <AccessibleExternalLink className={INLINE_EXTERNAL_LINK_CLASS} href="https://github.com/fderuiter/wedding_website">GitHub</AccessibleExternalLink>
        </div>
      </div>
    </MotionProvider>
  );
};

export default ProjectInfo;
