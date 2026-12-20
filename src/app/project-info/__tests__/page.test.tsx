import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/components/ThemeProvider';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { DemoProvider } from '@/components/demo/DemoContext';
import { DemoToolbar } from '@/components/demo/DemoToolbar';
import ProjectInfo from '../page';

expect.extend(toHaveNoViolations);

jest.mock('next/navigation', () => ({
  usePathname: () => '/project-info',
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    refresh: jest.fn(),
  }),
}));

// Mock IntersectionObserver for framer-motion's whileInView
beforeAll(() => {
  class MockIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (
    global as unknown as { IntersectionObserver: typeof MockIntersectionObserver }
  ).IntersectionObserver = MockIntersectionObserver;
});

function renderWithDemo(enabled: boolean, withToolbar = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <DemoProvider enabled={enabled}>
            {withToolbar && <DemoToolbar />}
            <main>
              <ProjectInfo />
            </main>
          </DemoProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe('ProjectInfo Page', () => {
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const originalShowcasePortals = process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;

  beforeEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    window.localStorage.clear();
    delete process.env.NEXT_PUBLIC_BASE_PATH;
    delete process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
  });

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
    if (originalShowcasePortals === undefined) {
      delete process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
    } else {
      process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = originalShowcasePortals;
    }
    document.documentElement.classList.remove('dark');
  });

  it('renders the main heading, neutral platform copy, expanded features, architecture summary, shipped stack, supported hosting targets, and npm ci bootstrap', () => {
    const { container } = render(<ProjectInfo />);

    expect(
      screen.getByRole('heading', { level: 1, name: /about this project/i })
    ).toBeInTheDocument();

    expect(
      screen.getByText(/an open-source, self-hosted wedding website and event platform/i)
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/our wedding/i);

    const expectedFeatures = [
      'Multi-event RSVPs & guest portal',
      'Interactive seating charts',
      'Guest photo uploads & moderation',
      'Scheduled email & SMS broadcasts',
      'Interactive 3D scenes & theme presets',
      'Customizable gift registry',
      'WCAG 2.2 AA accessibility',
      'AGPL-licensed open-source code',
    ];
    for (const featureLabel of expectedFeatures) {
      expect(screen.getByText(featureLabel)).toBeInTheDocument();
    }

    expect(screen.getByText(/Guest Portal & Multi-Event RSVPs:/i)).toBeInTheDocument();
    expect(screen.getByText(/Interactive Seating Charts:/i)).toBeInTheDocument();
    expect(screen.getByText(/Photo Uploads & Moderation:/i)).toBeInTheDocument();
    expect(screen.getByText(/Scheduled Broadcasts:/i)).toBeInTheDocument();
    expect(screen.getByText(/3D Scenes & Theme Presets:/i)).toBeInTheDocument();

    expect(container.textContent).not.toContain('Fuse.js');
    expect(container.textContent).not.toContain('Netlify');
    expect(container.textContent).not.toContain('npm install');

    expect(screen.getByText(/TanStack Query & Zod/i)).toBeInTheDocument();
    expect(screen.getByText(/Docker \/ VPS/i)).toBeInTheDocument();
    expect(screen.getByText(/Railway & Render/i)).toBeInTheDocument();
    expect(screen.getByText('npm ci')).toBeInTheDocument();
    expect(screen.queryByTestId('project-info-showcase-links')).not.toBeInTheDocument();
  });

  it('renders all external links with accessible new tab warnings and links CONTRIBUTING.md to root CONTRIBUTING.md', () => {
    render(<ProjectInfo />);

    const externalLinks = [
      {
        name: /view on github \(opens in a new tab\)/i,
        href: 'https://github.com/fderuiter/wedding_website',
      },
      {
        name: /google cloud run \(opens in a new tab\)/i,
        href: 'https://cloud.google.com/run',
      },
      {
        name: /vercel \(opens in a new tab\)/i,
        href: 'https://vercel.com/',
      },
      {
        name: /readme \(opens in a new tab\)/i,
        href: 'https://github.com/fderuiter/wedding_website#readme',
      },
      {
        name: /contributing\.md \(opens in a new tab\)/i,
        href: 'https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md',
      },
      {
        name: /^github \(opens in a new tab\)$/i,
        href: 'https://github.com/fderuiter/wedding_website',
      },
    ];

    for (const { name, href } of externalLinks) {
      const link = screen.getByRole('link', { name });
      expect(link).toBeInTheDocument();
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('exposes subpath-safe showcase links only in demo mode when NEXT_PUBLIC_SHOWCASE_PORTALS is true', async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    const standalone = renderWithDemo(false);
    expect(screen.queryByTestId('project-info-showcase-links')).not.toBeInTheDocument();
    standalone.unmount();

    const localDemo = renderWithDemo(true);
    expect(
      await screen.findByRole('heading', { level: 1, name: /about this project/i })
    ).toBeInTheDocument();
    expect(screen.queryByTestId('project-info-showcase-links')).not.toBeInTheDocument();
    localDemo.unmount();

    process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = 'true';
    const standaloneWithFlag = renderWithDemo(false);
    expect(screen.queryByTestId('project-info-showcase-links')).not.toBeInTheDocument();
    standaloneWithFlag.unmount();

    renderWithDemo(true);
    expect(await screen.findByTestId('project-info-showcase-links')).toBeInTheDocument();

    const docsLink = screen.getByTestId('project-info-link-docs');
    const apiLink = screen.getByTestId('project-info-link-api');
    const storybookLink = screen.getByTestId('project-info-link-storybook');

    expect(docsLink).toHaveAttribute('href', '/wedding_website/');
    expect(docsLink).toHaveAttribute('data-static-demo-bypass', 'true');
    expect(apiLink).toHaveAttribute('href', '/wedding_website/api/');
    expect(apiLink).toHaveAttribute('data-static-demo-bypass', 'true');
    expect(storybookLink).toHaveAttribute('href', '/wedding_website/storybook/');
    expect(storybookLink).toHaveAttribute('data-static-demo-bypass', 'true');
    expect(storybookLink).toHaveAttribute('target', '_blank');
    expect(storybookLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('has zero axe accessibility violations in light and dark modes', async () => {
    const { container } = renderWithDemo(true, true);
    expect(
      await screen.findByRole('heading', { level: 1, name: /about this project/i })
    ).toBeInTheDocument();
    const lightResults = await axe(container);
    expect(lightResults).toHaveNoViolations();

    document.documentElement.classList.add('dark');
    const darkResults = await axe(container);
    expect(darkResults).toHaveNoViolations();
  });
});
