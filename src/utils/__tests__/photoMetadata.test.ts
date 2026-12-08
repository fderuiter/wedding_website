import {
  applyPhotoMetadataOverrides,
  buildApprovedPhotoNodeData,
  formatGuestPhotoFallbackLabel,
  normalizeRawRecordDates,
  type ModerationStatus,
  type PhotoMetadataOverrides,
} from '../photoMetadata';

describe('photoMetadata utilities', () => {
  describe('applyPhotoMetadataOverrides', () => {
    it('returns a shallow copy when overrides are omitted or empty', () => {
      const base = { url: '/uploads/photos/one.jpg', caption: 'Existing', uploaderName: 'Clara' };
      const withoutOverrides = applyPhotoMetadataOverrides(base);
      expect(withoutOverrides).toEqual(base);
      expect(withoutOverrides).not.toBe(base);

      const emptyOverrides: PhotoMetadataOverrides = {};
      expect(applyPhotoMetadataOverrides(base, emptyOverrides)).toEqual(base);
    });

    it('trims non-empty caption and uploaderName overrides and deletes blank keys', () => {
      const base = {
        url: '/uploads/photos/one.jpg',
        caption: 'Old Caption',
        uploaderName: 'Old Uploader',
      };

      const updated = applyPhotoMetadataOverrides(base, {
        caption: '  Sparkler Send-Off  ',
        uploaderName: '  Aunt Clara  ',
      });
      expect(updated).toEqual({
        url: '/uploads/photos/one.jpg',
        caption: 'Sparkler Send-Off',
        uploaderName: 'Aunt Clara',
      });
      expect(base.caption).toBe('Old Caption');

      const cleared = applyPhotoMetadataOverrides(updated, {
        caption: '   ',
        uploaderName: '',
      });
      expect(cleared).toEqual({ url: '/uploads/photos/one.jpg' });
      expect('caption' in cleared).toBe(false);
      expect('uploaderName' in cleared).toBe(false);
    });
  });

  describe('formatGuestPhotoFallbackLabel', () => {
    it('prefers trimmed caption, then Photo by uploaderName, then default Guest Photo', () => {
      expect(formatGuestPhotoFallbackLabel('  First Dance  ', 'Aunt Clara')).toBe('First Dance');
      expect(formatGuestPhotoFallbackLabel('   ', '  Aunt Clara  ')).toBe('Photo by Aunt Clara');
      expect(formatGuestPhotoFallbackLabel(undefined, 'Uncle Leo')).toBe('Photo by Uncle Leo');
      expect(formatGuestPhotoFallbackLabel(undefined, undefined)).toBe('Guest Photo');
      expect(formatGuestPhotoFallbackLabel('', '   ')).toBe('Guest Photo');
      expect(formatGuestPhotoFallbackLabel(42, null)).toBe('Guest Photo');
    });

    it('supports custom string fallbacks and undefined/null fallbacks', () => {
      expect(formatGuestPhotoFallbackLabel(undefined, undefined, 'Reception Photo')).toBe(
        'Reception Photo'
      );
      expect(formatGuestPhotoFallbackLabel(undefined, undefined, undefined)).toBeUndefined();
      expect(formatGuestPhotoFallbackLabel('', '  ', null)).toBeUndefined();
      expect(formatGuestPhotoFallbackLabel(undefined, 'Maya', undefined)).toBe('Photo by Maya');
    });
  });

  describe('buildApprovedPhotoNodeData', () => {
    it('marks photo data APPROVED and visible without mutating title when overrides are omitted', () => {
      const status: ModerationStatus = 'PENDING';
      const result = buildApprovedPhotoNodeData({
        tags: ['gallery', 'guest-upload'],
        data: {
          url: '/uploads/photos/p1.jpg',
          title: 'Original Title',
          status,
          isVisible: false,
        },
      });

      expect(result).toEqual({
        url: '/uploads/photos/p1.jpg',
        title: 'Original Title',
        status: 'APPROVED',
        isVisible: true,
      });

      expect(
        buildApprovedPhotoNodeData({ tags: ['gallery', 'guest-upload'], data: { title: 'Keep' } }, {})
      ).toEqual({
        title: 'Keep',
        status: 'APPROVED',
        isVisible: true,
      });
    });

    it('normalizes malformed node.data values to an approved visible object', () => {
      expect(buildApprovedPhotoNodeData({ data: null })).toEqual({
        status: 'APPROVED',
        isVisible: true,
      });
      expect(buildApprovedPhotoNodeData({ data: ['unexpected'] })).toEqual({
        status: 'APPROVED',
        isVisible: true,
      });
    });

    it('refreshes title and altText for guest-upload nodes and clears blank overrides to Guest Photo', () => {
      const guestNode = {
        tags: ['gallery', 'guest-upload'],
        data: {
          url: '/uploads/photos/guest.jpg',
          title: 'Typo captoin',
          altText: 'Typo captoin',
          caption: 'Typo captoin',
          uploaderName: 'Aunt Clara',
          status: 'PENDING',
          isVisible: false,
        },
      };

      const edited = buildApprovedPhotoNodeData(guestNode, {
        caption: '  Grand Entrance  ',
        uploaderName: '  Clara & Joe  ',
      });
      expect(edited).toEqual({
        url: '/uploads/photos/guest.jpg',
        title: 'Grand Entrance',
        altText: 'Grand Entrance',
        caption: 'Grand Entrance',
        uploaderName: 'Clara & Joe',
        status: 'APPROVED',
        isVisible: true,
      });

      const uploaderFallback = buildApprovedPhotoNodeData(
        { tags: ['gallery', 'guest-upload'], data: edited },
        { caption: '   ' }
      );
      expect(uploaderFallback.caption).toBeUndefined();
      expect(uploaderFallback.title).toBe('Photo by Clara & Joe');
      expect(uploaderFallback.altText).toBe('Photo by Clara & Joe');

      const defaultFallback = buildApprovedPhotoNodeData(
        { tags: ['gallery', 'guest-upload'], data: uploaderFallback },
        { uploaderName: '' }
      );
      expect(defaultFallback.uploaderName).toBeUndefined();
      expect(defaultFallback.title).toBe('Guest Photo');
      expect(defaultFallback.altText).toBe('Guest Photo');
    });

    it('preserves custom title on non-guest nodes while refreshing auto-derived or missing titles', () => {
      const curatedCustom = buildApprovedPhotoNodeData(
        {
          tags: ['gallery', 'curated'],
          data: {
            title: 'Editorial Portrait',
            altText: 'Editorial Portrait',
            caption: 'Old Caption',
          },
        },
        { caption: 'Updated Caption' }
      );
      expect(curatedCustom.caption).toBe('Updated Caption');
      expect(curatedCustom.title).toBe('Editorial Portrait');
      expect(curatedCustom.altText).toBe('Editorial Portrait');

      const curatedAutoDerived = buildApprovedPhotoNodeData(
        {
          tags: ['gallery'],
          data: {
            title: 'Photo by Bob',
            altText: 'Photo by Bob',
            uploaderName: 'Bob',
          },
        },
        { uploaderName: 'Uncle Bob' }
      );
      expect(curatedAutoDerived.title).toBe('Photo by Uncle Bob');
      expect(curatedAutoDerived.altText).toBe('Photo by Uncle Bob');

      const guestCustomAlt = buildApprovedPhotoNodeData(
        {
          tags: ['guest_upload'],
          data: {
            title: 'Old Guest Caption',
            caption: 'Old Guest Caption',
            altText: 'Bride and groom laughing under string lights',
            uploaderName: 'Sam',
          },
        },
        { caption: 'Updated Reception Caption' }
      );
      expect(guestCustomAlt.caption).toBe('Updated Reception Caption');
      expect(guestCustomAlt.title).toBe('Updated Reception Caption');
      expect(guestCustomAlt.altText).toBe('Bride and groom laughing under string lights');
    });
  });

  describe('normalizeRawRecordDates', () => {
    it('converts non-Date timestamps to Date instances and normalizes non-array tags', () => {
      const iso = '2026-06-20T18:00:00.000Z';
      const epoch = 1781978400000;
      const normalized = normalizeRawRecordDates({
        id: 'node-1',
        tags: null as unknown as string[],
        createdAt: iso,
        updatedAt: epoch,
      });

      expect(normalized.tags).toEqual([]);
      expect(normalized.createdAt).toBeInstanceOf(Date);
      expect((normalized.createdAt as unknown as Date).toISOString()).toBe(iso);
      expect(normalized.updatedAt).toBeInstanceOf(Date);
      expect((normalized.updatedAt as unknown as Date).getTime()).toBe(epoch);
    });

    it('preserves existing Date instances, valid tag arrays, and records without tags', () => {
      const now = new Date('2026-06-20T18:00:00.000Z');
      const mediaRecord = normalizeRawRecordDates({
        id: 'media-1',
        createdAt: now,
        updatedAt: now,
      });
      expect(mediaRecord.createdAt).toBe(now);
      expect(mediaRecord.updatedAt).toBe(now);
      expect('tags' in mediaRecord).toBe(false);

      const arrayInput = ['a', 'b'];
      expect(normalizeRawRecordDates(arrayInput)).toBe(arrayInput);
    });
  });
});
