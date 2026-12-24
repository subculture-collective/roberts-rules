import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// Foundation sign-in end to end (ADR 0009) against the local dsa-proto suite stack.
// Run `make suite-up` in dsa-proto, then `make suite-up suite-test` here.
// `make pilot-test-signin` runs the same tests against staging, with fixtures made over SSH.

interface Fixture { meetingId: string; meetingUrl: string; enrollments: Record<'chair' | 'secretary' | 'delegate' | 'observer', string> }

const origin = process.env.SUITE_ORIGIN ?? 'https://meetings.slate.localtest.me:9443';
const remoteHost = process.env.STAGING_REMOTE_HOST;
const handle = process.env.SUITE_HANDLE ?? 'registry.test';
// The suite stack's disposable root account: LOCAL_ROOT_PASSWORD in dsa-proto's deploy/local/docker-compose.yml.
const password = process.env.SUITE_PASSWORD ?? 'local-integration-password';
const execute = promisify(execFile);
const contexts: BrowserContext[] = [];
let fixture: Fixture | undefined;

async function make(target: 'suite-fixture' | 'suite-fixture-cleanup', meetingId?: string): Promise<string> {
  try {
    if (remoteHost) {
      const path = process.env.STAGING_REMOTE_PATH ?? '';
      if (!/^[\w.@-]+$/.test(remoteHost) || !/^[\w./-]+$/.test(path) || !/^[0-9a-f-]*$/.test(meetingId ?? '')) throw new Error('invalid remote fixture argument');
      const command = `cd ${path} && make --no-print-directory ${target.replace('suite', 'pilot')} MEETING_ID=${meetingId ?? ''}`;
      return (await execute('ssh', [remoteHost, command])).stdout;
    }
    return (await execute('make', ['--no-print-directory', target,...(meetingId ? [`MEETING_ID=${meetingId}`] : [])], { cwd: process.cwd() })).stdout;
  } catch (error) {
    // Child stdout can contain raw enrollment credentials, so never attach it to failures.
    throw new Error(`${target} failed: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown failure'}`);
  }
}

test.beforeEach(async () => {
  const document = (await make('suite-fixture')).trim().split('\n').at(-1);
  if (!document) throw new Error('fixture command returned no JSON document');
  fixture = JSON.parse(document) as Fixture;
  if (new URL(fixture.meetingUrl).origin !== origin) throw new Error('fixture is not for the suite origin');
});
test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  if (fixture) await make('suite-fixture-cleanup', fixture.meetingId);
  fixture = undefined;
});

async function newPage(browser: import('@playwright/test').Browser): Promise<Page> {
  const context = await browser.newContext(); contexts.push(context); return context.newPage();
}

/** Signs the test account in on the PDS pages the Foundation redirects to, then waits for the return. */
async function completeFoundationSignIn(page: Page): Promise<void> {
  await page.waitForURL((url) => url.origin !== origin);
  const passwordField = page.getByRole('textbox', { name: 'Password' });
  const consent = page.getByRole('button', { name: /^(Accept|Authorize|Allow)$/ });
  await expect(passwordField.or(consent)).toBeVisible({ timeout: 30_000 });
  if (await passwordField.isVisible()) {
    await passwordField.fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await consent.click({ timeout: 30_000 });
  await page.waitForURL((url) => url.origin === origin, { timeout: 30_000 });
}

function sessionResponse(page: Page) {
  return page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/session') && response.request().method() === 'POST');
}

test('links a seat while redeeming a token, then signs in with the DSA handle after the cookie is gone', async ({ browser }) => {
  const page = await newPage(browser);
  const meetingUrl = fixture!.meetingUrl;
  await page.goto(`${meetingUrl}#token=${fixture!.enrollments.delegate}`);
  await page.getByLabel('DSA handle to link (optional)').fill(handle);
  const linked = sessionResponse(page);
  await page.getByRole('button', { name: 'Enter and link handle' }).click();
  await completeFoundationSignIn(page);
  expect((await linked).status()).toBe(201);
  await expect(page.getByText(/^In session\./)).toBeVisible();
  expect(page.url()).toBe(meetingUrl);
  expect(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).toEqual({ local: {}, session: {} });

  // Lose the meeting session; the token is spent, so only the linked handle can get back in.
  await page.context().clearCookies({ name: 'rr_meeting_session' });
  await page.reload();
  await page.getByText('Other ways to get in').click();
  await page.getByLabel('DSA handle', { exact: true }).fill(handle);
  const signedIn = sessionResponse(page);
  await page.getByRole('button', { name: 'Sign in with DSA handle' }).click();
  await completeFoundationSignIn(page);
  const response = await signedIn;
  expect(response.status()).toBe(201);
  expect(await response.json()).toEqual({ meetingId: fixture!.meetingId, actorId: 'delegate-1', role: 'delegate', expiresAt: expect.any(String) });
  await expect(page.getByText(/^In session\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask to speak for' })).toBeVisible();
  expect(page.url()).toBe(meetingUrl);
  const cookie = (await page.context().cookies(`${origin}/api/meetings/${fixture!.meetingId}/session`)).find((value) => value.name === 'rr_meeting_session');
  expect(cookie).toMatchObject({ path: `/api/meetings/${fixture!.meetingId}`, httpOnly: true, secure: true, sameSite: 'Strict' });
  expect(cookie!.expires - Date.now() / 1000).toBeGreaterThan(29 * 60);
});

test('refuses a DSA handle without a seat', async ({ browser }) => {
  const page = await newPage(browser);
  const meetingUrl = fixture!.meetingUrl;
  await page.goto(meetingUrl);
  await page.getByText('Other ways to get in').click();
  await page.getByLabel('DSA handle', { exact: true }).fill(handle);
  const refused = sessionResponse(page);
  await page.getByRole('button', { name: 'Sign in with DSA handle' }).click();
  await completeFoundationSignIn(page);
  const response = await refused;
  expect(response.status()).toBe(401);
  expect(await response.text()).toBe('{"error":"IDENTITY_INVALID"}');
  await expect(page.getByText('That DSA handle cannot enter this meeting. Enter with your token to link it to your seat.')).toBeVisible();
  expect(page.url()).toBe(meetingUrl);
});
