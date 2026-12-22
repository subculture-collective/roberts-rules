import type { RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './db.js';
import { MeetingService } from './meeting-service.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
const id = '00000000-0000-4000-8000-000000000020';
const profile: RulesProfile = { id: 'standard', version: 1, quorum: { type: 'fixed', minimum: 1 }, debate: { defaultDurationSeconds: 300 }, voteMethods: ['counted'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] } };
const chair = { actorId: 'chair-1', role: 'chair' as const };

integration('MeetingService', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const service = new MeetingService(pool);
  beforeAll(async () => { await migrate(pool); await pool.query('TRUNCATE command_decisions, meeting_events, meetings CASCADE'); await service.createMeeting(id, profile); });
  afterAll(async () => pool.end());

  it('decides, stores, and replays an initialized meeting idempotently', async () => {
    const input = { meetingId: id, commandId: 'initialize-1', expectedVersion: 0, command: { type: 'InitializeMeeting' as const, meetingId: id } };
    const first = await service.submitCommand(chair, input);
    expect(first.accepted).toBe(true);
    expect(await service.submitCommand(chair, input)).toEqual(first);
    expect((await service.snapshot(id)).state.version).toBe(1);
  });

  it('rejects reuse of a command ID with different content', async () => {
    await expect(service.submitCommand(chair, { meetingId: id, commandId: 'initialize-1', expectedVersion: 1, command: { type: 'OpenMeeting' } })).rejects.toMatchObject({ code: 'COMMAND_ID_CONFLICT' });
  });

  it('serializes same-version commands so one becomes stale', async () => {
    const results = await Promise.all([
      service.submitCommand(chair, { meetingId: id, commandId: 'open-1', expectedVersion: 1, command: { type: 'OpenMeeting' } }),
      service.submitCommand(chair, { meetingId: id, commandId: 'open-2', expectedVersion: 1, command: { type: 'OpenMeeting' } }),
    ]);
    expect(results.filter((result) => result.accepted)).toHaveLength(1);
    expect(results.find((result) => !result.accepted)).toMatchObject({ code: 'STALE_VERSION' });
  });

  it('durably deduplicates rejections without appending events', async () => {
    const input = { meetingId: id, commandId: 'observer-adjourn', expectedVersion: 2, command: { type: 'AdjournMeeting' as const } };
    const first = await service.submitCommand({ actorId: 'observer-1', role: 'observer' }, input);
    expect(first).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' });
    expect(await service.submitCommand({ actorId: 'observer-1', role: 'observer' }, input)).toEqual(first);
    expect((await service.snapshot(id)).state.version).toBe(2);
  });

  it('stores the organization at creation and reads it back with no Foundation involved', async () => {
    const orgMeeting = '00000000-0000-4000-8000-000000000021';
    await service.createMeeting(orgMeeting, profile, { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', name: 'Example Chapter' });
    expect(await service.organization(orgMeeting)).toEqual({ did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', name: 'Example Chapter' });
    // The meeting itself keeps working whatever the Foundation does: commands need no organization data.
    expect((await service.snapshot(orgMeeting)).state.version).toBe(0);
    expect(await service.organization(id)).toBeNull();
    await expect(service.organization('00000000-0000-4000-8000-000000000098')).rejects.toMatchObject({ code: 'MEETING_NOT_FOUND' });
  });

  describe('with a clock and a second reader', () => {
    const other = '00000000-0000-4000-8000-000000000022';
    let clock = '2026-12-22T19:00:00.000Z';
    const clocked = new MeetingService(pool, () => new Date(clock));
    let sent = 0;
    const submit = (from: MeetingService, principal: Parameters<MeetingService['submitCommand']>[0], expectedVersion: number, command: Parameters<MeetingService['submitCommand']>[1]['command']) =>
      from.submitCommand(principal, { meetingId: other, commandId: `clocked-${sent += 1}`, expectedVersion, command });

    it('sets event times itself and never lets them go backwards', async () => {
      await clocked.createMeeting(other, { ...profile, quorum: { type: 'fixed', minimum: 2 } });
      await submit(clocked, chair, 0, { type: 'InitializeMeeting', meetingId: other });
      clock = '2026-12-22T18:00:00.000Z';
      await submit(clocked, chair, 1, { type: 'CheckInParticipant', participantId: 'member-1', participantRole: 'delegate' });
      clock = '2026-12-22T19:05:00.000Z';
      await submit(clocked, chair, 1, { type: 'CheckInParticipant', participantId: 'member-2', participantRole: 'delegate' });
      expect((await clocked.loadAfter(other, 0)).map((event) => event.occurredAt)).toEqual([
        '2026-12-22T19:00:00.000Z', '2026-12-22T19:00:00.000Z', '2026-12-22T19:05:00.000Z', '2026-12-22T19:05:00.000Z']);
    });

    it('sees what another process appended', async () => {
      const second = new MeetingService(pool);
      expect((await second.snapshot(other)).state.version).toBe(4);
      expect((await submit(clocked, chair, 4, { type: 'OpenMeeting' })).accepted).toBe(true);
      const snapshot = await second.snapshot(other);
      expect(snapshot).toMatchObject({ state: { version: 5, phase: 'open', processedCommands: {} }, profile: { quorum: { minimum: 2 } } });
      expect((await clocked.snapshot(other)).state).toEqual(snapshot.state);
    });

    it('starts again from the journal when the journal it had read is gone', async () => {
      await pool.query('DELETE FROM meeting_events WHERE meeting_id=$1 AND aggregate_version>2', [other]);
      await pool.query('UPDATE meetings SET aggregate_version=2 WHERE id=$1', [other]);
      expect((await clocked.snapshot(other)).state).toMatchObject({ version: 2, phase: 'initialized' });
      expect((await submit(clocked, chair, 2, { type: 'CheckInParticipant', participantId: 'member-3', participantRole: 'delegate' })).accepted).toBe(true);
    });

    it('keeps nothing from a command whose transaction failed', async () => {
      const before = (await clocked.snapshot(other)).state.version;
      const open = { meetingId: other, commandId: 'refused', expectedVersion: before, command: { type: 'OpenMeeting' as const } };
      await pool.query("ALTER TABLE command_decisions ADD CONSTRAINT refuse_for_test CHECK (command_id <> 'refused')");
      try { await expect(clocked.submitCommand(chair, open)).rejects.toThrow('refuse_for_test'); }
      finally { await pool.query('ALTER TABLE command_decisions DROP CONSTRAINT refuse_for_test'); }
      expect((await clocked.snapshot(other)).state).toMatchObject({ version: before, phase: 'initialized' });
    });

    it('takes a ballot from every member who voted from the same view', async () => {
      const members = Array.from({ length: 40 }, (_, index) => `voter-${index}`);
      for (const participantId of members) await submit(clocked, chair, 0, { type: 'CheckInParticipant', participantId, participantRole: 'delegate' });
      const version = async () => (await clocked.snapshot(other)).state.version;
      const delegate = (actorId: string) => ({ actorId, role: 'delegate' as const });
      await submit(clocked, chair, await version(), { type: 'OpenMeeting' });
      await submit(clocked, delegate('voter-0'), await version(), { type: 'IntroduceMotion', motionId: 'm', text: 'Hold a picnic' });
      await submit(clocked, delegate('voter-1'), await version(), { type: 'SecondMotion', motionId: 'm' });
      await submit(clocked, chair, await version(), { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
      const seen = await version();
      const decisions = await Promise.all(members.map((actorId) => submit(clocked, delegate(actorId), seen, { type: 'CastVote', voteId: 'v', choice: 'yes' })));
      expect(decisions.filter((decision) => !decision.accepted)).toEqual([]);
      expect(Object.keys((await clocked.snapshot(other)).state.votes.v!.ballots)).toHaveLength(40);
    });
  });

  it('rejects commands for missing meetings', async () => {
    await expect(service.submitCommand(chair, { meetingId: '00000000-0000-4000-8000-000000000099', commandId: 'missing', expectedVersion: 0, command: { type: 'OpenMeeting' } })).rejects.toMatchObject({ code: 'MEETING_NOT_FOUND' });
  });
});
