// The creator and admin console end to end, as alice, bob and carol
// (site/verify/test-plan.md phase 8, P8-20 to P8-34). Ported from
// tests/manual/creator-browser.mjs. One test, because each step builds on the
// last: create and address an item, edit its rules, revoke a license, share
// from the viewer, inbox, admin (people, audit chain, revocations), add a
// person and enroll a certificate that pki/user-pki.sh issued (run in Docker,
// as an admin would), find them in the picker, remove them, revoke the item.
// Fails on any console error, CSP violation or unexpected HTTP error.
// Needs the stack up and seeded, and docker on PATH.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { FIXTURES, PKI_OUT, emails, PKI_USER_DOMAIN} from '../lib/drm.mjs';
import { api, expect, shot, test } from './fixtures';

const userPki = (...a: string[]) =>
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${resolve(PKI_OUT, '..')}:/pki`,
      '-e',
      'HOME=/tmp',
      // The managed test stack's PKI is pki/out-test (PKI_OUT), not pki/out:
      // without this the issued cert lands where the spec never looks.
      '-e',
      `PKI_OUT_DIR=${PKI_OUT.endsWith('out-test') ? 'out-test' : 'out'}`,
      '--entrypoint',
      'sh',
      'alpine/openssl:latest',
      '/pki/user-pki.sh',
      ...a,
    ],
    { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
  );

test('P8-20 to P8-34 the console, from creating an item to removing a person', async ({
  as,
  problems,
}, testInfo) => {
  test.setTimeout(240_000);
  const title = `Browser check ${new Date().toISOString().slice(0, 16)}`;
  let itemId = '';

  // ---------------------------------------------------------------- alice
  const alice = await as('alice');

  await test.step('P8-20 My content lists items, admin sees Admin', async () => {
    await alice.goto('/content');
    await expect(
      alice.getByRole('heading', { name: 'My content' }),
    ).toBeVisible();
    await expect(alice.getByRole('link', { name: 'Admin' })).toBeVisible();
    await expect(alice.getByRole('table')).toBeVisible();
    await shot(alice, testInfo, '01-my-content');
  });

    await test.step('P8-21 create + address through the UI (text + image document)', async () => {
    await alice.getByRole('link', { name: 'New item' }).click();
    await alice.getByLabel('Title').fill(title);
    // The editor: two paragraphs, an image through Quill's image button, a third paragraph.
    const editor = alice.locator('.ql-editor');
    // Wait for the editor to be the enabled, focused surface before typing:
    // under load the click can land before Quill attaches, silently eating
    // the keystrokes and leaving "Next: rules" disabled forever (seen
    // 2026-12-21 in the full-suite timeout). The describe text below is the
    // real synchronization point - keep this wait.
    await editor.waitFor({ state: 'visible' });
    await expect(editor).toBeEditable();
    await editor.click();
    await alice.keyboard.type('First paragraph of the browser check.');
    await alice.keyboard.press('Enter');
    await alice.keyboard.type('Second paragraph, ');
    await alice.keyboard.press('Control+b');
    await alice.keyboard.type('shared later');
    await alice.keyboard.press('Control+b');
    await alice.keyboard.press('Enter');
    const chooser = alice.waitForEvent('filechooser');
    await alice.getByRole('button', { name: 'Add an image' }).click();
    await (await chooser).setFiles(join(FIXTURES, 'test-image.png'));
    await editor.locator('img').waitFor();
    await editor.press('Control+End');
    await alice.keyboard.press('Enter');
    await alice.keyboard.type('Third paragraph, kept back.');
    await expect(
      alice.getByText('Now: 3 paragraphs and 1 image.'),
    ).toBeVisible();
    await shot(alice, testInfo, '02a-editor');
    await expect(alice.getByRole('button', { name: 'Next: rules' })).toBeEnabled({ timeout: 15_000 });
    await alice.getByRole('button', { name: 'Next: rules' }).click();
    await expect(
      alice.getByRole('heading', { name: 'Devices it can be opened on' }),
    ).toBeVisible();
    await shot(alice, testInfo, '02-new-rules');
    await alice.getByRole('button', { name: 'Next: people' }).click();
    await alice.getByRole('combobox', { name: 'Person to send to' }).click();
    await alice.getByRole('option', { name: /Bob/ }).click();
    await alice.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      alice.getByRole('cell', { name: new RegExp(emails.bob().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }),
    ).toBeVisible();
    await shot(alice, testInfo, '03-new-people');
    await alice.getByRole('button', { name: 'Next: check' }).click();
    await expect(
      alice.getByText('3 paragraphs and 1 image', { exact: true }),
    ).toBeVisible();
    await alice.getByRole('button', { name: 'Encrypt and create' }).click();
    await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    itemId = alice.url().split('/').pop()!;
    await expect(
      alice.getByRole('img', { name: 'State: Active' }),
    ).toBeVisible();
    await shot(alice, testInfo, '04-item');

    const created = await api(alice, `/api/content/${itemId}`);
    const kinds: string[] = created.data.segments.map(
      (x: { kind: string }) => x.kind,
    );
    expect(created.data.contentType).toBe('document');
    expect(kinds.filter((k) => k === 'rich_text')).toHaveLength(3);
    expect(kinds).toContain('image_tile');
    expect(created.data.recipients[0]?.email).toBe(emails.bob());
  });

  await test.step('P8-22 the policy editor saves', async () => {
    // key lifetime 15 min, and let Tier D share parts
    await alice.locator('#ttl').fill('15');
    await alice.locator('#ttl').blur();
    await alice
      .getByLabel('Share a part, Any browser (Tier D)')
      .click({ force: true });
    await alice.getByRole('button', { name: 'Save changes' }).click();
    await expect(alice.getByText('Changes saved')).toBeVisible();
    const edited = await api(alice, `/api/content/${itemId}`);
    expect(edited.data.leaseTtlDefaultSeconds).toBe(900);
    expect(
      edited.data.policies.find((p: { tier: string }) => p.tier === 'D')
        .canShare,
    ).toBe(true);
  });

  // ---------------------------------------------------------------- bob
  const bob = await as('bob', { allow: [/403/, /admin role required/] });

  await test.step('P8-23 bob (addressed) gets a license', async () => {
    await bob.goto('/');
    const lic = await api(bob, '/api/license', {
      method: 'POST',
      body: { contentId: itemId, tier: 'D' },
    });
    expect(lic.status).toBe(200);
  });

  await test.step('P8-24 revoke a license from the item page', async () => {
    await alice.reload();
    await expect(
      alice.getByRole('cell', { name: 'viewer', exact: true }),
    ).toBeVisible();
    await alice
      .getByRole('row', { name: /viewer/ })
      .getByRole('button', { name: 'Revoke' })
      .click();
    await alice.getByRole('button', { name: 'Revoke license' }).click();
    await expect(alice.getByText('License revoked')).toBeVisible();
    const acc = await api(alice, `/api/content/${itemId}/access`);
    expect(acc.data.licenses[0].state).toBe('revoked');
  });

  await test.step('P8-25 a recipient shares part of it', async () => {
    // Sharing happens in the viewer: highlight text, "Share selection…". The text
    // sits in a closed shadow root, so triple-click the second paragraph by position.
    await bob.goto(`/viewer/${itemId}`);
    const surface = bob.locator('.viewer-surface');
    await surface.waitFor();
    await bob.getByRole('button', { name: 'Share with…' }).click();
    await expect(
      bob.getByRole('menuitem', { name: 'Selected text' }),
    ).toBeVisible();
    expect(
      await bob.getByRole('menuitem', { name: 'Entire document' }).count(),
      "P8-25a no 'Entire document' where the item doesn't allow it",
    ).toBe(0);
    await bob.keyboard.press('Escape');
    const box = (await surface.boundingBox())!;
    await bob.mouse.click(box.x + 120, box.y + 68, { clickCount: 3 }); // second paragraph
    await bob.getByRole('button', { name: 'Share with…' }).click();
    await bob.getByRole('menuitem', { name: 'Selected text' }).click();
    const dialog = bob.getByRole('dialog', { name: 'Share' });
    await dialog.waitFor();
    expect(
      await dialog.innerText(),
      'P8-25b the dialog names the highlighted block',
    ).toContain('block 2,');
    await dialog.locator('.p-multiselect').click();
    await bob.getByRole('option', { name: /Carol/ }).click();
    await bob.keyboard.press('Escape');
    await dialog
      .getByLabel('Note')
      .fill('Carol, the second paragraph is the one I meant.');
    await shot(bob, testInfo, '05-share');
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(
      bob.getByText(/Shared your selection with 1 person/),
    ).toBeVisible();
  });

  await test.step('P8-26 non-admin: no Admin link, admin page refuses', async () => {
    await bob.goto('/admin');
    await expect(bob.getByText('admin role required').first()).toBeVisible();
    expect(
      await bob.getByRole('navigation', { name: 'Main' }).innerText(),
    ).not.toContain('Admin');
  });

  // ---------------------------------------------------------------- carol
  await test.step("P8-27 the share shows in carol's inbox with its note", async () => {
    const carol = await as('carol');
    await carol.goto('/inbox');
    const row = carol.getByRole('row', { name: new RegExp(title) }).first();
    await row.waitFor();
    const rowText = await row.innerText();
    await shot(carol, testInfo, '06-inbox');
    expect(rowText).toMatch(/part 2/);
    expect(rowText).toMatch(/active/);
    expect(rowText).toContain('the one I meant');
  });

  // ---------------------------------------------------------------- admin
  await test.step('P8-28 admin: people, audit chain check, revocations', async () => {
    await alice.goto('/admin');
    await expect(
      alice.getByRole('cell', { name: new RegExp(emails.carol().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }),
    ).toBeVisible();
    await shot(alice, testInfo, '07-admin-people');
    await alice.getByRole('tab', { name: 'Audit log' }).click();
    await alice.getByRole('button', { name: 'Check the chain' }).click();
    // The page must give a verdict; whether the chain is intact is the API
    // suite's job (P8-18/P8-19), since a dev DB can carry an old break.
    await expect(
      alice.getByText(/(Intact: all \d+ entries|Broken at entry \d+)/),
    ).toBeVisible();
    await shot(alice, testInfo, '08-admin-audit');
    await alice.getByRole('tab', { name: 'Revocations' }).click();
    await expect(
      alice.getByRole('cell', { name: 'revoked by creator' }).first(),
    ).toBeVisible();
  });

  // ---------------------------------------------------------------- people
  const newEmail = `gus.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
  let userNumber = '';
  const enrollDialog = alice.getByRole('dialog', {
    name: /Enroll a certificate for Gus/,
  });

  await test.step('P8-31 add a person: user number and the CA command shown', async () => {
    await alice.getByRole('tab', { name: 'People' }).click();
    await alice.getByRole('button', { name: 'Add person…' }).click();
    await alice.getByLabel('Email').fill(newEmail);
    await alice.getByLabel('Display name').fill('Gus (browser check)');
    await alice
      .getByRole('button', { name: 'Add person', exact: true })
      .click();
    await enrollDialog.waitFor();
    userNumber = (await enrollDialog.locator('.user-number').innerText()).trim();
    const command = await enrollDialog.locator('.cmd code').innerText();
    await shot(alice, testInfo, '10-add-person');
    expect(userNumber).toMatch(/^[1-9]\d{6}$/);
    expect(command).toBe(String.raw`.\pki\user-pki.ps1 add ` + newEmail);
  });

  await test.step('P8-32 enroll the issued .crt; the person signs in with it', async () => {
    userPki('add', newEmail);
    await enrollDialog
      .locator('input[type="file"]')
      .setInputFiles(join(PKI_OUT, 'classical', 'users', `${newEmail}.crt`));
    await alice
      .getByRole('button', { name: 'Enroll certificate', exact: true })
      .click();
    await expect(
      alice.getByText('Certificate enrolled for Gus (browser check)'),
    ).toBeVisible();
    await expect(
      alice
        .getByRole('row')
        .filter({ hasText: newEmail })
        .getByText('Classical, valid'),
    ).toBeVisible();
    await shot(alice, testInfo, '11-enrolled');
    const gus = await as(newEmail);
    await gus.goto('/content');
    await expect(
      gus.getByRole('heading', { name: 'My content' }),
    ).toBeVisible();
  });

  await test.step("P8-33 the new person is in step 3's picker (found by user number)", async () => {
    await alice.goto('/content/new');
    await alice.getByLabel('Title').fill('Picker check (not created)');
    const pickerEditor = alice.locator('.ql-editor');
    await pickerEditor.waitFor({ state: 'visible' });
    await expect(pickerEditor).toBeEditable();
    await pickerEditor.click();
    await alice.keyboard.type('Only to reach the people step.');
    await expect(alice.getByRole('button', { name: 'Next: rules' })).toBeEnabled({ timeout: 15_000 });
    await alice.getByRole('button', { name: 'Next: rules' }).click();
    await alice.getByRole('button', { name: 'Next: people' }).click();
    await alice.getByRole('combobox', { name: 'Person to send to' }).click();
    await alice
      .getByRole('searchbox')
      .or(alice.locator('.p-select-filter'))
      .first()
      .fill(userNumber);
    await expect(
      alice.getByRole('option', { name: /Gus \(browser check\)/ }),
    ).toBeVisible();
    await shot(alice, testInfo, '12-picker');
    await alice.keyboard.press('Escape');
  });

  await test.step('P8-34 remove the person: disabled, CA command shown, not a recipient', async () => {
    await alice.goto('/admin');
    await alice.getByTestId(`remove-${newEmail}`).click();
    await alice.getByRole('button', { name: 'Remove', exact: true }).click();
    const banner = alice.getByRole('status').filter({ hasText: 'removed.' });
    await banner.waitFor();
    const command = await banner.locator('.cmd code').innerText();
    await shot(alice, testInfo, '13-removed');
    userPki('remove', newEmail);
    const directory = await api(alice, '/api/users/directory');
    expect(command).toBe(String.raw`.\pki\user-pki.ps1 remove ` + newEmail);
    expect(
      directory.data.some((d: { email: string }) => d.email === newEmail),
    ).toBe(false);
  });

  // ---------------------------------------------------------------- revoke item
  await test.step('P8-29 revoke the item; its share goes too', async () => {
    await alice.goto(`/content/${itemId}`);
    await alice.getByRole('button', { name: 'Revoke item…' }).click();
    await alice
      .getByRole('button', { name: 'Revoke item', exact: true })
      .click();
    await expect(
      alice.getByRole('img', { name: 'State: Revoked' }),
    ).toBeVisible();
    await shot(alice, testInfo, '09-revoked');
    const after = await api(alice, `/api/content/${itemId}/access`);
    expect(
      after.data.shares.every((s: { state: string }) => s.state === 'revoked'),
    ).toBe(true);
  });

  expect(
    problems,
    'P8-30 no console errors, CSP violations or HTTP errors',
  ).toEqual([]);
});
