// Ende-zu-Ende-Test MK Abnahme: Handy-Ansicht, ganzer Ablauf, PDF, Offline, Sicherung
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.env.BASE || 'http://localhost:8765/abnahme-app/';
const OUT = process.env.OUT || '/tmp/abnahme-out';
const FOTOS = process.env.FOTOS || '/tmp';
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const ok = (name, cond, extra = '') => { results.push([cond ? 'OK ' : 'FEHLER', name, extra]); if (!cond) process.exitCode = 1; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], acceptDownloads: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png'), fullPage: false });
  const pick = async (btnSel, files) => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(btnSel)]);
    await fc.setFiles(files);
  };

  await page.goto(BASE);
  await page.waitForSelector('text=Noch kein Projekt');
  await shot('01-start-leer');
  ok('Startseite leer lädt', true);

  // Einstellungen
  await page.click('#settingsBtn');
  await page.fill('#company', 'MK Movetica Testbetrieb');
  await page.fill('#address', 'Teststraße 1, 73635 Rudersberg');
  await page.fill('#phone', '07183 000000');
  await page.fill('#signer', 'Michael Knaut');
  await page.fill('#trade', 'Maler');
  await page.click('text=Speichern');
  await page.waitForSelector('text=Noch kein Projekt');
  ok('Firmendaten gespeichert', (await page.locator('text=Zuerst Ihre Firmendaten').count()) === 0);

  // Projekt anlegen
  await page.click('text=Erstes Projekt anlegen');
  await page.fill('#name', 'Wohnzimmer Familie Schäfer');
  await page.fill('#address', 'Hauptstraße 5, 73635 Rudersberg');
  await page.fill('#clientName', 'Jürgen Schäfer');
  await page.fill('#clientEmail', 'kunde@example.org');
  await page.fill('#scope', 'Wände und Decke streichen, Türrahmen lackieren (Angebot 2026-014)');
  await page.click('button[type=submit]');
  await page.waitForSelector('#cam');
  ok('Projekt angelegt', (await page.textContent('#title')).includes('Schäfer'));

  // Vorher-Fotos aus Galerie
  await pick('#gal', [FOTOS + '/foto1.jpg', FOTOS + '/foto2.jpg']);
  await page.waitForFunction(() => document.querySelectorAll('.photo').length === 2, null, { timeout: 15000 });
  ok('2 Vorher-Fotos gespeichert', true);
  await page.click('.photo >> nth=0');
  await page.fill('#ph-cap', 'Kratzer am Türrahmen links – schon vorhanden');
  await page.click('#ph-save');
  await page.waitForTimeout(300);
  await shot('02-fotos');

  // Zustandsprotokoll vor Arbeitsbeginn
  await page.click('[data-tab=protokolle]');
  await page.click('[data-new=bestand]');
  await page.waitForSelector('text=Zustandsprotokoll vor Arbeitsbeginn');
  await page.click('#addd');
  await page.fill('[data-di="0"] [data-k=location]', 'Türrahmen Wohnzimmer links');
  await page.fill('[data-di="0"] [data-k=description]', 'Zwei Kratzer, ca. 5 cm, im Lack');
  await page.click('[data-pick="0"]');
  await page.click('.sheet .photo >> nth=0');
  await page.click('#pk-ok');
  await page.waitForSelector('[data-di="0"] .photo');
  ok('Foto mit Schaden verknüpft', (await page.locator('[data-di="0"] .photo').count()) === 1);

  const sign = async (who, name) => {
    await page.click(`a[href$="/unterschrift/${who}"]`);
    await page.waitForSelector('#pad');
    if (name) await page.fill('#sname', name);
    const b = await page.locator('#pad').boundingBox();
    await page.mouse.move(b.x + 30, b.y + 120);
    await page.mouse.down();
    for (let i = 0; i <= 20; i++) await page.mouse.move(b.x + 30 + i * 12, b.y + 120 - Math.sin(i / 2) * 40, { steps: 2 });
    await page.mouse.up();
    await page.check('#read');
    await page.click('#ok');
    await page.waitForSelector('#withPhotos');
  };
  await sign('client');
  ok('Kundenname vorausgefüllt', (await page.locator('text=Jürgen Schäfer').count()) > 0);
  ok('Nach 1. Unterschrift Inhalt gesperrt', await page.locator('#place').isDisabled());
  await sign('contractor');
  ok('Zustandsprotokoll gesperrt + Prüfsumme', (await page.locator('.locked >> text=Prüfsumme').count()) === 1);

  // Abnahmeprotokoll
  await page.click('#back');
  await page.click('[data-new=abnahme]');
  await page.waitForSelector('#checks');
  const n = await page.locator('#checks .check').count();
  for (let i = 0; i < n; i++) await page.click(`[data-ci="${i}"][data-v="${i === 6 ? 'entfaellt' : 'ja'}"]`);
  await page.click('#addd');
  await page.fill('[data-di="0"] [data-k=location]', 'Decke über dem Fenster');
  await page.fill('[data-di="0"] [data-k=description]', 'Streifen im Anstrich sichtbar 😀 (Emoji soll im PDF nicht stören)');
  await pick('[data-shot="0"]', [FOTOS + '/foto3.jpg']);
  await page.waitForSelector('[data-di="0"] .photo');
  await page.check('input[name=result][value=vorbehalt]');
  await page.fill('#remarks', 'Nachbesserung am Montag, 8 Uhr. Schlüssel bleibt beim Kunden.');
  await page.waitForTimeout(500);
  await shot('03-abnahme-entwurf');

  // Entwurfs-PDF
  const [dl1] = await Promise.all([page.waitForEvent('download'), page.click('#pdfdl')]);
  const draft = path.join(OUT, dl1.suggestedFilename());
  await dl1.saveAs(draft);
  ok('Entwurfs-PDF heruntergeladen', /_Entwurf\.pdf$/.test(draft), path.basename(draft));

  // Reload: Daten bleiben (Autospeichern)
  await page.reload();
  await page.waitForSelector('#checks');
  ok('Mangel nach Neuladen noch da', (await page.inputValue('[data-di="0"] [data-k=location]')) === 'Decke über dem Fenster');
  ok('Bemerkung nach Neuladen noch da', (await page.inputValue('#remarks')).includes('Montag'));
  ok('Ergebnis nach Neuladen noch da', await page.isChecked('input[name=result][value=vorbehalt]'));

  await sign('client');
  await page.click(`a[href$="/unterschrift/contractor"]`);
  await page.waitForSelector('#pad');
  await page.check('#read');
  await page.click('#ok');
  ok('Leere Unterschrift wird abgelehnt', (await page.locator('#pad').count()) === 1);
  await page.click('#back');
  await sign('contractor');
  ok('Abnahmeprotokoll gesperrt', (await page.locator('.locked >> text=Prüfsumme').count()) === 1);
  ok('Felder gesperrt', await page.locator('#remarks').isDisabled());
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('04-abnahme-unterschrieben');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await shot('05-unterschriften');

  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#pdfdl')]);
  const final = path.join(OUT, dl2.suggestedFilename());
  await dl2.saveAs(final);
  ok('Fertiges PDF heruntergeladen', !/Entwurf/.test(final), path.basename(final));

  // Projektliste zeigt "Abgenommen"
  await page.goto(BASE + '#/');
  await page.waitForSelector('text=Abgenommen');
  ok('Projektliste zeigt Abgenommen', true);
  await shot('06-projekte');

  // Offline
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()) && navigator.serviceWorker.controller !== null, null, { timeout: 10000 }).catch(() => {});
  await page.reload();
  await page.waitForTimeout(800);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('text=Wohnzimmer Familie Schäfer', { timeout: 8000 }).then(() => ok('Offline: App + Daten laden', true), () => ok('Offline: App + Daten laden', false));
  await page.click('text=Wohnzimmer Familie Schäfer');
  await page.click('[data-tab=protokolle]');
  await page.click('a.card:has-text("Abnahmeprotokoll")');
  await page.waitForSelector('#pdfdl');
  const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('#pdfdl')]);
  ok('Offline: PDF erstellen', Boolean(dl3));
  await ctx.setOffline(false);

  // Sicherung: exportieren, Projekt löschen, wieder laden
  await page.goto(BASE + '#/einstellungen');
  const [dl4] = await Promise.all([page.waitForEvent('download'), page.click('#exp')]);
  const backup = path.join(OUT, 'sicherung.json');
  await dl4.saveAs(backup);
  const bj = JSON.parse(fs.readFileSync(backup, 'utf8'));
  ok('Sicherung enthält Daten', bj.projects.length === 1 && bj.protocols.length === 2 && bj.photos.length === 3, `${bj.projects.length}/${bj.protocols.length}/${bj.photos.length}`);
  await page.goto(BASE + '#/');
  await page.click('text=Wohnzimmer Familie Schäfer');
  await page.click('[data-tab=daten]');
  await page.click('#delp');
  await page.click('[data-a=yes]');
  await page.waitForSelector('text=Noch kein Projekt');
  ok('Projekt gelöscht', true);
  await page.goto(BASE + '#/einstellungen');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#imp')]);
  await fc.setFiles(backup);
  await page.click('[data-a=yes]');
  await page.waitForSelector('text=Wohnzimmer Familie Schäfer');
  const counts = await page.evaluate(async () => {
    const d = await new Promise((r) => { const q = indexedDB.open('mk-abnahme', 1); q.onsuccess = () => r(q.result); });
    const c = (s) => new Promise((r) => { const q = d.transaction(s).objectStore(s).count(); q.onsuccess = () => r(q.result); });
    return [await c('projects'), await c('protocols'), await c('photos')];
  });
  ok('Sicherung wieder geladen', counts.join() === '1,2,3', counts.join());

  // Prüfsumme nach Import unverändert
  await page.click('text=Wohnzimmer Familie Schäfer');
  await page.click('[data-tab=protokolle]');
  await page.click('a.card:has-text("Abnahmeprotokoll")');
  const hashOk = await page.evaluate(async () => {
    const id = location.hash.split('/')[2];
    const pr = await new Promise((r) => { const q = indexedDB.open('mk-abnahme', 1); q.onsuccess = () => { const g = q.result.transaction('protocols').objectStore('protocols').get(id); g.onsuccess = () => r(g.result); }; });
    return (await protocolHash(pr)) === pr.hash;
  });
  ok('Prüfsumme passt zum gespeicherten Inhalt', hashOk);

  // Freischaltung: Gratis-Version = 1 Projekt
  await page.goto(BASE + '#/');
  await page.waitForSelector('.fab');
  await page.click('.fab');
  await page.waitForSelector('text=Vollversion freischalten');
  ok('Gratis-Grenze: 2. Projekt zeigt Freischalt-Hinweis', (await page.locator('#name').count()) === 0);
  await page.click('#up-code');
  await page.waitForSelector('#code');
  const CODE = process.env.LIC_CODE || '';
  const bad = CODE.slice(0, 40) + (CODE[40] === 'A' ? 'B' : 'A') + CODE.slice(41);
  await page.fill('#code', bad);
  await page.click('#act');
  await page.waitForTimeout(300);
  ok('Veränderter Code wird abgelehnt', (await page.locator('#act').count()) === 1);
  await page.fill('#code', 'MKA-quatsch');
  await page.click('#act');
  await page.waitForTimeout(300);
  ok('Unsinniger Code wird abgelehnt', (await page.locator('#act').count()) === 1);
  await page.fill('#code', '  ' + CODE.slice(0, 50) + '\n' + CODE.slice(50) + ' ');
  await page.click('#act');
  await page.waitForSelector('text=Vollversion aktiv');
  ok('Echter Code schaltet frei (auch mit Zeilenumbruch)', true);
  await shot('08-vollversion');
  await page.goto(BASE + '#/neu');
  await page.waitForSelector('#name');
  await page.fill('#name', 'Zweites Projekt');
  await page.click('button[type=submit]');
  await page.waitForSelector('#cam');
  ok('Nach Freischaltung 2. Projekt möglich', true);
  await page.reload();
  await page.goto(BASE + '#/');
  await page.waitForSelector('text=Zweites Projekt');
  ok('Freischaltung bleibt nach Neuladen', (await page.locator('a:has-text("Gratis-Version")').count()) === 0);
  const [dl5] = await Promise.all([page.waitForEvent('download'), page.goto(BASE + '#/einstellungen').then(() => page.click('#exp'))]);
  const backup2 = path.join(OUT, 'sicherung2.json');
  await dl5.saveAs(backup2);

  // Freischalt-Link in neuem Gerät
  const ctx3 = await browser.newContext({ ...devices['Pixel 7'] });
  const p3 = await ctx3.newPage();
  p3.on('pageerror', (e) => errors.push(String(e)));
  await p3.goto(BASE + '#/freischalten/' + CODE);
  await p3.waitForSelector('text=Vollversion freigeschaltet');
  ok('Freischalt-Link funktioniert', true);
  await ctx3.close();

  // Sicherung überträgt Freischaltung auf neues Gerät
  const ctx4 = await browser.newContext({ ...devices['Pixel 7'] });
  const p4 = await ctx4.newPage();
  await p4.goto(BASE + '#/einstellungen');
  const [fc4] = await Promise.all([p4.waitForEvent('filechooser'), p4.click('#imp')]);
  await fc4.setFiles(backup2);
  await p4.click('[data-a=yes]');
  await p4.waitForSelector('text=Zweites Projekt');
  await p4.goto(BASE + '#/einstellungen');
  ok('Sicherung überträgt Vollversion', (await p4.locator('text=Vollversion aktiv').count()) === 1);
  await ctx4.close();

  // Demo-Projekt in neuem Kontext + Desktopbreite
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => errors.push(String(e)));
  await p2.goto(BASE);
  await p2.click('#demo');
  await p2.waitForSelector('text=Abnahmeprotokoll');
  ok('Beispielprojekt lädt', true);
  await p2.screenshot({ path: path.join(OUT, '07-desktop-demo.png') });

  ok('Keine JS-Fehler', errors.length === 0, errors.join(' | '));
  await browser.close();
  for (const r of results) console.log(r.join('  '));
})().catch((e) => { console.error(e); for (const r of results) console.log(r.join('  ')); process.exit(1); });
