import { randomUUID } from 'node:crypto';
import { validateRulesProfile, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTransaction } from './db.js';
import { createEnrollmentToken } from './enrollment-cli.js';
import { MeetingService } from './meeting-service.js';
import { PostgresMeetingStore } from './meeting-store.js';
import { requireOrganization, type OrganizationLookup } from './organization.js';
import { PostgresSessionStore } from './session-store.js';

/** Ordinary chapter rules: a majority decides, two thirds where the chair asks for it, and a tie fails. */
export function defaultRules(quorum: number): RulesProfile {
  return {
    id: 'default', version: 1, quorum: { type: 'fixed', minimum: quorum }, debate: { defaultDurationSeconds: 600, speakerSeconds: 120 },
    voteMethods: ['counted', 'rollCall', 'plurality', 'rankedChoice'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' },
    thresholds: { 'two-thirds': { numerator: 2, denominator: 3, basis: 'votesCast' } }, tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] },
  };
}

/** What a name looks like, to tell whether two people gave the same one. Invisible characters do not count, though some scripts need them. */
export const nameKey = (name: string) => name.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** A name as others will read it: one line that shows something, without the characters that reorder text. */
export const personName = z.string().transform((name) => name.normalize('NFC').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1).max(100).regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u, 'has characters that cannot be shown').refine((name) => /[\p{L}\p{N}]/u.test(nameKey(name)), 'needs a letter or a number'));
const setupSchema = z.object({
  title: z.string().trim().min(1).max(200),
  chair: personName,
  secretary: personName,
  organization: z.string().max(256).regex(/^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/, 'must be a DID, such as did:plc:…').optional(),
  linkHours: z.number().int().min(1).max(168).default(24),
}).strict();
export type MeetingSetup = z.input<typeof setupSchema> & { rules: unknown };

/** `officers` holds one personal link each. A link carries a credential, so it goes to that person only. */
export interface NewMeeting { meetingId: string; meetingUrl: string; officers: { role: 'chair' | 'secretary'; name: string; url: string }[]; linksExpireAt: string }

/** Creates a meeting that is ready to open, with a chair and a secretary who can each enter by a personal link (ADR 0013). */
export async function setUpMeeting(pool: Pool, origin: string, setup: MeetingSetup, organizations?: OrganizationLookup, now = new Date()): Promise<NewMeeting> {
  const { rules, ...rest } = setup;
  const profile = validateRulesProfile(rules);
  const { title, chair, secretary, organization: did, linkHours } = setupSchema.parse(rest);
  const organization = did ? await requireOrganization(did, organizations) : undefined;
  const meetingId = randomUUID();
  const meetingUrl = `${origin}/meetings/${meetingId}`;
  const linksExpireAt = new Date(now.getTime() + linkHours * 3_600_000).toISOString();
  const service = new MeetingService(pool);
  return withTransaction(pool, async (client) => {
    const store = new PostgresMeetingStore(client);
    await store.createMeeting(meetingId, profile, { title, organization });
    const decision = await service.submitWithin(client, { actorId: 'operator', role: 'administrator' }, { meetingId, commandId: randomUUID(), expectedVersion: 0, command: { type: 'InitializeMeeting', meetingId } });
    if (!decision.accepted) throw new Error(decision.explanation);
    const officers: NewMeeting['officers'] = [];
    for (const [role, name] of [['chair', chair], ['secretary', secretary]] as const) {
      const participantId = `${role}-1`;
      await store.setName(meetingId, participantId, name);
      const token = await createEnrollmentToken(new PostgresSessionStore(client), { meetingId, participantId, role, expiresAt: linksExpireAt });
      officers.push({ role, name, url: `${meetingUrl}#token=${token}` });
    }
    return { meetingId, meetingUrl, officers, linksExpireAt };
  });
}
