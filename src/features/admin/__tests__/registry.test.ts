import { ADMIN_ENTITY_ORDER_BY_FIELDS, getEntityService } from '../registry';
import { ContentNodeAdminService } from '@/features/content';
import { WeddingPartyAdminService } from '@/features/wedding-party';
import { AttractionAdminService } from '@/features/attractions';
import { RegistryItemAdminService } from '@/features/registry';

describe('Admin Service Registry', () => {
  test('resolves content-nodes service', async () => {
    const result = await getEntityService('content-nodes');
    expect(result).not.toBeNull();
    expect(result?.service).toBeInstanceOf(ContentNodeAdminService);
  });

  test('resolves wedding-party service', async () => {
    const result = await getEntityService('wedding-party');
    expect(result).not.toBeNull();
    expect(result?.service).toBeInstanceOf(WeddingPartyAdminService);
  });

  test('resolves attractions service', async () => {
    const result = await getEntityService('attractions');
    expect(result).not.toBeNull();
    expect(result?.service).toBeInstanceOf(AttractionAdminService);
  });

  test('resolves registry-items service', async () => {
    const result = await getEntityService('registry-items');
    expect(result).not.toBeNull();
    expect(result?.service).toBeInstanceOf(RegistryItemAdminService);
  });

  test('returns null for unknown entity key', async () => {
    const result = await getEntityService('non-existent-entity');
    expect(result).toBeNull();
  });

  test('attaches scalar orderBy allowlists to all 8 registered entities', async () => {
    const entityKeys = [
      'content-nodes',
      'wedding-party',
      'attractions',
      'registry-items',
      'external-registries',
      'invitation-codes',
      'seating-tables',
      'sub-events',
    ];

    expect(Object.keys(ADMIN_ENTITY_ORDER_BY_FIELDS).sort()).toEqual([...entityKeys].sort());

    for (const key of entityKeys) {
      const entry = await getEntityService(key);
      expect(entry).not.toBeNull();
      expect(entry?.allowedOrderByFields).toBe(ADMIN_ENTITY_ORDER_BY_FIELDS[key]);
      expect(entry?.allowedOrderByFields?.has('id')).toBe(true);
      expect(entry?.allowedOrderByFields?.has('createdAt')).toBe(true);
      expect(entry?.allowedOrderByFields?.has('updatedAt')).toBe(true);
      expect(entry?.allowedOrderByFields?.has('constructor')).toBe(false);
      expect(entry?.allowedOrderByFields?.has('__proto__')).toBe(false);
    }

    // Verify relations, Json, array, and internal security fields are excluded
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['content-nodes'].has('data')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['content-nodes'].has('tags')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['wedding-party'].has('photo')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS.attractions.has('image')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['registry-items'].has('contributors')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['invitation-codes'].has('sessionVersion')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['invitation-codes'].has('extraFields')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['invitation-codes'].has('partyTags')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['invitation-codes'].has('members')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['seating-tables'].has('invitationCodes')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['sub-events'].has('mealOptions')).toBe(false);
    expect(ADMIN_ENTITY_ORDER_BY_FIELDS['sub-events'].has('rsvps')).toBe(false);
  });
});
