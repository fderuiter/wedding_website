import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import Forecast from '../Forecast';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { createDemoStore } from '@/lib/staticDemo/store';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import { server } from '@/mocks/server';
import { http, HttpResponse } from 'msw';

expect.extend(toHaveNoViolations);

describe('Forecast Component', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should display a loading state initially with card skeleton', async () => {
    server.use(
      http.get('/api/weather', () => {
        return HttpResponse.json({
          daily: {
            time: ['2025-10-10'],
            weathercode: [0],
            temperature_2m_max: [70],
            temperature_2m_min: [50],
            apparent_temperature_max: [65],
            precipitation_probability_max: [0],
            wind_speed_10m_max: [5],
          }
        });
      })
    );

    render(<Forecast />);

    // Assert loading state and skeleton are present immediately
    expect(screen.getByText('Loading forecast...')).toBeInTheDocument();
    expect(screen.getByTestId('forecast-skeleton')).toBeInTheDocument();

    // Wait for the component to finish updating to prevent "act" warnings
    await waitFor(() => {
      expect(screen.queryByText('Loading forecast...')).not.toBeInTheDocument();
    });
  });

  it('should display an error message and retry button if the fetch fails', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    server.use(
      http.get('/api/weather', () => {
        return HttpResponse.json({ error: 'API is down' }, { status: 500 });
      })
    );

    render(<Forecast />);

    await waitFor(() => {
      const errorMessage = screen.getByText('Failed to load forecast. Please try again later.');
      expect(errorMessage).toBeInTheDocument();
      expect(errorMessage.className).toContain('text-red-800');
      expect(errorMessage.className).toContain('dark:text-red-200');
      expect(errorMessage.className).not.toContain('text-red-500');
      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    });

    const alertRegion = screen.getByRole('alert');
    expect(await axe(alertRegion)).toHaveNoViolations();

    document.documentElement.classList.add('dark');
    try {
      expect(await axe(alertRegion)).toHaveNoViolations();
    } finally {
      document.documentElement.classList.remove('dark');
    }

    consoleSpy.mockRestore();
  });

  it('should re-fetch forecast data when tapping the retry button', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let attempt = 0;

    server.use(
      http.get('/api/weather', () => {
        attempt++;
        if (attempt === 1) {
          return HttpResponse.json({ error: 'API failure' }, { status: 500 });
        }
        return HttpResponse.json({
          daily: {
            time: ['2025-10-10'],
            weathercode: [0],
            temperature_2m_max: [75],
            temperature_2m_min: [55],
            apparent_temperature_max: [70],
            precipitation_probability_max: [0],
            wind_speed_10m_max: [8],
          }
        });
      })
    );

    render(<Forecast />);

    await waitFor(() => {
      expect(screen.getByText('Failed to load forecast. Please try again later.')).toBeInTheDocument();
    });

    const retryButton = screen.getByRole('button', { name: /retry/i });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.getByText('Clear sky')).toBeInTheDocument();
    });

    consoleSpy.mockRestore();
  });

  it('should render weather data successfully after a successful fetch', async () => {
    const mockWeatherData = {
      daily: {
        time: ['2025-10-10'],
        weathercode: [3],
        temperature_2m_max: [75.5],
        temperature_2m_min: [60.2],
        apparent_temperature_max: [72.8],
        precipitation_probability_max: [15],
        wind_speed_10m_max: [12.3],
      },
    };

    server.use(
      http.get('/api/weather', () => {
        return HttpResponse.json(mockWeatherData);
      })
    );
    render(<Forecast />);

    await waitFor(() => {
      expect(screen.getByText('Overcast')).toBeInTheDocument();
    });

    const temperatureElement = screen.getByTestId('temperature');
    expect(temperatureElement).toHaveTextContent('76°/60°');
    expect(screen.getByText('Feels like 73°')).toBeInTheDocument();
    expect(screen.getByText('15%')).toBeInTheDocument();
    expect(screen.getByText('12 mph')).toBeInTheDocument();
  });

  it('includes fallback 1 in scale-factor calculation', async () => {
    const mockWeatherData = {
      daily: {
        time: ['2025-10-10'],
        weathercode: [0],
        temperature_2m_max: [70],
        temperature_2m_min: [50],
        apparent_temperature_max: [65],
        precipitation_probability_max: [0],
        wind_speed_10m_max: [5],
      },
    };

    server.use(
      http.get('/api/weather', () => {
        return HttpResponse.json(mockWeatherData);
      })
    );

    const { container } = render(<Forecast />);

    await waitFor(() => {
      expect(screen.getByText('Clear sky')).toBeInTheDocument();
    });

    const icons = container.querySelectorAll('svg');
    expect(icons.length).toBeGreaterThan(0);
    expect(icons[0].getAttribute('style')).toContain('var(--scale-factor, 1)');
  });

  it('renders seasonal climate badge and live forecast availability date when isLiveForecast is false', async () => {
    const mockSeasonalData = {
      isLiveForecast: false,
      liveForecastAvailableDate: '2026-06-04',
      daily: {
        time: ['2026-06-20'],
        weathercode: [1],
        temperature_2m_max: [72],
        temperature_2m_min: [55],
        apparent_temperature_max: [70],
        precipitation_probability_max: [15],
        wind_speed_10m_max: [8],
      },
    };

    server.use(
      http.get('/api/weather', () => {
        return HttpResponse.json(mockSeasonalData);
      })
    );

    const { container } = render(<Forecast />);

    await waitFor(() => {
      const badge = screen.getByTestId('seasonal-badge');
      expect(badge).toBeInTheDocument();
      expect(badge.className).toContain('var(--color-warning-bg');
      expect(badge.className).toContain('var(--color-warning-border');
      expect(badge.className).toContain('var(--color-warning-text');
      expect(badge.className).not.toContain('text-amber-200');
      expect(screen.getByText(/Seasonal Climate Averages/i)).toBeInTheDocument();
      expect(screen.getByText(/2026-06-04/i)).toBeInTheDocument();
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('refetches /api/weather when archetype, resetCounter, or configOverrides change and cancels stale in-flight requests', async () => {
    const buildDemoValue = (
      archetype: ArchetypeId,
      options?: { resetCounter?: number; configOverrides?: Partial<PublicAppConfig> },
    ): DemoContextValue => {
      const store = createDemoStore({ storage: null, initialArchetype: archetype });
      if (options?.configOverrides && Object.keys(options.configOverrides).length > 0) {
        store.updateConfigOverrides(options.configOverrides);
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
        resetCounter: options?.resetCounter ?? snapshot.resetCounter,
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
    };

    const resolvers: Array<(value: Response) => void> = [];
    const abortedSignals: boolean[] = [];

    server.use(
      http.get('/api/weather', ({ request }) => {
        const idx = abortedSignals.length;
        abortedSignals.push(false);
        request.signal.addEventListener('abort', () => {
          abortedSignals[idx] = true;
        });

        return new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        });
      })
    );

    const { rerender } = render(
      <DemoContext.Provider value={buildDemoValue('classic')}>
        <Forecast />
      </DemoContext.Provider>
    );

    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });

    // Rapidly switch classic -> destination -> romantic before the first request completes
    rerender(
      <DemoContext.Provider value={buildDemoValue('destination')}>
        <Forecast />
      </DemoContext.Provider>
    );

    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });
    expect(abortedSignals[0]).toBe(true);

    rerender(
      <DemoContext.Provider value={buildDemoValue('romantic')}>
        <Forecast />
      </DemoContext.Provider>
    );

    await waitFor(() => {
      expect(resolvers).toHaveLength(3);
    });
    expect(abortedSignals[1]).toBe(true);

    // Resolve newest request (romantic) first, then resolve stale request (classic) later
    await act(async () => {
      resolvers[2](
        HttpResponse.json({
          isLiveForecast: false,
          liveForecastAvailableDate: '2027-09-25',
          daily: {
            time: ['2027-10-11'],
            weathercode: [1],
            temperature_2m_max: [75],
            temperature_2m_min: [57],
            apparent_temperature_max: [73],
            precipitation_probability_max: [15],
            wind_speed_10m_max: [8],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/2027-09-25/i)).toBeInTheDocument();
    });

    // Stale first response resolves out-of-order and must be ignored
    await act(async () => {
      resolvers[0](
        HttpResponse.json({
          isLiveForecast: false,
          liveForecastAvailableDate: '2026-06-04',
          daily: {
            time: ['2026-06-20'],
            weathercode: [3],
            temperature_2m_max: [68],
            temperature_2m_min: [50],
            apparent_temperature_max: [66],
            precipitation_probability_max: [30],
            wind_speed_10m_max: [12],
          },
        }),
      );
    });

    expect(screen.getByText(/2027-09-25/i)).toBeInTheDocument();
    expect(screen.queryByText(/2026-06-04/i)).not.toBeInTheDocument();

    // Incrementing resetCounter triggers a refetch
    rerender(
      <DemoContext.Provider value={buildDemoValue('romantic', { resetCounter: 2 })}>
        <Forecast />
      </DemoContext.Provider>
    );

    await waitFor(() => {
      expect(resolvers).toHaveLength(4);
    });

    await act(async () => {
      resolvers[3](
        HttpResponse.json({
          isLiveForecast: false,
          liveForecastAvailableDate: '2028-01-05',
          daily: {
            time: ['2028-01-21'],
            weathercode: [0],
            temperature_2m_max: [80],
            temperature_2m_min: [64],
            apparent_temperature_max: [78],
            precipitation_probability_max: [5],
            wind_speed_10m_max: [6],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/2028-01-05/i)).toBeInTheDocument();
    });
  });
});
