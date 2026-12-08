import {
  evaluateMediaExportEligibility,
  formatExportBlockReasonLabel,
  isEligibleExportPhotoNodeData,
  isPhotoNodeAllowedForMediaExport,
} from '../exportEligibility';

describe('exportEligibility utilities', () => {
  it('marks sample media assets as ineligible with reason sample', () => {
    const result = evaluateMediaExportEligibility({
      url: '/images/sample/hero-wedding.jpg',
      isSample: true,
      isEntityBound: false,
      linkedNodes: [],
    });

    expect(result).toEqual({
      exportEligible: false,
      exportBlockReason: 'sample',
    });
    expect(formatExportBlockReasonLabel(result.exportBlockReason)).toBe(
      'Sample asset excluded from ZIP export'
    );
  });

  it('marks entity-bound media as ineligible when not published to gallery', () => {
    const result = evaluateMediaExportEligibility({
      url: '/uploads/kettle.jpg',
      isSample: false,
      isEntityBound: true,
      linkedNodes: [],
    });

    expect(result).toEqual({
      exportEligible: false,
      exportBlockReason: 'entity_bound',
    });
  });

  it('marks pending guest uploads as ineligible with reason pending', () => {
    const result = evaluateMediaExportEligibility({
      url: '/uploads/guest-pending.jpg',
      isSample: false,
      isEntityBound: false,
      linkedNodes: [
        {
          tags: ['guest-upload'],
          data: { status: 'PENDING', url: '/uploads/guest-pending.jpg' },
        },
      ],
    });

    expect(result).toEqual({
      exportEligible: false,
      exportBlockReason: 'pending',
    });
  });

  it('marks hidden photo nodes as ineligible with reason hidden', () => {
    const result = evaluateMediaExportEligibility({
      url: '/uploads/curated-hidden.jpg',
      isSample: false,
      isEntityBound: false,
      linkedNodes: [
        {
          tags: ['gallery'],
          data: { status: 'APPROVED', isVisible: false, url: '/uploads/curated-hidden.jpg' },
        },
      ],
    });

    expect(result).toEqual({
      exportEligible: false,
      exportBlockReason: 'hidden',
    });
  });

  it('marks approved gallery media and standalone real uploads as eligible', () => {
    const approved = evaluateMediaExportEligibility({
      url: '/uploads/first-dance.jpg',
      isSample: false,
      isEntityBound: false,
      linkedNodes: [
        {
          tags: ['gallery'],
          data: { status: 'APPROVED', isVisible: true, publishToGallery: true },
        },
      ],
    });
    expect(approved).toEqual({ exportEligible: true, exportBlockReason: null });

    const standalone = evaluateMediaExportEligibility({
      url: '/uploads/rings.jpg',
      isSample: false,
      isEntityBound: false,
      linkedNodes: [],
    });
    expect(standalone).toEqual({ exportEligible: true, exportBlockReason: null });
  });

  it('enforces photo node eligibility helpers consistently', () => {
    expect(isEligibleExportPhotoNodeData({ status: 'APPROVED', isVisible: true })).toBe(true);
    expect(isEligibleExportPhotoNodeData({ status: 'PENDING', isVisible: true })).toBe(false);
    expect(isEligibleExportPhotoNodeData({ status: 'APPROVED', isVisible: false })).toBe(false);
    expect(
      isPhotoNodeAllowedForMediaExport(
        {
          tags: ['gallery'],
          data: { publishToGallery: true },
        },
        { isSample: false, isEntityBound: true }
      )
    ).toBe(true);
    expect(
      isPhotoNodeAllowedForMediaExport(
        {
          tags: ['gallery'],
          data: { publishToGallery: false },
        },
        { isSample: false, isEntityBound: true }
      )
    ).toBe(false);
    expect(
      isPhotoNodeAllowedForMediaExport(
        {
          tags: ['guest-upload'],
          data: {},
        },
        { isSample: true, isEntityBound: false }
      )
    ).toBe(false);
  });
});
