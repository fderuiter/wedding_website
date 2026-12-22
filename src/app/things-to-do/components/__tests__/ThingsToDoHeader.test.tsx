import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThingsToDoHeader } from '../ThingsToDoHeader';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { createDemoStore } from '@/lib/staticDemo/store';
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

describe('ThingsToDoHeader', () => {
  it('renders server fallback city heading and travel advice when not in demo mode', () => {
    render(
      <ThingsToDoHeader
        venueCity="Minneapolis"
        travelAdvice="MSP airport is 20 minutes away."
        travelLogisticsCards={[]}
      />
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Things to Do in Minneapolis' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('getting-here-travel-section')).toHaveTextContent(
      'MSP airport is 20 minutes away.'
    );
  });

  it('updates city heading and travel advice across demo archetypes and honors configOverrides', () => {
    const { rerender } = render(
      <DemoContext.Provider value={buildDemoContextValue('classic')}>
        <ThingsToDoHeader
          venueCity="Minneapolis"
          travelAdvice="Server fallback advice"
          travelLogisticsCards={[]}
        />
      </DemoContext.Provider>
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Things to Do in Minneapolis' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('getting-here-travel-section')).toHaveTextContent(
      'Minneapolis-Saint Paul International Airport (MSP)'
    );

    rerender(
      <DemoContext.Provider value={buildDemoContextValue('destination')}>
        <ThingsToDoHeader
          venueCity="Minneapolis"
          travelAdvice="Server fallback advice"
          travelLogisticsCards={[]}
        />
      </DemoContext.Provider>
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Things to Do in Key Biscayne' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('getting-here-travel-section')).toHaveTextContent(
      'Miami International Airport (MIA)'
    );

    rerender(
      <DemoContext.Provider value={buildDemoContextValue('romantic')}>
        <ThingsToDoHeader
          venueCity="Minneapolis"
          travelAdvice="Server fallback advice"
          travelLogisticsCards={[]}
        />
      </DemoContext.Provider>
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Things to Do in Sonoma' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('getting-here-travel-section')).toHaveTextContent(
      'Sonoma Valley'
    );

    rerender(
      <DemoContext.Provider
        value={buildDemoContextValue('romantic', {
          venueCity: 'Carmel-by-the-Sea',
          travelAdvice: 'Custom charter shuttle from Monterey Airport.',
        })}
      >
        <ThingsToDoHeader
          venueCity="Minneapolis"
          travelAdvice="Server fallback advice"
          travelLogisticsCards={[]}
        />
      </DemoContext.Provider>
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Things to Do in Carmel-by-the-Sea' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('getting-here-travel-section')).toHaveTextContent(
      'Custom charter shuttle from Monterey Airport.'
    );
  });
});
