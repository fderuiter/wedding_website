import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import HomePageClient from '../HomePageClient';
import { HomeFooterContent } from '../HomeFooterContent';
import { ThemeProvider } from '@/components/ThemeProvider';
import { BACKDROP_REGISTRY } from '@/app/heart/registry';
import type { PublicAppConfig } from '@/lib/config';

jest.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('framer-motion', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const stripMotionProps = ({
    variants: _variants,
    initial: _initial,
    animate: _animate,
    whileInView: _whileInView,
    viewport: _viewport,
    custom: _custom,
    style,
    ...domProps
  }: Record<string, unknown>) => ({ ...domProps, ...(style ? { style } : {}) });

  const createTag = (Tag: string) => {
    function MockedMotionTag({
      children,
      ref,
      ...props
    }: {
      children?: React.ReactNode;
      ref?: React.Ref<unknown>;
      [key: string]: unknown;
    }) {
      return ReactActual.createElement(Tag, { ref, ...stripMotionProps(props) }, children);
    }
    return MockedMotionTag;
  };

  const motionTags = {
    create: createTag,
    div: createTag('div'),
    article: createTag('article'),
    h1: createTag('h1'),
    p: createTag('p'),
    nav: createTag('nav'),
    section: createTag('section'),
  };

  return {
    m: motionTags,
    motion: motionTags,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    domAnimation: {},
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    useMotionValue: (initial: number) => ({
      get: () => initial,
      set: jest.fn(),
    }),
    useSpring: (val: unknown) => val,
    useTransform: () => '0deg',
  };
});

const baseConfig: PublicAppConfig = {
  heroTitle: 'Jane & John',
  heroSubtitle: 'Are getting married!',
  weddingDate: '2026-12-31T18:00:00Z',
  timezone: 'UTC',
  venueName: 'The Grand Hall',
  venueAddress: '123 Main St',
  venueCity: 'New York',
  venueState: 'NY',
  venueDescription: 'A beautiful venue.',
  storyText: 'Our story began...',
  brideName: 'Jane',
  groomName: 'John',
  partner1Name: 'Jane',
  partner2Name: 'John',
  showCountdown: false,
  showAddToCalendar: false,
  modules: { countdown: false, gallery: false, interactive3D: true },
  features: [],
} as unknown as PublicAppConfig;

describe('HomePageClient 3D keepsake showcase sync', () => {
  it('syncs home-heart-showcase-card asset and backdrop with ThemeProvider in live view and admin draft preview', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', { writable: true, value: {} });

    try {
      render(
        <ThemeProvider
          config={{
            themePreset: 'classic',
            themeTokens: {
              '--3d-scene-asset': 'interlocked-rings',
              '--3d-scene-backdrop': 'blush-velvet',
            },
          }}
        >
          <HomePageClient config={baseConfig} />
        </ThemeProvider>
      );

      const showcaseCard = screen.getByTestId('home-heart-showcase-card');
      const artwork = screen.getByTestId('home-heart-showcase-artwork');
      expect(showcaseCard).toHaveAttribute('data-scene-asset', 'interlocked-rings');
      expect(showcaseCard).toHaveAttribute('data-scene-backdrop', 'blush-velvet');
      expect(artwork).toHaveStyle({
        background: BACKDROP_REGISTRY['blush-velvet'].backgroundStyle,
      });
      expect(
        showcaseCard.querySelector('svg[data-asset-preset="interlocked-rings"]')
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Explore our interactive interlocked rings in 3D, with a matching themed 2D keepsake mode on every device.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Explore the Rings' })).toHaveAttribute(
        'href',
        '/heart'
      );

      // Admin draft preview updates scene3d live via DRAFT_UPDATE
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                themePreset: 'classic',
                themeTokens: {
                  '--3d-scene-asset': 'champagne-flutes',
                  '--3d-scene-backdrop': 'midnight-petals',
                },
              },
            },
          })
        );
      });

      expect(showcaseCard).toHaveAttribute('data-scene-asset', 'champagne-flutes');
      expect(showcaseCard).toHaveAttribute('data-scene-backdrop', 'midnight-petals');
      expect(artwork).toHaveStyle({
        background: BACKDROP_REGISTRY['midnight-petals'].backgroundStyle,
      });
      expect(
        showcaseCard.querySelector('svg[data-asset-preset="champagne-flutes"]')
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Explore our interactive champagne flutes in 3D, with a matching themed 2D keepsake mode on every device.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Explore the Champagne Flutes' })).toHaveAttribute(
        'href',
        '/heart'
      );
    } finally {
      Object.defineProperty(window, 'parent', { writable: true, value: originalParent });
    }
  });

  it('derives HomeFooterContent CTA label from the active ThemeProvider 3D asset preset', () => {
    render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <HomeFooterContent config={baseConfig} />
      </ThemeProvider>
    );

    expect(screen.getByRole('link', { name: 'Explore the Floral Crest' })).toHaveAttribute(
      'href',
      '/heart'
    );
    expect(screen.queryByRole('link', { name: 'Play with the Heart' })).not.toBeInTheDocument();
  });
});
