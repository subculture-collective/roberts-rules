import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const databaseUrl=process.env.E2E_DATABASE_URL??'postgres://roberts_rules:change-me@127.0.0.1:55433/roberts_rules?sslmode=disable';
const origin='http://127.0.0.1:4173';
// Enrollment values are credentials. Never persist browser artifacts from this suite.
test.use({trace:'off',screenshot:'off',video:'off'});
let fixture:DevFixture;
const contexts:BrowserContext[]=[];
interface DevFixture{meetingId:string;meetingUrl:string;enrollments:Record<'chair'|'secretary'|'delegate'|'observer',string>}
const execute=promisify(execFile);
const fixtureEnv={...process.env,DATABASE_URL:databaseUrl,CONFIRM_DEV_FIXTURE:'local-only',DEV_WEB_ORIGIN:origin};
async function createFixture():Promise<DevFixture>{const {stdout}=await execute('pnpm',['--silent','--filter','@subculture/roberts-rules-api','dev:fixture'],{cwd:process.cwd(),env:fixtureEnv});return JSON.parse(stdout.trim().split('\n').at(-1)!) as DevFixture;}
async function cleanupFixture(meetingId:string):Promise<void>{await execute('pnpm',['--silent','--filter','@subculture/roberts-rules-api','dev:fixture:cleanup',meetingId],{cwd:process.cwd(),env:fixtureEnv});}

test.beforeEach(async()=>{fixture=await createFixture();});
test.afterEach(async()=>{await Promise.all(contexts.splice(0).map((context)=>context.close()));await cleanupFixture(fixture.meetingId);});

async function enter(browser: Browser, role: keyof DevFixture['enrollments']): Promise<Page> {
  const context = await browser.newContext(); contexts.push(context);
  const page = await context.newPage();
  await page.goto(fixture.meetingUrl);
  await page.getByLabel('Enrollment token').fill(fixture.enrollments[role]);
  await page.getByRole('button', { name: 'Enter meeting' }).click();
  await expect(phase(page, 'In session')).toBeVisible();
  return page;
}
const phase = (page: Page, name: 'Not started' | 'In session' | 'In recess') => page.getByText(new RegExp(`^${name}\\.`));

test('rejects an invalid enrollment, restores a valid session on reload, and keeps the token ephemeral', async ({ page }) => {
  await page.goto(fixture.meetingUrl);
  const enterWith = async (token: string) => { await page.getByLabel('Enrollment token').fill(token); await page.getByRole('button', { name: 'Enter meeting' }).click(); };
  await enterWith('invalid-enrollment-token-long-enough');
  await expect(page.getByText('Enrollment token is invalid or expired.')).toBeVisible();
  const token = fixture.enrollments.chair;
  await enterWith(token);
  await expect(page.getByRole('button', { name: 'Recess' })).toBeVisible();
  expect(page.url()).not.toContain(token);
  expect(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).toEqual({ local: {}, session: {} });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Recess' })).toBeVisible();
});

test('lets the chair in by a personal link, once, to a meeting an operator created', async ({ browser }) => {
  const { stdout } = await execute('pnpm', ['--silent', '--filter', '@subculture/roberts-rules-api', 'meeting:create', '--title', 'December general meeting', '--chair', 'Rosa', '--secretary', 'Eugene', '--quorum', '2'], { cwd: process.cwd(), env: { ...fixtureEnv, APP_ORIGIN: origin } });
  const link = stdout.match(/^chair \(Rosa\): (\S+)$/m)![1]!;
  const open = async () => { const context = await browser.newContext(); contexts.push(context); const page = await context.newPage(); await page.goto(link); await page.getByRole('button', { name: 'Enter meeting' }).click(); return page; };
  try {
    const chair = await open();
    await expect(chair.getByRole('heading', { name: 'December general meeting' })).toBeVisible();
    await expect(phase(chair, 'Not started')).toBeVisible();
    expect(chair.url()).toBe(link.split('#')[0]);
    // The same link again, in the same tab: the browser only changes the address, and the person is still signed in.
    await chair.evaluate((address) => { window.location.href = address; }, link);
    await chair.getByRole('button', { name: 'Enter meeting' }).click();
    await expect(phase(chair, 'Not started')).toBeVisible();
    const stranger = await open();
    await expect(stranger.getByText('This link was already used, or it expired. Ask for a new one.')).toBeVisible();
  } finally { await cleanupFixture(link.match(/meetings\/([0-9a-f-]+)/)![1]!); }
});

test('takes a motion from debate to a recorded vote on every screen', async ({ browser, browserName }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile-safari', 'multi-context synchronization runs in desktop browsers');
  test.skip(browserName === 'webkit' && process.env.CI === 'true', 'multi-context timing is exercised in Chromium and Firefox');
  const chair = await enter(browser, 'chair'); const delegate = await enter(browser, 'delegate'); const observer = await enter(browser, 'observer');
  await expect(observer.getByRole('region', { name: 'Run the meeting' })).toHaveCount(0);
  await delegate.getByRole('button', { name: 'Ask to speak for' }).click();
  await chair.getByRole('button', { name: 'Call on delegate-1' }).click();
  await expect(observer.getByText(/delegate-1 is speaking for: 0:\d\d of 2:00/)).toBeVisible();
  await chair.getByRole('button', { name: 'Open a vote' }).click();
  await chair.getByRole('button', { name: 'Open voting' }).click();
  await delegate.getByText('Yes', { exact: true }).click();
  await delegate.getByRole('button', { name: 'Cast my vote' }).click();
  await expect(delegate.getByText('You voted: Yes.')).toBeVisible();
  await expect(observer.getByText('1 of 2 have voted')).toBeVisible();
  await expect(observer.getByRole('button', { name: 'Cast my vote' })).toHaveCount(0);
  await chair.getByRole('button', { name: 'Close voting' }).click();
  await chair.getByRole('button', { name: 'Announce the result' }).click();
  await chair.getByRole('button', { name: 'Finish this motion' }).click();
  await expect(observer.getByRole('region', { name: 'Decided so far' }).getByText('Adopted: 1 yes, 0 no, 0 abstaining')).toBeVisible();
  await chair.getByRole('button', { name: 'Recess' }).click();
  for (const page of [delegate, observer]) await expect(phase(page, 'In recess')).toBeVisible();
});

test('catches up after an offline interval and revokes the session on leaving', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'reconnect transport scenario runs once in Chromium');
  const chair = await enter(browser, 'chair'); const observer = await enter(browser, 'observer');
  await observer.context().setOffline(true);
  await chair.getByRole('button', { name: 'Recess' }).click();
  await expect(phase(chair, 'In recess')).toBeVisible();
  await observer.context().setOffline(false);
  await expect(phase(observer, 'In recess')).toBeVisible({ timeout: 15_000 });
  await observer.getByRole('button', { name: 'Leave' }).click();
  await observer.getByRole('button', { name: 'Leave the meeting' }).click();
  await expect(observer.getByLabel('Enrollment token')).toBeVisible();
  await observer.reload();
  await expect(observer.getByLabel('Enrollment token')).toBeVisible();
});

test('shows the live floor on a phone without browser errors or horizontal overflow', async ({ browser }) => {
  const page = await enter(browser, 'chair');
  const errors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('button', { name: 'Open a vote' }).click();
  await page.getByLabel('How to vote').selectOption('weighted');
  const { viewport, content } = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(content).toBeLessThanOrEqual(viewport);
  expect(errors).toEqual([]);
});
