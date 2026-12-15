/**
 * @jest-environment node
 */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { InvitationCodeAdminService, projectHouseholdScalarsInTx } from '../invitation-code.admin.service';
import { POST as importBackupPost } from '@/app/api/admin/maintenance/import/route';
import { POST as restoreVersionPost } from '@/app/api/admin/versions/[id]/restore/route';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { signAdminToken, ADMIN_COOKIE } from '@/core/auth/auth.server';

describe('InvitationCode.searchNameKeys write-path synchronization (PostgreSQL)', () => {
  const adminService = new InvitationCodeAdminService();

  beforeEach(async () => {
    await prisma.snapshotVersion.deleteMany();
    await prisma.householdMember.deleteMany();
    await prisma.invitationCode.deleteMany();
  });

  afterAll(async () => {
    await prisma.snapshotVersion.deleteMany();
    await prisma.householdMember.deleteMany();
    await prisma.invitationCode.deleteMany();
    await prisma.$disconnect();
    const globalState = globalThis as unknown as {
      prisma?: unknown;
      pgPool?: { end?: () => Promise<void> };
    };
    if (globalState.pgPool?.end) {
      await globalState.pgPool.end();
    }
    delete globalState.prisma;
    delete globalState.pgPool;
  });

  it('populates and refreshes searchNameKeys across create, update, member edit, and bulk import', async () => {
    // 1. Create with accented guestName and adult + child members
    const created = await adminService.create(
      {
        code: 'SYNC01',
        guestName: 'José García',
        members: [
          { id: 'mem-1', fullName: 'José García', role: 'PRIMARY', tags: [], displayOrder: 0 },
          {
            id: 'mem-2',
            fullName: 'María-Elena García',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
          },
          { id: 'mem-3', fullName: 'Mateo García', role: 'CHILD', tags: [], displayOrder: 2 },
        ],
      },
      'AdminTest'
    );

    const afterCreate = await prisma.invitationCode.findUnique({
      where: { id: created.id },
      select: { searchNameKeys: true },
    });
    expect(afterCreate?.searchNameKeys).toEqual(
      computeGuestSearchNameKeys({
        guestName: 'José García',
        plusOneFirstName: 'María-Elena',
        plusOneLastName: 'García',
        members: [
          { fullName: 'José García', firstName: 'José', lastName: 'García', role: 'PRIMARY' },
          {
            fullName: 'María-Elena García',
            firstName: 'María-Elena',
            lastName: 'García',
            role: 'PARTNER',
          },
          { fullName: 'Mateo García', firstName: 'Mateo', lastName: 'García', role: 'CHILD' },
        ],
      })
    );
    expect(afterCreate?.searchNameKeys).toContain('jose garcia');
    expect(afterCreate?.searchNameKeys).toContain('maria elena garcia');
    expect(afterCreate?.searchNameKeys).not.toContain('mateo garcia');

    // 2. Update member name via adminService.update -> refreshes searchNameKeys
    await adminService.update(
      created.id,
      {
        guestName: "Dr. Sean O'Connor",
        members: [
          {
            id: 'mem-upd-1',
            fullName: "Dr. Sean O'Connor",
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
          },
          { id: 'mem-upd-2', fullName: 'Clara Oswald', role: 'PARTNER', tags: [], displayOrder: 1 },
        ],
      },
      'AdminTest'
    );

    const afterUpdate = await prisma.invitationCode.findUnique({
      where: { id: created.id },
      select: { searchNameKeys: true },
    });
    expect(afterUpdate?.searchNameKeys).toContain('dr sean oconnor');
    expect(afterUpdate?.searchNameKeys).toContain('sean oconnor');
    expect(afterUpdate?.searchNameKeys).toContain('clara oswald');
    expect(afterUpdate?.searchNameKeys).not.toContain('jose garcia');

    // 3. Direct HouseholdMember mutation + projectHouseholdScalarsInTx refreshes searchNameKeys
    const partner = await prisma.householdMember.findFirst({
      where: { invitationCodeId: created.id, role: 'PARTNER' },
    });
    expect(partner).not.toBeNull();
    if (partner) {
      await prisma.householdMember.update({
        where: { id: partner.id },
        data: { fullName: 'Renée Dupont', firstName: 'Renée', lastName: 'Dupont' },
      });
      await projectHouseholdScalarsInTx(prisma, created.id);
    }

    const afterMemberEdit = await prisma.invitationCode.findUnique({
      where: { id: created.id },
      select: { searchNameKeys: true },
    });
    expect(afterMemberEdit?.searchNameKeys).toContain('renee dupont');
    expect(afterMemberEdit?.searchNameKeys).not.toContain('clara oswald');

    // 4. Bulk import creates InvitationCode with searchNameKeys populated
    await adminService.importBatch(
      [
        {
          code: 'BULK02',
          guestName: 'John & Jane Smith',
          plusOneFirstName: 'Alex',
          plusOneLastName: 'Taylor',
        },
      ],
      'skip',
      'AdminTest'
    );

    const bulkRow = await prisma.invitationCode.findUnique({
      where: { code: 'BULK02' },
      select: { searchNameKeys: true },
    });
    expect(bulkRow?.searchNameKeys).toContain('john smith');
    expect(bulkRow?.searchNameKeys).toContain('jane smith');
    expect(bulkRow?.searchNameKeys).toContain('alex taylor');
  });

  it('recomputes searchNameKeys on backup import and version snapshot restore', async () => {
    const adminToken = await signAdminToken({
      isAdmin: true,
      iat: Date.now(),
      exp: Date.now() + 60_000,
    });
    const cookieHeader = `${ADMIN_COOKIE}=${adminToken}`;

    // 1. Backup import (even without searchNameKeys in legacy JSON) populates searchNameKeys
    const importReq = new NextRequest('http://localhost:3000/api/admin/maintenance/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: cookieHeader,
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      body: JSON.stringify({
        appConfig: [],
        registryItem: [],
        invitationCode: [
          {
            id: 'inv-import-1',
            code: 'IMP001',
            guestName: 'Sofía Rodríguez',
            partyTags: ['invited'],
            isSample: false,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        householdMember: [
          {
            id: 'hm-import-1',
            invitationCodeId: 'inv-import-1',
            fullName: 'Sofía Rodríguez',
            firstName: 'Sofía',
            lastName: 'Rodríguez',
            role: 'PRIMARY',
            displayOrder: 0,
          },
          {
            id: 'hm-import-2',
            invitationCodeId: 'inv-import-1',
            fullName: 'André Laurent',
            firstName: 'André',
            lastName: 'Laurent',
            role: 'PARTNER',
            displayOrder: 1,
          },
        ],
      }),
    });

    const importRes = await importBackupPost(importReq);
    expect(importRes.status).toBe(200);

    const imported = await prisma.invitationCode.findUnique({
      where: { id: 'inv-import-1' },
      select: { searchNameKeys: true },
    });
    expect(imported?.searchNameKeys).toContain('sofia rodriguez');
    expect(imported?.searchNameKeys).toContain('andre laurent');

    // 2. Version snapshot restore recomputes searchNameKeys from snapshot payload
    const snapshot = await prisma.snapshotVersion.create({
      data: {
        entityType: 'InvitationCode',
        entityId: 'inv-import-1',
        author: 'AdminTest',
        data: {
          code: 'IMP001',
          guestName: 'Élodie Moreau',
          plusOneFirstName: 'Jean-Luc',
          plusOneLastName: 'Picard',
          partyTags: ['invited'],
          used: false,
        },
      },
    });

    const restoreReq = new NextRequest(
      `http://localhost:3000/api/admin/versions/${snapshot.id}/restore`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: cookieHeader,
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
      }
    );

    const restoreRes = await restoreVersionPost(restoreReq, {
      params: Promise.resolve({ id: snapshot.id }),
    });
    expect(restoreRes.status).toBe(200);

    const restored = await prisma.invitationCode.findUnique({
      where: { id: 'inv-import-1' },
      select: { searchNameKeys: true },
    });
    expect(restored?.searchNameKeys).toContain('elodie moreau');
    expect(restored?.searchNameKeys).toContain('jean luc picard');
    expect(restored?.searchNameKeys).not.toContain('sofia rodriguez');
  });
});
