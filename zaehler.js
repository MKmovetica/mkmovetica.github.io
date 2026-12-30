/* Besucherzählung ohne Cookies. Die Zahlen sieht nur der Betreiber nach Anmeldung bei GoatCounter.
   Übertragen werden nur: Seite, Titel und die Website, von der jemand kommt (ohne Unterseite). */
(function () {
  'use strict';
  var ZIEL = 'https://mkmovetica.goatcounter.com/count';
  var PRODUKTE = {
    'vorlagenpaket': 'Handwerker-Vorlagenpaket',
    'bewertungs-kit': 'Bewertungs-Kit',
    'stundensatz-rechner': 'Stundensatz-Rechner',
    'e-rechnung-startpaket': 'E-Rechnung-Startpaket',
    'abnahme-app': 'Abnahme-App',
    'google-profil': 'Google-Profil',
    'preise': 'Preisübersicht',
    'empfehlungen': 'Empfehlungen'
  };

  if (!/(^|\.)mkmovetica\.de$/.test(location.hostname)) return;           // nur die echte Website zählen
  if (navigator.webdriver) return;                                        // Automaten nicht zählen
  if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return; // Widerspruch im Browser beachten

  var pfad = location.pathname.replace(/index\.html$/, '').replace(/([^\/])\.html$/, '$1') || '/';
  var name = pfad.slice(1);

  function herkunft() {
    try {
      var u = new URL(document.referrer);
      return /(^|\.)mkmovetica\.de$/.test(u.hostname) ? 'intern' : u.origin;
    } catch (e) { return ''; }
  }

  function zaehle(p, titel, ereignis, von) {
    var url = ZIEL + '?p=' + encodeURIComponent(p) + '&t=' + encodeURIComponent(titel) +
      (ereignis ? '&e=true' : '') + (von ? '&r=' + encodeURIComponent(von) : '') +
      '&rnd=' + Math.random().toString(36).slice(2, 7);
    if (!navigator.sendBeacon || !navigator.sendBeacon(url)) new Image().src = url;
  }

  // "besucher" zählt die Person nur beim Einstieg, nicht bei jeder weiteren Seite. GoatCounter zählt
  // dieselbe Person innerhalb von acht Stunden nur einmal und nimmt höchstens vier Meldungen pro Sekunde an.
  var von = herkunft(), intern = von === 'intern';
  if (!intern) zaehle('besucher', 'Besucher (Personen)', true, von);
  zaehle(pfad, PRODUKTE[name] ? 'Produkt: ' + PRODUKTE[name] : document.title.replace(/ [–|-] MK Movetica$/, ''), false, intern ? '' : von);

  function klick(ev) {
    if (ev.type === 'auxclick' && ev.button !== 1) return;
    var a = ev.target.closest && ev.target.closest('a[href]');
    if (!a) return;
    if (/checkout-ds24\.com\/product\//.test(a.href)) {
      zaehle('kaufen-' + name, 'Kaufen-Klick: ' + (PRODUKTE[name] || name), true);
    } else if (/digistore24\.com\/redir\/(\d+)/.test(a.href)) {
      var id = RegExp.$1, karte = a.closest('article'), h = karte && karte.querySelector('h3');
      zaehle('empfehlung-' + id, 'Empfehlung-Klick: ' + (h ? h.textContent.trim() : id), true);
    }
  }
  document.addEventListener('click', klick);
  document.addEventListener('auxclick', klick);
})();
