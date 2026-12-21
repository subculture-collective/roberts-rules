import { readdir, readFile } from "node:fs/promises";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assertPublicArtifact } from "../src/privacy.js";
import { projectApprovedOutcome, projectMeetingManifest, projectRuleProfile } from "../src/project.js";

// ADR 0009: Foundation identity links are access credentials. No participant DID or link value
// may reach public output, even when a private source object happens to carry one.
const organizationDid = "did:plc:organization";
const meetingRef = { uri: "at://did:plc:organization/tv.subcult.experimentalManifest/3jzfcijpj2z2a", cid: "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4" };
const memberDid = fc.stringMatching(/^[a-z2-7]{24}$/).map((id) => `did:plc:${id}`);
const linkHmac = fc.stringMatching(/^[0-9a-f]{64}$/);

describe("identity link privacy", () => {
  it("never projects a participant DID or link HMAC carried by a private source", () => {
    fc.assert(fc.property(memberDid, linkHmac, fc.uuid(), (did, hmac, meetingId) => {
      const identity = { participantDid: did, identityDid: did, didHmac: hmac, identityLinks: [{ did, didHmac: hmac, participantId: "delegate-1" }] };
      const outcome = projectApprovedOutcome(
        { internalMeetingId: meetingId, privateMotionId: meetingId, motionText: "Public motion", disposition: "passed", tally: { yes: 1, no: 0, abstain: 0, voterIds: [did] }, ...identity } as never,
        { publicOutcomeId: "00000000-0000-4000-8000-000000000001", publicMotionId: "00000000-0000-4000-8000-000000000002", organizationDid, meeting: meetingRef, approvedByRole: "chair", approvedAt: "2026-07-10T20:00:00.000Z", createdAt: "2026-07-10T20:00:00.000Z", includeAggregateTally: true },
      );
      const manifest = projectMeetingManifest({ internalMeetingId: meetingId, title: "General meeting", scheduledStart: "2026-07-10T20:00:00.000Z", ...identity } as never, { publicMeetingId: "00000000-0000-4000-8000-000000000003", organizationDid, ruleProfile: meetingRef, createdAt: "2026-07-10T20:00:00.000Z" });
      const profile = projectRuleProfile({ profileId: "p", version: 1, name: "Standard", quorum: 1, debate: "open", voteMethods: ["counted"], tiePolicy: "motionFails", overrides: [], effectiveFrom: "2026-07-10T20:00:00.000Z", ...identity } as never, "2026-07-10T20:00:00.000Z");
      for (const artifact of [outcome, manifest, profile]) {
        const serialized = JSON.stringify(artifact);
        expect(serialized).not.toContain(did);
        expect(serialized).not.toContain(hmac);
        expect(serialized).not.toMatch(/did:plc:(?!organization)/);
      }
    }), { numRuns: 100 });
  });

  it.each(["did", "participantDid", "identityDid", "didHmac", "identityLinks"])("rejects an artifact that adds %s", (field) => {
    const outcome = { $type: "tv.subcult.experimentalApprovedOutcome", publicOutcomeId: "00000000-0000-4000-8000-000000000001", organizationDid, meeting: meetingRef, publicMotionId: "00000000-0000-4000-8000-000000000002", motionText: "Adopt the budget", disposition: "passed", approvedByRole: "chair", approvedAt: "2026-07-10T20:00:00.000Z", createdAt: "2026-07-10T20:00:00.000Z" };
    expect(() => assertPublicArtifact({ ...outcome, [field]: "did:plc:member" })).toThrow("PUBLIC_FIELD_FORBIDDEN");
    expect(() => assertPublicArtifact({ ...outcome, meeting: { ...meetingRef, [field]: "did:plc:member" } })).toThrow("PUBLIC_FIELD_FORBIDDEN");
  });

  it("has no publication code that reads the identity link table", async () => {
    const root = new URL("../src/", import.meta.url);
    const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = await readFile(new URL(file, root), "utf8");
      expect(source, file).not.toMatch(/meeting_identity_links|identityLink|did_hmac/i);
    }
  });
});
