import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { WeatherDateHeading } from '../WeatherDateHeading';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { createDemoStore } from '@/lib/staticDemo/store';
import { formatVenueWeddingDate } from '@/utils/venueDateTime';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';

function buildDemoContextValue(
  archetype: ArchetypeId,
  configOverrides: Partial<PublicAppConfig> = {},
): DemoContextValue {
  const store = createDemoStore({ storage: null, initialArchetype: archetype });
  if (Object.keys(configOverrides).length > 0) {
    store.updateConfigOverrides(configOverrides);
  }
  const snapshot = store.getSnapshot();
  return {
    isDemoMode: true,
    persona: snapshot.persona,
    archetype: snapshot.activeArchetype,
    themePreset: snapshot.themePreset,
    isToolbarCollapsed: snapshot.isToolbarCollapsed,
    setupAuthenticated: snapshot.setupAuthenticated,
    configOverrides: snapshot.configOverrides,
    activeModules: snapshot.activeModules,
    activeDataset: projectActiveDataset(snapshot),
    shippingAddress: {} as DemoContextValue['shippingAddress'],
    resetCounter: snapshot.resetCounter,
    setPersona: jest.fn(),
    setArchetype: jest.fn(),
    setThemePreset: jest.fn(),
    setToolbarCollapsed: jest.fn(),
    setSetupAuthenticated: jest.fn(),
    updateConfigOverrides: jest.fn(),
    applySampleSelection: jest.fn(),
    validateInviteCode: jest.fn(),
    resetDemo: jest.fn(),
  };
}

describe('WeatherDateHeading', () => {
  it('renders server fallback formatted wedding date when not in demo mode', () => {
    render(
      <WeatherDateHeading
        weddingDate="2026-06-20T16:00:00.000Z"
        timezone="America/Chicago"
      />
    );

    expect(screen.getByText('June 20, 2026')).toBeInTheDocument();
  });

  it('updates formatted wedding date across demo archetypes and respects configOverrides', () => {
    const classicDemo = buildDemoContextValue('classic');
    const destinationDemo = buildDemoContextValue('destination');
    const romanticDemo = buildDemoContextValue('romantic');

    const expectedClassic = formatVenueWeddingDate(
      classicDemo.activeDataset.siteConfig.weddingDate,
      classicDemo.activeDataset.siteConfig.timezone,
    );
    const expectedDestination = formatVenueWeddingDate(
      destinationDemo.activeDataset.siteConfig.weddingDate,
      destinationDemo.activeDataset.siteConfig.timezone,
    );
    const expectedRomantic = formatVenueWeddingDate(
      romanticDemo.activeDataset.siteConfig.weddingDate,
      romanticDemo.activeDataset.siteConfig.timezone,
    );

    const { rerender } = render(
      <DemoContext.Provider value={classicDemo}>
        <WeatherDateHeading
          weddingDate="2025-01-01T16:00:00.000Z"
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    expect(screen.getByText(expectedClassic)).toBeInTheDocument();

    rerender(
      <DemoContext.Provider value={destinationDemo}>
        <WeatherDateHeading
          weddingDate="2025-01-01T16:00:00.000Z"
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    expect(screen.getByText(expectedDestination)).toBeInTheDocument();

    rerender(
      <DemoContext.Provider value={romanticDemo}>
        <WeatherDateHeading
          weddingDate="2025-01-01T16:00:00.000Z"
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    expect(screen.getByText(expectedRomantic)).toBeInTheDocument();

    rerender(
      <DemoContext.Provider
        value={buildDemoContextValue('romantic', {
          weddingDate: new Date('2028-09-15T18:00:00.000Z'),
          timezone: 'America/New_York',
        })}
      >
        <WeatherDateHeading
          weddingDate="2025-01-01T16:00:00.000Z"
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    expect(screen.getByText('September 15, 2028')).toBeInTheDocument();
  });
});
