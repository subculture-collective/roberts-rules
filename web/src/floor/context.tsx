import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MeetingInfo } from '../meeting-client';
import { permits, type MeetingCommand, type MeetingRole, type MeetingState, type Motion, type RulesProfile, type VoteState } from '@subculture/roberts-rules-meeting-domain';

export interface Floor {
  state: MeetingState;
  profile: RulesProfile;
  info: MeetingInfo;
  me: { actorId: string; role: MeetingRole };
  /** The motion being decided now, which is an amendment while one is pending. */
  question: Motion | undefined;
  /** The vote on that motion, open or finished. */
  vote: VoteState | undefined;
  /** No action can be sent now: one is on its way, or the connection is down. */
  disabled: boolean;
  /** Asks the meeting's own rules. The interface offers only what this allows. */
  may(command: MeetingCommand): boolean;
  /** Sends a command, and answers whether the meeting accepted it. */
  send(command: MeetingCommand): Promise<boolean>;
  /** What to call someone. `self` is the word for the person looking at the page. */
  name(participantId: string, self?: string): string;
  clockOffset: number;
}
export type FloorInput = Omit<Floor, 'question' | 'vote' | 'may' | 'name'>;

const FloorContext = createContext<Floor | null>(null);

export function FloorProvider({ children, ...input }: FloorInput & { children: ReactNode }) {
  const { state, profile, info, me } = input;
  const derived = useMemo(() => {
    const id = state.motionStack.at(-1);
    return {
      question: id ? state.motions[id] : undefined,
      vote: Object.values(state.votes).find((vote) => vote.motionId === id),
      may: (command: MeetingCommand) => permits(profile, state, me, command).accepted,
      name: (participantId: string, self = 'You') => participantId === me.actorId ? self : info.names[participantId] ?? participantId,
    };
  }, [state, profile, info, me]);
  return <FloorContext value={{ ...input, ...derived }}>{children}</FloorContext>;
}

export function useFloor(): Floor {
  const floor = useContext(FloorContext);
  if (!floor) throw new Error('useFloor needs a FloorProvider');
  return floor;
}

/** The server's time, updated every second. */
export function useServerTime(): number {
  const { clockOffset } = useFloor();
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  return now + clockOffset;
}
