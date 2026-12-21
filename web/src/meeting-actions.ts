import type { Decision, MeetingCommand, MeetingRole } from '@subculture/roberts-rules-meeting-domain';

export class MeetingActionError extends Error { constructor(readonly code: string) { super(code); } }
export interface ActionState{status:'idle'|'pending'|'error';error?:string}
export interface SessionInfo{meetingId:string;actorId:string;role:MeetingRole}
export interface IdentityProof{code:string;verifier:string}
/** The organization stored with the meeting. `name` is null when it was not resolved or the meeting has none. */
export interface OrganizationInfo{did:string|null;name:string|null}
export type IdentityConfig={enabled:false}|{enabled:true;foundationBaseUrl:string}

export class MeetingActionClient {
  private state:ActionState={status:'idle'};private readonly listeners=new Set<(state:ActionState)=>void>();
  constructor(private readonly apiBase:string,private readonly meetingId:string,private readonly refreshSnapshot:()=>Promise<void>,private readonly fetcher:typeof fetch=(input,init)=>fetch(input,init),private readonly id:()=>string=()=>crypto.randomUUID(),private readonly now:()=>string=()=>new Date().toISOString()){}
  subscribe(listener:(state:ActionState)=>void):()=>void{this.listeners.add(listener);listener(this.state);return()=>this.listeners.delete(listener)}
  private update(state:ActionState){this.state=state;for(const listener of this.listeners)listener(state)}
  async current():Promise<SessionInfo>{const response=await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/session`,{credentials:'include'});if(!response.ok)throw new MeetingActionError((await this.errorCode(response))??`HTTP_${response.status}`);return response.json() as Promise<SessionInfo>}
  redeem(enrollmentToken:string,identityProof?:IdentityProof):Promise<SessionInfo & {expiresAt:string}>{return this.createSession(identityProof?{enrollmentToken,identityProof}:{enrollmentToken},'ENROLLMENT_FAILED')}
  /** Signs in with a Foundation identity proof alone; the server answers 401 IDENTITY_INVALID for every refusal. */
  signIn(identityProof:IdentityProof):Promise<SessionInfo & {expiresAt:string}>{return this.createSession({identityProof},'IDENTITY_INVALID')}
  /** Display-only. Any failure reads as no organization, so the meeting stays usable. */
  async organization():Promise<OrganizationInfo>{const none={did:null,name:null};try{const response=await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/organization`,{credentials:'include'});if(!response.ok)return none;const value=await response.json() as {did?:unknown;name?:unknown};return{did:typeof value.did==='string'?value.did:null,name:typeof value.name==='string'&&value.name?value.name:null}}catch{return none}}
  async identityConfig():Promise<IdentityConfig>{try{const response=await this.fetcher(`${this.apiBase}/api/identity/config`,{credentials:'same-origin'});if(!response.ok)return{enabled:false};const value=await response.json() as {enabled?:unknown;foundationBaseUrl?:unknown};return value.enabled===true&&typeof value.foundationBaseUrl==='string'?{enabled:true,foundationBaseUrl:value.foundationBaseUrl}:{enabled:false};}catch{return{enabled:false}}}
  private async createSession(body:object,fallback:string):Promise<SessionInfo & {expiresAt:string}>{this.update({status:'pending'});try{
    const response=await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/session`,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw new MeetingActionError((await this.errorCode(response))??fallback);const result=await response.json();this.update({status:'idle'});return result;}catch(error){this.update({status:'error',error:error instanceof MeetingActionError?error.code:'REQUEST_FAILED'});throw error;}
  }
  async submit(command:MeetingCommand,expectedVersion:number):Promise<Decision>{this.update({status:'pending'});try{
    const response=await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/commands`,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({commandId:this.id(),expectedVersion,occurredAt:this.now(),command})});
    if(!response.ok)throw new MeetingActionError((await this.errorCode(response))??`HTTP_${response.status}`);
    const decision=await response.json() as Decision;if(!decision.accepted&&decision.code==='STALE_VERSION')await this.refreshSnapshot();this.update({status:'idle'});return decision;}catch(error){this.update({status:'error',error:error instanceof MeetingActionError?error.code:'REQUEST_FAILED'});throw error;}
  }
  async revoke():Promise<void>{const response=await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/session`,{method:'DELETE',credentials:'include'});if(!response.ok)throw new MeetingActionError((await this.errorCode(response))??`HTTP_${response.status}`);this.update({status:'idle'})}
  private async errorCode(response:Response):Promise<string|undefined>{try{return (await response.json() as {error?:string}).error}catch{return undefined}}
}
