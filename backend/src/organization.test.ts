import { FoundationClientError } from '@dsaslate/foundation-client';
import { describe, expect, it, vi } from 'vitest';
import { FoundationOrganizationLookup, OrganizationLookupUnavailableError, OrganizationRetiredError, requireOrganization } from './organization.js';

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const entity = (uri: string, displayName?: string, lifecycle = 'active') => ({ entityUri: uri, lifecycle, ...(displayName ? { profile: { displayName } } : {}) });
const lookup = (listEntities: () => Promise<unknown>, timeoutMs?: number) => new FoundationOrganizationLookup({ listEntities } as never, timeoutMs);

describe('FoundationOrganizationLookup', () => {
  it('returns the display name of the entity held by that DID', async () => {
    const listEntities = vi.fn(async () => ({ entities: [entity(`at://${did}/us.dsaslate.temp.orgEntity/self`, ' Example Chapter ')] }));
    await expect(lookup(listEntities).resolve(did)).resolves.toEqual({ did, name: 'Example Chapter' });
    expect(listEntities).toHaveBeenCalledWith({ q: did, limit: 100 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('knows an organization that has no profile yet, with no name', async () => {
    await expect(lookup(async () => ({ entities: [entity(`at://${did}/us.dsaslate.temp.orgEntity/self`)] })).resolve(did)).resolves.toEqual({ did, name: null });
  });

  it('does not match entities of other repositories, other collections or tombstoned ones', async () => {
    const entities = [
      entity(`at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/us.dsaslate.temp.orgEntity/self`, 'Other'),
      entity(`at://${did}x/us.dsaslate.temp.orgEntity/self`, 'Prefix trick'),
      entity(`at://${did}/us.dsaslate.temp.dsaUnit/self`, 'Wrong collection'),
      entity(`at://${did}/us.dsaslate.temp.orgEntity/gone`, 'Gone', 'tombstoned'),
    ];
    await expect(lookup(async () => ({ entities })).resolve(did)).resolves.toBeNull();
  });

  it('refuses an organization that no longer exists, and says to use its successor', async () => {
    for (const lifecycle of ['archived', 'superseded']) {
      const retired = lookup(async () => ({ entities: [entity(`at://${did}/us.dsaslate.temp.orgEntity/self`, 'Old Chapter', lifecycle)] })).resolve(did);
      await expect(retired).rejects.toBeInstanceOf(OrganizationRetiredError);
      await expect(retired).rejects.toThrow(`The organization ${did} is ${lifecycle}, so it cannot hold a new meeting. If another organization took its place, use that one`);
    }
  });

  it('accepts an inactive organization, and one whose earlier record was archived', async () => {
    const self = `at://${did}/us.dsaslate.temp.orgEntity/self`;
    await expect(lookup(async () => ({ entities: [entity(self, 'Resting', 'inactive')] })).resolve(did)).resolves.toEqual({ did, name: 'Resting' });
    await expect(lookup(async () => ({ entities: [entity(`${self}-old`, 'Old name', 'archived'), entity(self, 'New name')] })).resolve(did)).resolves.toEqual({ did, name: 'New name' });
  });

  it('reports an unreachable Foundation, not an unknown DID', async () => {
    await expect(lookup(async () => { throw new TypeError('fetch failed'); }).resolve(did)).rejects.toBeInstanceOf(OrganizationLookupUnavailableError);
    await expect(lookup(async () => { throw new FoundationClientError(503, 'unavailable', 'down'); }).resolve(did)).rejects.toBeInstanceOf(OrganizationLookupUnavailableError);
  });

  it('gives up after the timeout', async () => {
    const hang = (_params: unknown, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    await expect(new FoundationOrganizationLookup({ listEntities: hang } as never, 20).resolve(did)).rejects.toBeInstanceOf(OrganizationLookupUnavailableError);
  });
});

describe('requireOrganization', () => {
  it('takes the name from the Foundation, and refuses a DID it does not know', async () => {
    await expect(requireOrganization(did, { resolve: async () => ({ did, name: 'Example Chapter' }) })).resolves.toEqual({ did, name: 'Example Chapter' });
    await expect(requireOrganization(did, { resolve: async () => null })).rejects.toThrow(`The Foundation does not know the organization ${did}`);
  });

  it('keeps the DID unchecked and unnamed when no Foundation is configured', async () => {
    await expect(requireOrganization(did)).resolves.toEqual({ did, name: null });
  });
});
