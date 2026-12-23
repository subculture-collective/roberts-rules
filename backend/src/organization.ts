import { FoundationClient, type EntityView } from '@dsaslate/foundation-client';

/** What the Foundation says about an organization. The name is for display; it never grants a role. */
export interface OrganizationInfo { did: string; name: string | null }

/** The Foundation could not answer (timeout, network, or error response). Distinct from "unknown DID". */
export class OrganizationLookupUnavailableError extends Error { constructor() { super('The Foundation did not answer, so the organization could not be checked'); } }
export class OrganizationRetiredError extends Error {
  constructor(did: string, how: 'archived' | 'superseded') { super(`The organization ${did} is ${how}, so it cannot hold a new meeting. If another organization took its place, use that one`); }
}

/**
 * Resolves a DID to an organization, or null when the Foundation does not know it. Throws OrganizationRetiredError when
 * the organization no longer exists, and OrganizationLookupUnavailableError when it cannot tell.
 */
export interface OrganizationLookup { resolve(did: string): Promise<OrganizationInfo | null> }

/**
 * The organization a new meeting names. With a Foundation, it must know the DID. Without one, the DID is kept as given
 * and has no name.
 */
export async function requireOrganization(did: string, lookup?: OrganizationLookup): Promise<OrganizationInfo> {
  if (!lookup) return { did, name: null };
  const organization = await lookup.resolve(did);
  if (!organization) throw new Error(`The Foundation does not know the organization ${did}`);
  return organization;
}

const ORG_ENTITY = 'us.dsaslate.temp.orgEntity';
const MAX_NAME_LENGTH = 200;

/** Looks an organization up in the Foundation AppView. An organization's DID is the repository that holds its orgEntity record. */
export class FoundationOrganizationLookup implements OrganizationLookup {
  constructor(private readonly client: Pick<FoundationClient, 'listEntities'>, private readonly timeoutMs = 3_000) {}

  static forFoundation(foundationBaseUrl: string): FoundationOrganizationLookup {
    // Server-to-server read of public data: never send ambient browser credentials.
    return new FoundationOrganizationLookup(new FoundationClient(foundationBaseUrl, { credentials: 'omit' }));
  }

  async resolve(did: string): Promise<OrganizationInfo | null> {
    let entities: EntityView[];
    try {
      // `q` matches the entity URI text; the exact repository check below is what decides.
      entities = (await this.client.listEntities({ q: did, limit: 100 }, { signal: AbortSignal.timeout(this.timeoutMs) })).entities;
    } catch {
      // The Foundation error text is not shown to the caller.
      throw new OrganizationLookupUnavailableError();
    }
    const own = entities.filter((entity) => entity.entityUri.startsWith(`at://${did}/${ORG_ENTITY}/`) && entity.lifecycle !== 'tombstoned');
    if (own.length === 0) return null;
    const current = own.filter(({ lifecycle }) => lifecycle !== 'archived' && lifecycle !== 'superseded');
    if (current.length === 0) throw new OrganizationRetiredError(did, own.some(({ lifecycle }) => lifecycle === 'superseded') ? 'superseded' : 'archived');
    const name = current.map((entity) => entity.profile?.displayName?.trim()).find((value): value is string => !!value);
    return { did, name: name ? name.slice(0, MAX_NAME_LENGTH) : null };
  }
}
