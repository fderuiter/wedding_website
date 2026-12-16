import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { notFound } from 'next/navigation';
import WeddingPartyPage, { metadata } from '../page';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { weddingPartyRepository } from '@/features/wedding-party';

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    modules: { weddingParty: true },
  }),
}));

jest.mock('@/lib/modules', () => ({
  isFeatureEnabled: jest.fn().mockReturnValue(true),
}));

jest.mock('@/features/wedding-party', () => ({
  weddingPartyRepository: {
    getMembers: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock('@/components/WeddingPartyList', () => {
  return function DummyWeddingPartyList() {
    return <div data-testid="wedding-party-list" />;
  };
});

describe('WeddingPartyPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (enforceActiveGuestPageSession as jest.Mock).mockResolvedValue(undefined);
    (getAppConfig as jest.Mock).mockResolvedValue({
      modules: { weddingParty: true },
    });
    (isFeatureEnabled as jest.Mock).mockReturnValue(true);
    (weddingPartyRepository.getMembers as jest.Mock).mockResolvedValue([]);
  });

  it('defines canonical alternate metadata', () => {
    expect(metadata.alternates?.canonical).toBe('/wedding-party');
  });

  it('renders the wedding party page heading and list', async () => {
    const Component = await WeddingPartyPage();
    render(Component);
    expect(screen.getByRole('heading', { level: 1, name: 'Wedding Party' })).toBeInTheDocument();
    expect(screen.getByTestId('wedding-party-list')).toBeInTheDocument();
  });

  it('calls enforceActiveGuestPageSession and getAppConfig concurrently before querying members', async () => {
    let resolveSession!: () => void;
    let resolveConfig!: (value: { modules: { weddingParty: boolean } }) => void;
    const stage1Started: string[] = [];

    (enforceActiveGuestPageSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stage1Started.push('enforceActiveGuestPageSession');
          resolveSession = resolve;
        })
    );
    (getAppConfig as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stage1Started.push('getAppConfig');
          resolveConfig = resolve;
        })
    );

    const pagePromise = WeddingPartyPage();

    expect(stage1Started).toEqual(['enforceActiveGuestPageSession', 'getAppConfig']);
    expect(weddingPartyRepository.getMembers).not.toHaveBeenCalled();

    resolveSession();
    resolveConfig({ modules: { weddingParty: true } });

    const Component = await pagePromise;
    render(Component);
    expect(weddingPartyRepository.getMembers).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('wedding-party-list')).toBeInTheDocument();
  });

  it('propagates HTTP 303 NEXT_REDIRECT from enforceActiveGuestPageSession without querying members', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fwedding-party;303;',
    });
    (enforceActiveGuestPageSession as jest.Mock).mockRejectedValueOnce(redirectError);

    await expect(WeddingPartyPage()).rejects.toBe(redirectError);
    expect(weddingPartyRepository.getMembers).not.toHaveBeenCalled();
  });

  it('calls notFound without querying members when weddingParty feature is disabled', async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValueOnce(false);

    await expect(WeddingPartyPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
    expect(weddingPartyRepository.getMembers).not.toHaveBeenCalled();
  });
});
