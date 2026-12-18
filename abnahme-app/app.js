/* MK Abnahme – Projekte, Fotos, Abnahmeprotokoll mit Unterschrift.
   Läuft komplett im Browser. Alle Daten liegen in IndexedDB auf dem Gerät, nichts wird an einen Server gesendet. */
'use strict';

const APP_VERSION = '1.1.0';
const SETTINGS_KEY = 'mk-abnahme-settings';
const SHOP_URL = 'https://www.mkmovetica.de/abnahme-app.html';
const FREE_PROJECTS = 1;
// Öffentlicher Schlüssel (ECDSA P-256) zum Prüfen der Freischaltcodes. Der private Schlüssel liegt nur bei MK Movetica.
const LICENSE_PUBKEY = 'BDhffUQNeV0PoB1Zcwp-qmsexn3mCbi5HwbaVpZk78k9Bs_Wom0AltT0USxs5QLjFVvy_Uf3osNCpNM48z1FjaE';
const BLOCKED_SERIALS = []; // gesperrte Seriennummern (z. B. nach Erstattung oder Weitergabe)

/* ---------- kleine Helfer ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (iso) => (iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '');
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 2600);
}

function getSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}
function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }

/* ---------- Freischaltung (Vollversion) ---------- */
const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
let licensed = false;

/* Prüft einen Freischaltcode offline. Gibt {serial, day} zurück oder null. */
async function verifyLicense(code) {
  try {
    code = String(code || '').replace(/\s+/g, '');
    if (!/^MKA-[A-Za-z0-9_-]{90,100}$/.test(code)) return null;
    const raw = b64urlBytes(code.slice(4));
    if (raw.length !== 71 || raw[0] !== 1) return null;
    const payload = raw.slice(0, 7), sig = raw.slice(7);
    const key = await crypto.subtle.importKey('raw', b64urlBytes(LICENSE_PUBKEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, payload);
    if (!ok) return null;
    const dv = new DataView(payload.buffer);
    const serial = dv.getUint32(1), day = dv.getUint16(5);
    if (BLOCKED_SERIALS.includes(serial)) return null;
    return { serial, day };
  } catch { return null; }
}
async function refreshLicense() {
  const l = getSettings().license;
  licensed = Boolean(l && (await verifyLicense(l.code)));
  return licensed;
}
async function activateLicense(code) {
  const info = await verifyLicense(code);
  if (!info) return null;
  const s = getSettings();
  s.license = { code: String(code).replace(/\s+/g, ''), serial: info.serial, activatedAt: new Date().toISOString() };
  saveSettings(s);
  licensed = true;
  askPersist();
  return info;
}
async function canAddProject() {
  if (licensed) return true;
  const own = (await dbAll('projects')).filter((p) => !p.demo);
  return own.length < FREE_PROJECTS;
}
function showUpsell() {
  openModal(`<h2 style="margin-top:0">Vollversion freischalten</h2>
    <p>Die Gratis-Version enthält <b>${FREE_PROJECTS} Projekt</b> mit allen Funktionen. Für beliebig viele Projekte schalten Sie die Vollversion frei: einmal bezahlen, kein Abo.</p>
    <div class="btns"><a class="btn" href="${SHOP_URL}" target="_blank" rel="noopener">Vollversion kaufen</a><a class="btn ghost" href="#/einstellungen" id="up-code">Ich habe schon einen Freischaltcode</a></div>
    <p class="hint">Ihre Daten bleiben erhalten. Das Beispielprojekt zählt nicht mit.</p>`, (s) => { $('#up-code', s).onclick = () => closeModal(); });
}

/* ---------- Datenbank (IndexedDB) ---------- */
let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open('mk-abnahme', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('photos', { keyPath: 'id' }).createIndex('projectId', 'projectId');
        d.createObjectStore('protocols', { keyPath: 'id' }).createIndex('projectId', 'projectId');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}
async function op(store, mode, cb) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = cb(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = t.onabort = () => reject(t.error || new Error('Speichern fehlgeschlagen'));
  });
}
const dbGet = (s, id) => op(s, 'readonly', (st) => st.get(id));
const dbPut = (s, o) => op(s, 'readwrite', (st) => st.put(o));
const dbDel = (s, id) => op(s, 'readwrite', (st) => st.delete(id));
const dbAll = (s) => op(s, 'readonly', (st) => st.getAll());
const dbByProject = (s, pid) => op(s, 'readonly', (st) => st.index('projectId').getAll(pid));

async function deleteProjectDeep(pid) {
  const d = await db();
  const photos = await dbByProject('photos', pid);
  const prots = await dbByProject('protocols', pid);
  return new Promise((resolve, reject) => {
    const t = d.transaction(['projects', 'photos', 'protocols'], 'readwrite');
    t.objectStore('projects').delete(pid);
    photos.forEach((p) => t.objectStore('photos').delete(p.id));
    prots.forEach((p) => t.objectStore('protocols').delete(p.id));
    t.oncomplete = resolve;
    t.onerror = t.onabort = () => reject(t.error);
  });
}

let persistAsked = false;
function askPersist() {
  if (persistAsked || !navigator.storage || !navigator.storage.persist) return;
  persistAsked = true;
  navigator.storage.persist().catch(() => {});
}

/* ---------- Fachliche Vorgaben ---------- */
const PHASES = { vorher: 'Vorher', waehrend: 'Während', nachher: 'Nachher', mangel: 'Mangel/Schaden' };

const CHECK_ABNAHME = [
  'Alle beauftragten Arbeiten sind ausgeführt',
  'Gemeinsame Begehung mit dem Auftraggeber hat stattgefunden',
  'Sichtbare Mängel sind festgehalten (Ort, Beschreibung, Foto)',
  'Frist zur Beseitigung der Mängel ist vereinbart',
  'Baustelle ist aufgeräumt, Abfall ist entsorgt',
  'Unterlagen übergeben (Garantien, Pflegehinweise, Pläne)',
  'Zählerstände und Schlüsselübergabe sind notiert',
  'Fotos der fertigen Arbeit sind gemacht',
];
const CHECK_BESTAND = [
  'Gemeinsame Begehung vor Arbeitsbeginn hat stattgefunden',
  'Vorhandene Schäden sind festgehalten (Ort, Beschreibung, Foto)',
  'Angrenzende Bauteile (Böden, Türen, Fenster, Möbel) wurden angesehen',
  'Schutzmaßnahmen (Abdeckung, Abklebung) sind besprochen',
  'Zugang, Strom und Wasser sind geklärt',
];
const KINDS = {
  abnahme: { title: 'Abnahmeprotokoll', short: 'Abnahme', defects: 'Mängel', defect: 'Mangel', checks: CHECK_ABNAHME },
  bestand: { title: 'Zustandsprotokoll vor Arbeitsbeginn', short: 'Zustand vorher', defects: 'Vorhandene Schäden', defect: 'Schaden', checks: CHECK_BESTAND },
};
const RESULTS = {
  erteilt: { label: 'Abnahme erteilt', text: 'Die Leistung wird ohne Vorbehalt abgenommen.', cls: 'ok' },
  vorbehalt: { label: 'Abnahme unter Vorbehalt', text: 'Die Leistung wird abgenommen. Die oben aufgeführten Mängel bleiben vorbehalten und werden bis zur jeweils genannten Frist beseitigt.', cls: 'warn' },
  verweigert: { label: 'Abnahme verweigert', text: 'Die Abnahme wird wegen der oben aufgeführten wesentlichen Mängel verweigert.', cls: 'bad' },
};

function newProtocol(project, kind) {
  const s = getSettings();
  return {
    id: uid(), projectId: project.id, kind, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    date: today(), place: project.address || '',
    attendees: [project.clientName, s.signer || s.company].filter(Boolean).join(', '),
    scope: project.scope || '',
    checklist: KINDS[kind].checks.map((text) => ({ text, value: '' })),
    defects: [], result: kind === 'abnahme' ? 'erteilt' : '', reason: '', remarks: '',
    signatures: {}, lockedAt: '', hash: '',
  };
}
const isSigned = (p) => Boolean(p.signatures && (p.signatures.client || p.signatures.contractor));
const isLocked = (p) => Boolean(p.lockedAt);

function protocolStatus(p) {
  if (isLocked(p)) return { text: 'Unterschrieben', cls: 'ok' };
  if (isSigned(p)) return { text: 'Teilweise unterschrieben', cls: 'warn' };
  return { text: 'Entwurf', cls: '' };
}

/* Prüfsumme über den Inhalt inkl. Unterschriften – zeigt später, ob das PDF zum gespeicherten Stand passt. */
async function protocolHash(p) {
  const content = {
    id: p.id, kind: p.kind, date: p.date, place: p.place, attendees: p.attendees, scope: p.scope,
    checklist: p.checklist, defects: p.defects, result: p.result, reason: p.reason, remarks: p.remarks, signatures: p.signatures,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const shortHash = (h) => (h ? h.slice(0, 16).toUpperCase().match(/.{4}/g).join('-') : '');

/* ---------- Fotos ---------- */
async function loadBitmap(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* ältere Browser */ }
  try { return await createImageBitmap(blob); } catch { /* weiter mit <img> */ }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}
async function shrink(bitmap, max, quality) {
  const w0 = bitmap.width, h0 = bitmap.height;
  const f = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * f); c.height = Math.round(h0 * f);
  c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  return { blob, width: c.width, height: c.height };
}
async function addPhotoFiles(projectId, files, phase) {
  const ids = [];
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    const bmp = await loadBitmap(file);
    const big = await shrink(bmp, 1600, 0.82);
    const thumb = await shrink(bmp, 360, 0.7);
    if (bmp.close) bmp.close();
    const now = Date.now();
    const taken = file.lastModified && file.lastModified <= now ? file.lastModified : now;
    const rec = { id: uid(), projectId, phase, caption: '', blob: big.blob, thumb: thumb.blob, width: big.width, height: big.height, takenAt: new Date(taken).toISOString(), addedAt: new Date(now).toISOString() };
    await dbPut('photos', rec);
    ids.push(rec.id);
  }
  if (ids.length) { askPersist(); await touchProject(projectId); }
  return ids;
}
function pickFiles({ camera }) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    if (camera) inp.setAttribute('capture', 'environment'); else inp.multiple = true;
    inp.style.display = 'none';
    inp.addEventListener('change', () => { resolve(Array.from(inp.files || [])); inp.remove(); });
    document.body.appendChild(inp);
    inp.click();
  });
}

let objectUrls = [];
function objUrl(blob) { const u = URL.createObjectURL(blob); objectUrls.push(u); return u; }
function freeUrls() { objectUrls.forEach((u) => URL.revokeObjectURL(u)); objectUrls = []; }

async function touchProject(pid) {
  const p = await dbGet('projects', pid);
  if (p) { p.updatedAt = new Date().toISOString(); await dbPut('projects', p); }
}

/* ---------- Modal ---------- */
function openModal(html, onReady) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  m.onclick = (e) => { if (e.target === m) closeModal(); };
  if (onReady) onReady($('.sheet', m));
}
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
function confirmBox(text, yes = 'Ja', danger = false) {
  return new Promise((resolve) => {
    openModal(`<h2 style="margin-top:0">${esc(text)}</h2><div class="btns two"><button class="btn ghost" data-a="no">Abbrechen</button><button class="btn ${danger ? 'danger' : ''}" data-a="yes">${esc(yes)}</button></div>`, (s) => {
      s.addEventListener('click', (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        closeModal();
        resolve(a.dataset.a === 'yes');
      });
    });
  });
}

/* ---------- Router ---------- */
const view = () => $('#view');
function setBar(title, backTo) {
  $('#title').textContent = title;
  const b = $('#back');
  b.hidden = !backTo;
  b.onclick = () => { location.hash = backTo; };
  document.title = title === 'MK Abnahme' ? 'MK Abnahme – Projekte, Fotos, Abnahmeprotokoll' : title + ' – MK Abnahme';
}
async function route() {
  closeModal();
  freeUrls();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) return await renderList();
    const [a, b, c, d] = parts;
    if (a === 'neu') {
      if (!(await canAddProject())) { history.replaceState(null, '', '#/'); await renderList(); showUpsell(); return; }
      return await renderProjectForm(null);
    }
    if (a === 'einstellungen') return renderSettings();
    if (a === 'freischalten') return await renderActivate(parts.slice(1).join('/'));
    if (a === 'info') return renderInfo();
    if (a === 'p' && c === 'bearbeiten') return await renderProjectForm(b);
    if (a === 'p') return await renderProject(b, c || 'fotos');
    if (a === 'prot' && c === 'unterschrift') return await renderSign(b, d);
    if (a === 'prot') return await renderProtocol(b);
    location.hash = '';
  } catch (err) {
    console.error(err);
    view().innerHTML = `<div class="card"><h3>Da ist etwas schiefgelaufen</h3><p class="muted">${esc(err.message || err)}</p><a class="btn" href="#/">Zur Übersicht</a></div>`;
  }
}

/* ---------- Übersicht ---------- */
let installEvent = null;
async function renderList() {
  setBar('MK Abnahme', '');
  const s = getSettings();
  const projects = (await dbAll('projects')).sort((x, y) => (y.updatedAt || '').localeCompare(x.updatedAt || ''));
  const prots = await dbAll('protocols');
  const q = (renderList.q || '').toLowerCase();
  const shown = projects.filter((p) => !q || [p.name, p.clientName, p.address, p.trade].join(' ').toLowerCase().includes(q));
  const setup = !s.company ? `<a class="card" href="#/einstellungen" style="border-color:#f3d79c;background:#fffaf0"><b>Zuerst Ihre Firmendaten eintragen</b><div class="small muted">Erscheinen oben auf jedem Protokoll. Dauert 1 Minute.</div></a>` : '';
  const install = installEvent ? `<button class="btn ghost block" id="install" style="margin-bottom:12px">App auf dem Startbildschirm installieren</button>` : '';
  let body;
  if (!projects.length) {
    body = `<div class="empty"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V7zM9 7V5a1 1 0 011-1h4a1 1 0 011 1v2" stroke="#9fb0c6" stroke-width="1.6"/><path d="M9 13l2 2 4-4" stroke="#14804a" stroke-width="1.8" stroke-linecap="round"/></svg>
      <h2 style="margin-top:0">Noch kein Projekt</h2><p>Legen Sie Ihr erstes Projekt an. Machen Sie vor Arbeitsbeginn Vorher-Fotos, dann gibt es bei der Abnahme keine Diskussion über alte Kratzer.</p>
      <div class="btns"><a class="btn" href="#/neu">Erstes Projekt anlegen</a><button class="btn ghost" id="demo">Beispielprojekt ansehen</button></div></div>`;
  } else {
    body = `<input type="search" id="q" placeholder="Projekt, Kunde oder Adresse suchen" value="${esc(renderList.q || '')}" aria-label="Projekte suchen" style="margin-bottom:12px">` +
      (shown.map((p) => {
        const ps = prots.filter((x) => x.projectId === p.id);
        const done = ps.some((x) => x.kind === 'abnahme' && isLocked(x));
        const badge = done ? '<span class="badge ok">Abgenommen</span>' : ps.length ? '<span class="badge warn">Protokoll offen</span>' : '<span class="badge">Läuft</span>';
        return `<a class="card" href="#/p/${esc(p.id)}"><div class="row between"><div class="grow"><h3 class="ellipsis">${esc(p.name)}</h3>
          <div class="small muted ellipsis">${esc([p.clientName, p.address].filter(Boolean).join(' · ') || 'Keine Kundendaten')}</div></div>${badge}</div></a>`;
      }).join('') || '<p class="muted">Nichts gefunden.</p>');
  }
  view().innerHTML = `${setup}${install}<h1>Projekte</h1>${body}${projects.length ? '<a class="btn fab" href="#/neu">+ Neues Projekt</a>' : ''}
    <p class="small muted" style="margin-top:24px;text-align:center"><a href="#/info">Datenschutz und Hinweise</a> · ${licensed ? 'Vollversion' : '<a href="#/einstellungen">Gratis-Version</a>'} · Version ${APP_VERSION}</p>`;
  const qEl = $('#q');
  if (qEl) qEl.addEventListener('input', debounce(() => { renderList.q = qEl.value; renderList().then(() => { const n = $('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250));
  const demo = $('#demo');
  if (demo) demo.onclick = createDemo;
  const inst = $('#install');
  if (inst) inst.onclick = async () => { installEvent.prompt(); await installEvent.userChoice.catch(() => {}); installEvent = null; inst.remove(); };
}

async function createDemo() {
  const p = { id: uid(), name: 'Beispiel: Bad Familie Muster', clientName: 'Familie Muster', clientPhone: '', clientEmail: '', address: 'Musterweg 1, 73635 Rudersberg', trade: 'Fliesenleger', scope: 'Wandfliesen Bad 18 m², Bodenfliesen 6 m², Silikonfugen', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), demo: true };
  await dbPut('projects', p);
  const pr = newProtocol(p, 'abnahme');
  pr.result = 'vorbehalt';
  pr.checklist.forEach((c, i) => { c.value = i === 3 ? '' : 'ja'; });
  pr.defects = [{ id: uid(), location: 'Bad, Wand hinter der Tür', description: 'Eine Fliese hat einen Haarriss in der Glasur', deadline: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), photoIds: [] }];
  await dbPut('protocols', pr);
  location.hash = '#/p/' + p.id + '/protokolle';
}

/* ---------- Projekt anlegen / bearbeiten ---------- */
async function renderProjectForm(id) {
  const p = id ? await dbGet('projects', id) : null;
  if (id && !p) { location.hash = ''; return; }
  setBar(p ? 'Projekt bearbeiten' : 'Neues Projekt', p ? '#/p/' + id + '/daten' : '#/');
  const v = p || {};
  view().innerHTML = `<form id="f" class="card" novalidate>
    <label for="name">Projektname *</label><input type="text" id="name" required value="${esc(v.name)}" placeholder="z. B. Bad Familie Müller" autocomplete="off">
    <label for="trade">Gewerk</label><input type="text" id="trade" value="${esc(v.trade || getSettings().trade || '')}" placeholder="z. B. Fliesenleger, Maler, Zimmerer">
    <label for="address">Baustelle (Adresse)</label><input type="text" id="address" value="${esc(v.address)}" placeholder="Straße, PLZ Ort" autocomplete="street-address">
    <h2>Auftraggeber</h2>
    <label for="clientName">Name</label><input type="text" id="clientName" value="${esc(v.clientName)}" autocomplete="off">
    <label for="clientPhone">Telefon</label><input type="tel" id="clientPhone" value="${esc(v.clientPhone)}" autocomplete="off">
    <label for="clientEmail">E-Mail</label><input type="email" id="clientEmail" value="${esc(v.clientEmail)}" autocomplete="off">
    <h2>Auftrag</h2>
    <label for="scope">Beauftragte Leistung</label><textarea id="scope" placeholder="z. B. laut Angebot Nr. 2026-014 vom 02.12.2026">${esc(v.scope)}</textarea>
    <div class="btns"><button class="btn" type="submit">${p ? 'Speichern' : 'Projekt anlegen'}</button></div>
  </form>`;
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#name').value.trim();
    if (!name) { $('#name').focus(); toast('Bitte einen Projektnamen eingeben'); return; }
    const now = new Date().toISOString();
    const rec = Object.assign({}, p || { id: uid(), createdAt: now }, {
      name, trade: $('#trade').value.trim(), address: $('#address').value.trim(), clientName: $('#clientName').value.trim(),
      clientPhone: $('#clientPhone').value.trim(), clientEmail: $('#clientEmail').value.trim(), scope: $('#scope').value.trim(), updatedAt: now,
    });
    await dbPut('projects', rec);
    askPersist();
    toast(p ? 'Gespeichert' : 'Projekt angelegt');
    location.hash = '#/p/' + rec.id + (p ? '/daten' : '/fotos');
  });
  if (!p) $('#name').focus();
}

/* ---------- Projekt-Ansicht ---------- */
async function renderProject(id, tab) {
  const p = await dbGet('projects', id);
  if (!p) { location.hash = ''; return; }
  setBar(p.name, '#/');
  const photos = (await dbByProject('photos', id)).sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const prots = (await dbByProject('protocols', id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const tabs = [['fotos', `Fotos (${photos.length})`], ['protokolle', `Protokolle (${prots.length})`], ['daten', 'Daten']];
  let body = '';
  if (tab === 'fotos') {
    const filter = renderProject.filter || 'alle';
    const list = filter === 'alle' ? photos : photos.filter((x) => x.phase === filter);
    body = `<div class="btns two"><button class="btn" id="cam">Foto aufnehmen</button><button class="btn ghost" id="gal">Aus Galerie</button></div>
      <label for="phase">Neue Fotos gehören zu</label>
      <select id="phase">${Object.entries(PHASES).map(([k, l]) => `<option value="${k}" ${k === (renderProject.phase || 'vorher') ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <p class="hint">Tipp: Vorher-Fotos vor Arbeitsbeginn machen. Datum und Uhrzeit werden automatisch gespeichert.</p>
      <div class="tabs" role="tablist" style="margin-top:16px">${[['alle', 'Alle'], ...Object.entries(PHASES)].map(([k, l]) => `<button role="tab" data-f="${k}" aria-selected="${k === filter}">${l.split('/')[0]}</button>`).join('')}</div>
      ${list.length ? `<div class="photos">${list.map((ph) => `<button class="photo" data-id="${esc(ph.id)}" aria-label="Foto ${esc(PHASES[ph.phase])} ${esc(fmtDateTime(ph.takenAt))}"><img src="${objUrl(ph.thumb)}" alt="" loading="lazy"><span class="tag">${esc(PHASES[ph.phase].split('/')[0])}</span></button>`).join('')}</div>` : '<p class="muted">Noch keine Fotos in dieser Gruppe.</p>'}`;
  } else if (tab === 'protokolle') {
    body = `<div class="btns"><button class="btn" data-new="abnahme">Abnahmeprotokoll erstellen</button><button class="btn ghost" data-new="bestand">Zustand vor Arbeitsbeginn festhalten</button></div>
      <p class="hint">Das Zustandsprotokoll lassen Sie vor Beginn unterschreiben: Vorhandene Schäden sind dann schriftlich festgehalten.</p>
      ${prots.map((x) => { const st = protocolStatus(x); return `<a class="card" href="#/prot/${esc(x.id)}"><div class="row between"><div class="grow"><h3>${esc(KINDS[x.kind].title)}</h3><div class="small muted">${esc(fmtDate(x.date))} · ${x.defects.length} ${esc(KINDS[x.kind].defects)}</div></div><span class="badge ${st.cls}">${st.text}</span></div></a>`; }).join('')}`;
  } else {
    body = `<div class="card readonly"><dl>
      <dt>Gewerk</dt><dd>${esc(p.trade || '–')}</dd><dt>Baustelle</dt><dd>${esc(p.address || '–')}</dd>
      <dt>Auftraggeber</dt><dd>${esc(p.clientName || '–')}</dd><dt>Telefon</dt><dd>${p.clientPhone ? `<a href="tel:${esc(p.clientPhone)}">${esc(p.clientPhone)}</a>` : '–'}</dd>
      <dt>E-Mail</dt><dd>${p.clientEmail ? `<a href="mailto:${esc(p.clientEmail)}">${esc(p.clientEmail)}</a>` : '–'}</dd>
      <dt>Beauftragte Leistung</dt><dd>${esc(p.scope || '–')}</dd><dt>Angelegt</dt><dd>${esc(fmtDateTime(p.createdAt))}</dd></dl></div>
      <div class="btns"><a class="btn ghost" href="#/p/${esc(id)}/bearbeiten">Daten bearbeiten</a><button class="btn danger" id="delp">Projekt löschen</button></div>`;
  }
  view().innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</div>${body}`;

  $$('[data-tab]').forEach((b) => b.onclick = () => { location.hash = '#/p/' + id + '/' + b.dataset.tab; });
  if (tab === 'fotos') {
    const add = async (camera) => {
      renderProject.phase = $('#phase').value;
      const files = await pickFiles({ camera });
      if (!files.length) return;
      toast('Fotos werden gespeichert …');
      const ids = await addPhotoFiles(id, files, renderProject.phase);
      toast(ids.length === 1 ? 'Foto gespeichert' : ids.length + ' Fotos gespeichert');
      renderProject(id, 'fotos');
    };
    $('#cam').onclick = () => add(true);
    $('#gal').onclick = () => add(false);
    $('#phase').onchange = (e) => { renderProject.phase = e.target.value; };
    $$('[data-f]').forEach((b) => b.onclick = () => { renderProject.filter = b.dataset.f; renderProject(id, 'fotos'); });
    $$('.photo').forEach((b) => b.onclick = () => openPhoto(b.dataset.id, () => renderProject(id, 'fotos')));
  }
  if (tab === 'protokolle') {
    $$('[data-new]').forEach((b) => b.onclick = async () => {
      const pr = newProtocol(p, b.dataset.new);
      await dbPut('protocols', pr);
      await touchProject(id);
      location.hash = '#/prot/' + pr.id;
    });
  }
  const delp = $('#delp');
  if (delp) delp.onclick = async () => {
    if (!(await confirmBox(`Projekt „${p.name}“ mit allen Fotos und Protokollen endgültig löschen?`, 'Endgültig löschen', true))) return;
    await deleteProjectDeep(id);
    toast('Projekt gelöscht');
    location.hash = '#/';
  };
}

async function openPhoto(photoId, onChange) {
  const ph = await dbGet('photos', photoId);
  if (!ph) return;
  const url = objUrl(ph.blob);
  openModal(`<img class="big" src="${url}" alt="Foto">
    <p class="small muted" style="margin-top:8px">Aufgenommen: ${esc(fmtDateTime(ph.takenAt))}${ph.addedAt !== ph.takenAt ? ' · gespeichert ' + esc(fmtDateTime(ph.addedAt)) : ''}</p>
    <label for="ph-phase">Gruppe</label><select id="ph-phase">${Object.entries(PHASES).map(([k, l]) => `<option value="${k}" ${k === ph.phase ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <label for="ph-cap">Beschreibung</label><input type="text" id="ph-cap" value="${esc(ph.caption)}" placeholder="z. B. Kratzer am Türrahmen links, schon vorhanden">
    <div class="btns two"><button class="btn danger" id="ph-del">Löschen</button><button class="btn" id="ph-save">Speichern</button></div>`, (s) => {
    $('#ph-save', s).onclick = async () => {
      ph.phase = $('#ph-phase', s).value;
      ph.caption = $('#ph-cap', s).value.trim();
      await dbPut('photos', ph);
      closeModal();
      toast('Gespeichert');
      onChange && onChange();
    };
    $('#ph-del', s).onclick = async () => {
      const used = (await dbByProject('protocols', ph.projectId)).filter((x) => isLocked(x) && x.defects.some((d) => d.photoIds.includes(ph.id)));
      if (used.length) { toast('Foto gehört zu einem unterschriebenen Protokoll und bleibt erhalten'); return; }
      if (!(await confirmBox('Dieses Foto löschen?', 'Löschen', true))) return;
      await dbDel('photos', ph.id);
      for (const pr of await dbByProject('protocols', ph.projectId)) {
        if (!isLocked(pr) && pr.defects.some((d) => d.photoIds.includes(ph.id))) {
          pr.defects.forEach((d) => { d.photoIds = d.photoIds.filter((x) => x !== ph.id); });
          await dbPut('protocols', pr);
        }
      }
      toast('Foto gelöscht');
      onChange && onChange();
    };
  });
}

/* ---------- Protokoll ---------- */
async function renderProtocol(id) {
  const pr = await dbGet('protocols', id);
  if (!pr) { location.hash = ''; return; }
  const project = await dbGet('projects', pr.projectId);
  const K = KINDS[pr.kind];
  setBar(K.short + ': ' + project.name, '#/p/' + project.id + '/protokolle');
  const photos = await dbByProject('photos', project.id);
  const photoById = Object.fromEntries(photos.map((x) => [x.id, x]));
  const frozen = isSigned(pr);
  const dis = frozen ? 'disabled' : '';
  const st = protocolStatus(pr);
  const sig = (who, label) => {
    const s = pr.signatures[who];
    if (s) return `<div class="card"><div class="small muted">${label}</div><img class="sigimg" src="${s.img}" alt="Unterschrift ${esc(s.name)}"><div><b>${esc(s.name)}</b></div><div class="small muted">${esc(fmtDateTime(s.at))}</div></div>`;
    return `<a class="btn ${who === 'client' ? '' : 'ghost'} block" href="#/prot/${esc(pr.id)}/unterschrift/${who}" style="margin-bottom:10px">${label}: jetzt unterschreiben</a>`;
  };
  view().innerHTML = `
    ${isLocked(pr) ? `<div class="locked">Von beiden Seiten unterschrieben am ${esc(fmtDateTime(pr.lockedAt))}. Das Protokoll kann nicht mehr geändert werden.<div class="small">Prüfsumme ${esc(shortHash(pr.hash))}</div></div>` : ''}
    ${frozen && !isLocked(pr) ? `<div class="locked" style="background:var(--warn-bg);border-color:#f3d79c;color:var(--warn)">Eine Unterschrift liegt vor, der Inhalt ist deshalb gesperrt. <button class="btn ghost" id="unsign" style="min-height:36px;padding:6px 12px;margin-top:8px">Unterschrift entfernen und bearbeiten</button></div>` : ''}
    <div class="row between"><h1 style="margin-bottom:4px">${esc(K.title)}</h1><span class="badge ${st.cls}">${st.text}</span></div>
    <p class="small muted">${esc(project.name)}${project.clientName ? ' · ' + esc(project.clientName) : ''}</p>
    <div class="card">
      <div class="row"><div class="grow"><label for="date">Datum</label><input type="date" id="date" value="${esc(pr.date)}" ${dis}></div></div>
      <label for="place">Ort</label><input type="text" id="place" value="${esc(pr.place)}" ${dis}>
      <label for="attendees">Anwesend</label><input type="text" id="attendees" value="${esc(pr.attendees)}" ${dis} placeholder="Namen, mit Komma getrennt">
      <label for="scope">Leistung</label><textarea id="scope" ${dis}>${esc(pr.scope)}</textarea>
    </div>
    <h2>Checkliste</h2>
    <div class="card" id="checks">${pr.checklist.map((c, i) => `<div class="check"><div class="txt">${esc(c.text)}</div><div class="tri" role="group" aria-label="${esc(c.text)}">
      ${[['ja', 'Ja', 'y'], ['nein', 'Nein', 'n'], ['entfaellt', '–', 'na']].map(([v, l, cl]) => `<button type="button" class="${cl}" data-ci="${i}" data-v="${v}" aria-pressed="${c.value === v}" ${dis} ${v === 'entfaellt' ? 'aria-label="entfällt"' : ''}>${l}</button>`).join('')}</div></div>`).join('')}</div>
    <h2>${esc(K.defects)} (${pr.defects.length})</h2>
    <div id="defects">${pr.defects.map((d, i) => `<div class="card defect" data-di="${i}">
      <div class="row between"><b>${esc(K.defect)} ${i + 1}</b>${frozen ? '' : `<button class="btn danger" data-deld="${i}" style="min-height:36px;padding:6px 12px">Entfernen</button>`}</div>
      <label>Ort</label><input type="text" data-k="location" value="${esc(d.location)}" ${dis} placeholder="z. B. Wohnzimmer, Fensterbank links">
      <label>Beschreibung</label><textarea data-k="description" ${dis} placeholder="Was genau ist zu sehen?">${esc(d.description)}</textarea>
      ${pr.kind === 'abnahme' ? `<label>Beseitigen bis</label><input type="date" data-k="deadline" value="${esc(d.deadline)}" ${dis}>` : ''}
      <label>Fotos</label>
      <div class="photos">${d.photoIds.filter((x) => photoById[x]).map((x) => `<button class="photo" data-view="${esc(x)}"><img src="${objUrl(photoById[x].thumb)}" alt=""></button>`).join('')}</div>
      ${frozen ? '' : `<div class="btns two"><button class="btn ghost" data-shot="${i}">Foto aufnehmen</button><button class="btn ghost" data-pick="${i}">Vorhandenes wählen</button></div>`}
    </div>`).join('')}</div>
    ${frozen ? '' : `<button class="btn ghost block" id="addd">+ ${esc(K.defect)} hinzufügen</button>`}
    ${pr.kind === 'abnahme' ? `<h2>Ergebnis</h2><div class="choice">${Object.entries(RESULTS).map(([k, r]) => `<label><input type="radio" name="result" value="${k}" ${pr.result === k ? 'checked' : ''} ${dis}><span>${r.label}<small>${r.text}</small></span></label>`).join('')}</div>
      <div id="reasonWrap" ${pr.result === 'verweigert' ? '' : 'hidden'}><label for="reason">Begründung der Verweigerung</label><textarea id="reason" ${dis}>${esc(pr.reason)}</textarea></div>
      <p class="hint">Wichtig: Bekannte Mängel müssen bei der Abnahme vorbehalten werden, sonst können Rechte verloren gehen. Deshalb alle Mängel oben eintragen.</p>` : ''}
    <h2>Bemerkungen</h2><textarea id="remarks" ${dis} placeholder="z. B. Restarbeiten, Absprachen, Hinweise zur Pflege">${esc(pr.remarks)}</textarea>
    <h2>Unterschriften</h2>
    ${sig('client', 'Auftraggeber')}${sig('contractor', 'Auftragnehmer')}
    <h2>PDF</h2>
    <label class="row" style="font-weight:500"><input type="checkbox" id="withPhotos" checked style="width:22px;height:22px"> Alle Projektfotos als Anhang (${photos.length})</label>
    <div class="btns two"><button class="btn ${isLocked(pr) ? 'ok' : ''}" id="pdf">${isLocked(pr) ? 'PDF teilen' : 'PDF-Vorschau'}</button><button class="btn ghost" id="pdfdl">Herunterladen</button></div>
    ${isLocked(pr) ? '' : '<p class="hint">Vor der Unterschrift trägt das PDF den Vermerk „Entwurf“.</p>'}
    ${frozen ? '' : '<div class="btns"><button class="btn danger" id="delpr">Protokoll löschen</button></div>'}`;

  const save = async () => { pr.updatedAt = new Date().toISOString(); await dbPut('protocols', pr); };
  const saveSoon = debounce(save, 300);
  if (!frozen) {
    for (const k of ['date', 'place', 'attendees', 'scope', 'remarks', 'reason']) {
      const el = $('#' + k);
      if (el) el.addEventListener('input', () => { pr[k] = el.value; saveSoon(); });
    }
    $$('[data-ci]').forEach((b) => b.onclick = async () => {
      const c = pr.checklist[+b.dataset.ci];
      c.value = c.value === b.dataset.v ? '' : b.dataset.v;
      $$(`[data-ci="${b.dataset.ci}"]`).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === c.value)));
      await save();
    });
    $$('#defects [data-di]').forEach((card) => {
      const d = pr.defects[+card.dataset.di];
      $$('[data-k]', card).forEach((el) => el.addEventListener('input', () => { d[el.dataset.k] = el.value; saveSoon(); }));
    });
    $$('[data-deld]').forEach((b) => b.onclick = async () => {
      if (!(await confirmBox('Diesen Eintrag entfernen?', 'Entfernen', true))) return;
      pr.defects.splice(+b.dataset.deld, 1);
      await save();
      renderProtocol(id);
    });
    $('#addd').onclick = async () => {
      pr.defects.push({ id: uid(), location: '', description: '', deadline: pr.kind === 'abnahme' ? new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) : '', photoIds: [] });
      await save();
      await renderProtocol(id);
      const last = $$('#defects [data-di]').pop();
      if (last) { last.scrollIntoView({ block: 'center' }); $('[data-k=location]', last).focus(); }
    };
    $$('[data-shot]').forEach((b) => b.onclick = async () => {
      const files = await pickFiles({ camera: true });
      if (!files.length) return;
      const ids = await addPhotoFiles(project.id, files, pr.kind === 'abnahme' ? 'mangel' : 'vorher');
      pr.defects[+b.dataset.shot].photoIds.push(...ids);
      await save();
      renderProtocol(id);
    });
    $$('[data-pick]').forEach((b) => b.onclick = () => pickExisting(photos, pr.defects[+b.dataset.pick], async () => { await save(); renderProtocol(id); }));
    $$('input[name=result]').forEach((r) => r.onchange = async () => { pr.result = r.value; $('#reasonWrap').hidden = pr.result !== 'verweigert'; await save(); });
    $('#delpr').onclick = async () => {
      if (!(await confirmBox('Dieses Protokoll löschen?', 'Löschen', true))) return;
      await dbDel('protocols', pr.id);
      location.hash = '#/p/' + project.id + '/protokolle';
    };
  }
  $$('[data-view]').forEach((b) => b.onclick = () => openPhoto(b.dataset.view, () => renderProtocol(id)));
  const un = $('#unsign');
  if (un) un.onclick = async () => {
    if (!(await confirmBox('Vorhandene Unterschrift entfernen? Danach muss neu unterschrieben werden.', 'Entfernen', true))) return;
    pr.signatures = {};
    await save();
    renderProtocol(id);
  };
  const run = async (share) => {
    const btns = [$('#pdf'), $('#pdfdl')];
    btns.forEach((b) => b.disabled = true);
    try {
      const { blob, filename } = await buildPdf(pr, project, $('#withPhotos').checked);
      await deliverPdf(blob, filename, share, project);
    } catch (err) {
      console.error(err);
      toast('PDF konnte nicht erstellt werden: ' + (err.message || err));
    } finally { btns.forEach((b) => b.disabled = false); }
  };
  $('#pdf').onclick = () => run(true);
  $('#pdfdl').onclick = () => run(false);
}

function pickExisting(photos, defect, done) {
  if (!photos.length) { toast('Im Projekt gibt es noch keine Fotos'); return; }
  const sel = new Set(defect.photoIds);
  openModal(`<h2 style="margin-top:0">Fotos auswählen</h2><div class="photos">${photos.map((ph) => `<button class="photo ${sel.has(ph.id) ? 'sel' : ''}" data-id="${esc(ph.id)}" aria-pressed="${sel.has(ph.id)}"><img src="${objUrl(ph.thumb)}" alt=""><span class="tag">${esc(PHASES[ph.phase].split('/')[0])}</span></button>`).join('')}</div>
    <div class="btns two"><button class="btn ghost" id="pk-x">Abbrechen</button><button class="btn" id="pk-ok">Übernehmen</button></div>`, (s) => {
    $$('.photo', s).forEach((b) => b.onclick = () => {
      const pid = b.dataset.id;
      if (sel.has(pid)) sel.delete(pid); else sel.add(pid);
      b.classList.toggle('sel', sel.has(pid));
      b.setAttribute('aria-pressed', String(sel.has(pid)));
    });
    $('#pk-x', s).onclick = closeModal;
    $('#pk-ok', s).onclick = () => { defect.photoIds = photos.map((x) => x.id).filter((x) => sel.has(x)); closeModal(); done(); };
  });
}

/* ---------- Unterschrift ---------- */
async function renderSign(id, who) {
  const pr = await dbGet('protocols', id);
  if (!pr || !['client', 'contractor'].includes(who)) { location.hash = ''; return; }
  if (isLocked(pr) || pr.signatures[who]) { location.hash = '#/prot/' + id; return; }
  const project = await dbGet('projects', pr.projectId);
  const s = getSettings();
  const K = KINDS[pr.kind];
  const role = who === 'client' ? 'Auftraggeber' : 'Auftragnehmer';
  const defName = who === 'client' ? project.clientName || '' : s.signer || '';
  setBar('Unterschrift ' + role, '#/prot/' + id);
  const missing = pr.kind === 'abnahme' && !pr.result;
  const res = pr.kind === 'abnahme' ? RESULTS[pr.result] : null;
  view().innerHTML = `
    <div class="card">
      <h3>${esc(K.title)}</h3>
      <p class="small muted">${esc(project.name)} · ${esc(fmtDate(pr.date))} · ${esc(pr.place)}</p>
      ${res ? `<p><span class="badge ${res.cls}">${res.label}</span></p><p class="small">${esc(res.text)}</p>` : '<p class="small">Die unten aufgeführten Schäden waren vor Beginn der Arbeiten vorhanden und wurden gemeinsam festgestellt.</p>'}
      <b>${esc(K.defects)}: ${pr.defects.length || 'keine'}</b>
      ${pr.defects.length ? `<ol class="small" style="padding-left:20px;margin-top:4px">${pr.defects.map((d) => `<li>${esc(d.location)}${d.location && d.description ? ': ' : ''}${esc(d.description)}${d.deadline ? ' (bis ' + esc(fmtDate(d.deadline)) + ')' : ''}</li>`).join('')}</ol>` : ''}
      ${pr.remarks ? `<p class="small" style="margin-top:6px"><b>Bemerkungen:</b> ${esc(pr.remarks)}</p>` : ''}
    </div>
    ${missing ? '<p class="locked" style="background:var(--bad-bg);color:var(--bad);border-color:#f3c7c2">Bitte zuerst ein Ergebnis auswählen.</p>' : ''}
    <label for="sname">Name ${esc(role)}</label><input type="text" id="sname" value="${esc(defName)}" autocomplete="off">
    <label>Unterschrift (mit dem Finger)</label>
    <canvas class="sigbox" id="pad" aria-label="Unterschriftsfeld"></canvas>
    <div class="row between"><span class="hint">Bitte im Feld unterschreiben</span><button class="btn ghost" id="clear" style="min-height:36px;padding:6px 12px">Löschen</button></div>
    <label class="row" style="font-weight:500;margin-top:14px"><input type="checkbox" id="read" style="width:22px;height:22px;flex:none"> <span>Ich habe das Protokoll gelesen und bin mit dem Inhalt einverstanden.</span></label>
    <div class="btns"><button class="btn ok" id="ok" ${missing ? 'disabled' : ''}>Unterschrift speichern</button></div>`;
  const pad = new SignaturePad($('#pad'));
  $('#clear').onclick = () => pad.clear();
  $('#ok').onclick = async () => {
    const name = $('#sname').value.trim();
    if (!name) { toast('Bitte den Namen eintragen'); $('#sname').focus(); return; }
    if (pad.isEmpty()) { toast('Bitte im Feld unterschreiben'); return; }
    if (!$('#read').checked) { toast('Bitte das Häkchen „gelesen“ setzen'); return; }
    const fresh = await dbGet('protocols', id);
    fresh.signatures[who] = { name, img: pad.toDataURL(), at: new Date().toISOString() };
    if (fresh.signatures.client && fresh.signatures.contractor) {
      fresh.lockedAt = new Date().toISOString();
      fresh.hash = await protocolHash(fresh);
    }
    fresh.updatedAt = new Date().toISOString();
    await dbPut('protocols', fresh);
    await touchProject(fresh.projectId);
    toast(fresh.lockedAt ? 'Protokoll vollständig unterschrieben' : 'Unterschrift gespeichert');
    location.hash = '#/prot/' + id;
  };
}

class SignaturePad {
  constructor(canvas) {
    this.c = canvas;
    this.strokes = [];
    this.cur = null;
    this.resize();
    const pos = (e) => { const r = this.c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, p: e.pressure || 0.5 }; };
    canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); this.cur = [pos(e)]; this.strokes.push(this.cur); this.draw(); });
    canvas.addEventListener('pointermove', (e) => { if (!this.cur) return; e.preventDefault(); this.cur.push(pos(e)); this.draw(); });
    const end = () => { this.cur = null; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    this.onResize = debounce(() => this.resize(), 150);
    window.addEventListener('resize', this.onResize);
  }
  resize() {
    const r = this.c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.c.width = Math.max(1, Math.round(r.width * dpr));
    this.c.height = Math.max(1, Math.round(r.height * dpr));
    this.scale = dpr;
    this.draw();
  }
  draw() {
    const g = this.c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.c.width, this.c.height);
    g.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0a1f3c'; g.lineWidth = 2.6;
    for (const s of this.strokes) {
      g.beginPath();
      g.moveTo(s[0].x, s[0].y);
      if (s.length === 1) g.lineTo(s[0].x + 0.1, s[0].y + 0.1);
      for (let i = 1; i < s.length; i++) {
        const m = { x: (s[i - 1].x + s[i].x) / 2, y: (s[i - 1].y + s[i].y) / 2 };
        g.quadraticCurveTo(s[i - 1].x, s[i - 1].y, m.x, m.y);
      }
      g.stroke();
    }
  }
  clear() { this.strokes = []; this.draw(); }
  isEmpty() { return this.strokes.reduce((n, s) => n + s.length, 0) < 4; }
  toDataURL() {
    // weißer Hintergrund und auf die Unterschrift zugeschnitten, damit sie im PDF sauber aussieht
    const pts = this.strokes.flat();
    const pad = 8;
    const minX = Math.max(0, Math.min(...pts.map((p) => p.x)) - pad), minY = Math.max(0, Math.min(...pts.map((p) => p.y)) - pad);
    const maxX = Math.max(...pts.map((p) => p.x)) + pad, maxY = Math.max(...pts.map((p) => p.y)) + pad;
    const w = maxX - minX, h = maxY - minY;
    const out = document.createElement('canvas');
    const k = 2;
    out.width = Math.round(w * k); out.height = Math.round(h * k);
    const g = out.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, out.width, out.height);
    g.drawImage(this.c, minX * this.scale, minY * this.scale, w * this.scale, h * this.scale, 0, 0, out.width, out.height);
    window.removeEventListener('resize', this.onResize);
    return out.toDataURL('image/png');
  }
}

/* ---------- PDF ---------- */
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
function pdfText(s) {
  return String(s ?? '').replace(/\r/g, '').replace(/[\t]/g, ' ').split('').map((ch) => {
    const c = ch.charCodeAt(0);
    if (ch === '\n' || (c >= 32 && c <= 126) || (c >= 160 && c <= 255) || CP1252_EXTRA.includes(ch)) return ch;
    return '';
  }).join('').replace(/ {2,}/g, ' ');
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
}

async function buildPdf(pr, project, withPhotos) {
  if (!window.jspdf) throw new Error('PDF-Modul nicht geladen');
  const { jsPDF } = window.jspdf;
  const s = getSettings();
  const K = KINDS[pr.kind];
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const W = 210, M = 16, CW = W - 2 * M, BOTTOM = 280;
  let y = 16;
  const navy = [10, 31, 60], muted = [90, 106, 128], line = [214, 222, 233];
  const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = 18; } };
  const text = (t, x, size = 10, style = 'normal', color = [27, 39, 56], maxW = CW) => {
    doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color);
    const lines = doc.splitTextToSize(pdfText(t), maxW);
    const lh = size * 0.42;
    lines.forEach((ln) => { ensure(lh); doc.text(ln, x, y); y += lh; });
    return lines.length;
  };
  const heading = (t) => { y += 3; ensure(12); doc.setDrawColor(...line); doc.line(M, y, W - M, y); y += 6; text(t, M, 12, 'bold', navy); y += 1; };

  // Kopf
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...navy);
  doc.text(pdfText(s.company || 'Ihr Betrieb'), M, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...muted);
  const head = [s.address, [s.phone, s.email].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
  doc.splitTextToSize(pdfText(head), 95).forEach((ln, i) => doc.text(ln, M, y + 5 + i * 3.8));
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(...navy);
  doc.splitTextToSize(pdfText(K.title), 85).forEach((ln, i) => doc.text(ln, W - M, y + i * 6, { align: 'right' }));
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...muted);
  doc.text(pdfText('Datum: ' + fmtDate(pr.date)), W - M, y + (K.title.length > 30 ? 12 : 6), { align: 'right' });
  y += 22;

  // Stammdaten als Tabelle
  const rows = [
    ['Projekt', project.name], ['Baustelle', project.address], ['Auftraggeber', [project.clientName, project.clientPhone, project.clientEmail].filter(Boolean).join(' · ')],
    ['Auftragnehmer', [s.company, s.address].filter(Boolean).join(', ')], ['Gewerk', project.trade], ['Ort der Begehung', pr.place], ['Anwesend', pr.attendees],
  ].filter((r) => r[1]);
  doc.setFillColor(246, 248, 251);
  const startY = y - 4;
  let tmpY = y;
  doc.setFontSize(9.5);
  const rowH = rows.map((r) => Math.max(1, doc.splitTextToSize(pdfText(r[1]), CW - 42).length) * 4.2 + 1.6);
  doc.rect(M, startY, CW, rowH.reduce((a, b) => a + b, 0) + 3, 'F');
  rows.forEach((r, i) => {
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...muted); doc.text(pdfText(r[0]), M + 3, tmpY);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(27, 39, 56);
    doc.splitTextToSize(pdfText(r[1]), CW - 42).forEach((ln, j) => doc.text(ln, M + 39, tmpY + j * 4.2));
    tmpY += rowH[i];
  });
  y = tmpY + 2;

  if (pr.scope) { heading('Leistung'); text(pr.scope, M, 10); }

  heading('Checkliste');
  const label = { ja: 'ja', nein: 'nein', entfaellt: 'entfällt', '': 'offen' };
  pr.checklist.forEach((c) => {
    ensure(6);
    doc.setDrawColor(...muted); doc.rect(M, y - 3.2, 3.8, 3.8);
    if (c.value === 'ja') { doc.setDrawColor(20, 128, 74); doc.setLineWidth(0.6); doc.line(M + 0.7, y - 1.4, M + 1.7, y - 0.2); doc.line(M + 1.7, y - 0.2, M + 3.3, y - 2.7); doc.setLineWidth(0.2); }
    if (c.value === 'nein') { doc.setDrawColor(180, 35, 24); doc.setLineWidth(0.5); doc.line(M + 0.8, y - 2.5, M + 3, y - 0.3); doc.line(M + 3, y - 2.5, M + 0.8, y - 0.3); doc.setLineWidth(0.2); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(27, 39, 56);
    const ls = doc.splitTextToSize(pdfText(c.text), CW - 30);
    ls.forEach((ln, j) => doc.text(ln, M + 6, y + j * 4));
    doc.setTextColor(...muted); doc.text(pdfText(label[c.value] || ''), W - M, y, { align: 'right' });
    y += ls.length * 4 + 1.6;
  });

  heading(K.defects + (pr.defects.length ? ` (${pr.defects.length})` : ''));
  if (!pr.defects.length) text(pr.kind === 'abnahme' ? 'Keine Mängel festgestellt.' : 'Keine vorhandenen Schäden festgestellt.', M, 10, 'normal', muted);
  const photoCache = {};
  const photoData = async (pid) => {
    if (!(pid in photoCache)) {
      const ph = await dbGet('photos', pid);
      photoCache[pid] = ph ? { ph, url: await blobToDataUrl(ph.blob) } : null;
    }
    return photoCache[pid];
  };
  for (let i = 0; i < pr.defects.length; i++) {
    const d = pr.defects[i];
    ensure(16);
    text(`${i + 1}. ${d.location || K.defect}`, M, 10.5, 'bold', navy);
    if (d.description) text(d.description, M + 4, 10, 'normal', [27, 39, 56], CW - 4);
    if (d.deadline && pr.kind === 'abnahme') text('Beseitigung bis: ' + fmtDate(d.deadline), M + 4, 9.5, 'bold', [154, 91, 0], CW - 4);
    const imgs = [];
    for (const pid of d.photoIds) { const x = await photoData(pid); if (x) imgs.push(x); }
    if (imgs.length) {
      const tw = 52, gap = 4;
      for (let k = 0; k < imgs.length; k += 3) {
        const row = imgs.slice(k, k + 3);
        const hs = row.map((x) => tw * (x.ph.height / x.ph.width));
        const h = Math.min(Math.max(...hs), 52);
        ensure(h + 8);
        y += 1;
        row.forEach((x, j) => {
          const ih = Math.min(tw * (x.ph.height / x.ph.width), 52), iw = ih * (x.ph.width / x.ph.height);
          doc.addImage(x.url, 'JPEG', M + 4 + j * (tw + gap), y, iw, ih, undefined, 'FAST');
          doc.setFontSize(7); doc.setTextColor(...muted); doc.setFont('helvetica', 'normal');
          doc.text(pdfText(fmtDateTime(x.ph.takenAt)), M + 4 + j * (tw + gap), y + ih + 3);
        });
        y += h + 6;
      }
    }
    y += 2;
  }

  if (pr.kind === 'abnahme') {
    heading('Ergebnis');
    const r = RESULTS[pr.result];
    if (r) {
      text(r.label, M, 11, 'bold', pr.result === 'erteilt' ? [20, 128, 74] : pr.result === 'vorbehalt' ? [154, 91, 0] : [180, 35, 24]);
      text(r.text, M, 10);
      if (pr.result === 'verweigert' && pr.reason) text('Begründung: ' + pr.reason, M, 10);
    } else text('Noch kein Ergebnis gewählt.', M, 10, 'normal', muted);
  } else {
    heading('Feststellung');
    text('Die oben aufgeführten Schäden waren vor Beginn der Arbeiten vorhanden und wurden gemeinsam festgestellt. Sie sind nicht durch die beauftragten Arbeiten entstanden.', M, 10);
  }
  if (pr.remarks) { heading('Bemerkungen'); text(pr.remarks, M, 10); }

  ensure(62);
  heading('Unterschriften');
  text('Mit ihrer Unterschrift bestätigen beide Seiten den Inhalt dieses Protokolls.', M, 9, 'normal', muted);
  y += 2;
  const colW = (CW - 10) / 2;
  [['client', 'Auftraggeber'], ['contractor', 'Auftragnehmer']].forEach(([who, role], i) => {
    const x = M + i * (colW + 10);
    const sg = pr.signatures[who];
    if (sg) {
      const props = doc.getImageProperties(sg.img);
      let h = 22, w = h * (props.width / props.height);
      if (w > colW) { w = colW; h = w * (props.height / props.width); }
      doc.addImage(sg.img, 'PNG', x, y + 24 - h, w, h);
    }
    doc.setDrawColor(...muted); doc.line(x, y + 25, x + colW, y + 25);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(27, 39, 56);
    doc.text(pdfText(sg ? sg.name : ''), x, y + 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...muted);
    doc.text(pdfText(role + (sg ? ' · ' + fmtDateTime(sg.at) : ' · noch nicht unterschrieben')), x, y + 34);
  });
  y += 40;
  if (isLocked(pr)) text('Digital unterschrieben auf dem Gerät des Auftragnehmers. Prüfsumme (SHA-256): ' + pr.hash, M, 7.5, 'normal', muted);

  // Fotoanhang
  if (withPhotos) {
    const all = (await dbByProject('photos', project.id)).sort((a, b) => a.takenAt.localeCompare(b.takenAt));
    const order = ['vorher', 'waehrend', 'nachher', 'mangel'];
    const sorted = order.flatMap((ph) => all.filter((x) => x.phase === ph));
    if (sorted.length) {
      doc.addPage(); y = 18;
      text('Anhang: Fotodokumentation', M, 13, 'bold', navy);
      text(`${sorted.length} Fotos · Datum und Uhrzeit wie auf dem Gerät gespeichert`, M, 9, 'normal', muted);
      y += 2;
      const cw = (CW - 8) / 2, maxH = 100;
      let col = 0, rowH = 0;
      for (const ph of sorted) {
        const x = await photoData(ph.id);
        let w = cw, h = w * (ph.height / ph.width);
        if (h > maxH) { h = maxH; w = h * (ph.width / ph.height); }
        const cap = pdfText(`${PHASES[ph.phase]} · ${fmtDateTime(ph.takenAt)}${ph.caption ? ' · ' + ph.caption : ''}`);
        doc.setFontSize(8);
        const capLines = doc.splitTextToSize(cap, cw);
        const need = h + 3 + capLines.length * 3.4 + 4;
        if (col === 0 && y + need > BOTTOM) { doc.addPage(); y = 18; }
        const xx = M + col * (cw + 8);
        doc.addImage(x.url, 'JPEG', xx, y, w, h, undefined, 'FAST');
        doc.setFont('helvetica', 'normal'); doc.setTextColor(...muted);
        capLines.forEach((ln, j) => doc.text(ln, xx, y + h + 3.5 + j * 3.4));
        rowH = Math.max(rowH, need);
        col++;
        if (col === 2) { col = 0; y += rowH; rowH = 0; }
      }
    }
  }

  // Fußzeile und Entwurfsvermerk
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    if (!isLocked(pr)) {
      doc.saveGraphicsState();
      doc.setGState(new doc.GState({ opacity: 0.1 }));
      doc.setFont('helvetica', 'bold'); doc.setFontSize(80); doc.setTextColor(180, 35, 24);
      doc.text('ENTWURF', W / 2, 175, { align: 'center', angle: 35 });
      doc.restoreGraphicsState();
    }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...muted);
    doc.setDrawColor(...line); doc.line(M, 287, W - M, 287);
    doc.text(pdfText(`${K.title} · ${project.name}${isLocked(pr) ? ' · Prüfsumme ' + shortHash(pr.hash) : ' · ENTWURF'}`), M, 291);
    doc.text(`Seite ${i} von ${n}`, W - M, 291, { align: 'right' });
  }
  const safe = (project.name || 'Projekt').replace(/[äöüÄÖÜß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' }[c])).replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  const filename = `${pr.kind === 'abnahme' ? 'Abnahmeprotokoll' : 'Zustandsprotokoll'}_${safe}_${pr.date}${isLocked(pr) ? '' : '_Entwurf'}.pdf`;
  return { blob: doc.output('blob'), filename };
}

async function deliverPdf(blob, filename, share, project) {
  const file = new File([blob], filename, { type: 'application/pdf' });
  if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename, text: `Protokoll ${project.name}` });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast('PDF gespeichert: ' + filename);
}

/* ---------- Einstellungen, Sicherung ---------- */
function renderSettings() {
  setBar('Einstellungen', '#/');
  const s = getSettings();
  view().innerHTML = `<form id="sf" class="card">
    <h3>Ihr Betrieb</h3><p class="small muted">Steht oben auf jedem Protokoll.</p>
    <label for="company">Firmenname *</label><input type="text" id="company" value="${esc(s.company)}" autocomplete="organization">
    <label for="address">Anschrift</label><input type="text" id="address" value="${esc(s.address)}" placeholder="Straße, PLZ Ort">
    <label for="phone">Telefon</label><input type="tel" id="phone" value="${esc(s.phone)}">
    <label for="email">E-Mail</label><input type="email" id="email" value="${esc(s.email)}">
    <label for="signer">Wer unterschreibt für den Betrieb?</label><input type="text" id="signer" value="${esc(s.signer)}" placeholder="Vor- und Nachname">
    <label for="trade">Standard-Gewerk</label><input type="text" id="trade" value="${esc(s.trade)}" placeholder="z. B. Malerbetrieb">
    <div class="btns"><button class="btn" type="submit">Speichern</button></div></form>
  <div class="card" id="lic"><h3>Vollversion</h3>${licensed
    ? `<p class="locked" style="margin:8px 0 0">Vollversion aktiv · Lizenz Nr. ${esc(s.license.serial)}<br><span class="small">freigeschaltet am ${esc(fmtDate(s.license.activatedAt))}</span></p>`
    : `<p class="small">Gratis-Version: ${FREE_PROJECTS} Projekt mit allen Funktionen. Mit der Vollversion legen Sie beliebig viele Projekte an.</p>
      <label for="code">Freischaltcode</label><textarea id="code" rows="3" placeholder="MKA-…" autocomplete="off" autocapitalize="off" spellcheck="false" style="min-height:72px;font-family:ui-monospace,monospace;font-size:14px"></textarea>
      <div class="btns two"><a class="btn ghost" href="${SHOP_URL}" target="_blank" rel="noopener">Kaufen</a><button class="btn" type="button" id="act">Freischalten</button></div>`}</div>
  <div class="card"><h3>Datensicherung</h3>
    <p class="small">Alle Daten liegen nur auf diesem Gerät. Wenn das Handy verloren geht oder die Browserdaten gelöscht werden, sind sie weg. Speichern Sie deshalb regelmäßig eine Sicherung (z. B. in Ihrer Cloud oder per E-Mail an sich selbst).</p>
    <p class="small muted" id="usage"></p>
    <div class="btns two"><button class="btn ghost" id="exp">Sicherung speichern</button><button class="btn ghost" id="imp">Sicherung laden</button></div></div>
  <p class="small muted" style="text-align:center"><a href="#/info">Datenschutz und Hinweise</a></p>`;
  $('#sf').addEventListener('submit', (e) => {
    e.preventDefault();
    const n = { ...s };
    for (const k of ['company', 'address', 'phone', 'email', 'signer', 'trade']) n[k] = $('#' + k).value.trim();
    if (!n.company) { toast('Bitte den Firmennamen eintragen'); $('#company').focus(); return; }
    saveSettings(n);
    askPersist();
    toast('Gespeichert');
    location.hash = '#/';
  });
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then((est) => { $('#usage') && ($('#usage').textContent = `Belegt: ${(est.usage / 1048576).toFixed(1)} MB`); }).catch(() => {});
  }
  const act = $('#act');
  if (act) act.onclick = async () => {
    const info = await activateLicense($('#code').value);
    if (!info) { toast('Dieser Freischaltcode ist ungültig. Bitte vollständig einfügen.'); return; }
    toast('Vollversion freigeschaltet. Danke!');
    renderSettings();
  };
  $('#exp').onclick = exportBackup;
  $('#imp').onclick = importBackup;
}

async function exportBackup() {
  toast('Sicherung wird erstellt …');
  const photos = await dbAll('photos');
  const data = {
    app: 'mk-abnahme', format: 1, version: APP_VERSION, exportedAt: new Date().toISOString(), settings: getSettings(),
    projects: await dbAll('projects'), protocols: await dbAll('protocols'),
    photos: await Promise.all(photos.map(async (p) => ({ ...p, blob: await blobToDataUrl(p.blob), thumb: await blobToDataUrl(p.thumb) }))),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `MK-Abnahme-Sicherung_${today()}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast(`Sicherung gespeichert (${data.projects.length} Projekte, ${data.photos.length} Fotos)`);
}

async function importBackup() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'application/json,.json';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch { toast('Die Datei ist keine gültige Sicherung'); return; }
    if (!data || data.app !== 'mk-abnahme' || data.format !== 1 || !Array.isArray(data.projects)) { toast('Die Datei ist keine Sicherung dieser App'); return; }
    if (!(await confirmBox(`Sicherung vom ${fmtDateTime(data.exportedAt)} laden? ${data.projects.length} Projekte und ${data.photos.length} Fotos werden ergänzt. Gleiche Einträge werden überschrieben.`, 'Laden'))) return;
    const toBlob = async (u) => (await fetch(u)).blob();
    for (const p of data.projects) await dbPut('projects', p);
    for (const p of data.protocols || []) await dbPut('protocols', p);
    for (const p of data.photos || []) await dbPut('photos', { ...p, blob: await toBlob(p.blob), thumb: await toBlob(p.thumb) });
    if (data.settings && !getSettings().company) saveSettings({ ...data.settings, license: getSettings().license });
    if (data.settings && data.settings.license && !licensed) await activateLicense(data.settings.license.code);
    toast('Sicherung geladen');
    location.hash = '#/';
  };
  inp.click();
}

async function renderActivate(code) {
  setBar('Freischalten', '#/');
  if (licensed) { toast('Die Vollversion ist schon aktiv'); location.replace('#/einstellungen'); return; }
  const info = await activateLicense(decodeURIComponent(code || ''));
  view().innerHTML = info
    ? `<div class="locked">Vollversion freigeschaltet (Lizenz Nr. ${esc(info.serial)}). Sie können jetzt beliebig viele Projekte anlegen.</div><a class="btn block" href="#/">Zu den Projekten</a>`
    : `<div class="card"><h3>Code ungültig</h3><p class="small">Bitte kopieren Sie den Freischaltcode vollständig aus der Bestell-E-Mail und fügen Sie ihn in den Einstellungen ein.</p><a class="btn" href="#/einstellungen">Zu den Einstellungen</a></div>`;
}

function renderInfo() {
  setBar('Datenschutz und Hinweise', '#/');
  view().innerHTML = `<div class="card"><h3>Ihre Daten bleiben auf Ihrem Gerät</h3>
    <p class="small">Projekte, Fotos, Protokolle und Unterschriften werden ausschließlich im Speicher dieses Browsers auf Ihrem Gerät abgelegt. Die App sendet keine Daten an MK Movetica oder an andere Server. Es gibt kein Konto, keine Werbung und keine Analyse-Werkzeuge.</p>
    <p class="small">Nur wenn Sie selbst ein PDF oder eine Sicherung teilen (z. B. per E-Mail oder Messenger), gelangen die Daten an den von Ihnen gewählten Empfänger oder Dienst.</p>
    <p class="small">Sie verarbeiten mit der App personenbezogene Daten Ihrer Kunden (Name, Anschrift, Unterschrift, Fotos). Dafür sind Sie als Betrieb verantwortlich: Informieren Sie Ihre Kunden in Ihren Datenschutzhinweisen und fotografieren Sie keine Personen ohne Einwilligung.</p>
    <p class="small">Löschen: Projekt öffnen → Daten → „Projekt löschen“. Alles auf einmal: Browserdaten dieser Seite löschen.</p></div>
  <div class="card"><h3>Hinweise zur Abnahme</h3>
    <p class="small">Die App hilft beim Dokumentieren. Sie ersetzt keine Rechtsberatung. Grundsätzlich gilt beim Werkvertrag (§ 640 BGB): Wer eine Leistung trotz bekannter Mängel abnimmt, sollte sich diese Mängel bei der Abnahme ausdrücklich vorbehalten. Tragen Sie deshalb alle Mängel ins Protokoll ein.</p>
    <p class="small">Die Unterschrift auf dem Display ist eine einfache elektronische Unterschrift. Sie dient als Nachweis, dass die Begehung stattgefunden hat und der Inhalt bekannt war. Wenn im Vertrag eine bestimmte Form vereinbart ist, prüfen Sie, ob diese damit erfüllt ist. Das PDF trägt eine Prüfsumme, mit der sich zeigen lässt, dass es zum gespeicherten Stand passt.</p></div>
  <div class="card"><h3>App installieren</h3>
    <p class="small"><b>Android (Chrome):</b> Menü ⋮ → „App installieren“ oder „Zum Startbildschirm hinzufügen“.<br><b>iPhone (Safari):</b> Teilen-Symbol → „Zum Home-Bildschirm“.</p>
    <p class="small">Danach funktioniert die App auch ohne Internet, z. B. im Keller oder auf dem Land.</p></div>
  <p class="small muted" style="text-align:center">Anbieter: MK Movetica · <a href="../impressum.html">Impressum</a> · <a href="../datenschutz.html">Datenschutz Webseite</a><br>PDF-Erstellung mit jsPDF (MIT-Lizenz) · Version ${APP_VERSION}</p>`;
}

/* ---------- Start ---------- */
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; if (!location.hash || location.hash === '#/') renderList(); });
window.addEventListener('hashchange', route);
$('#settingsBtn').onclick = () => { location.hash = '#/einstellungen'; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service Worker', err));
}
refreshLicense().finally(route);
