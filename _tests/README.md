# Tests MK Abnahme-App

Ende-zu-Ende-Test (Playwright, Handy-Ansicht Pixel 7): Firmendaten, Projekt, Fotos, Zustandsprotokoll,
Abnahmeprotokoll mit Mangel und Foto, Unterschriften, Sperre + Prüfsumme, PDF (Entwurf und final), Offline-Start,
Sicherung speichern/laden.

    python3 -m http.server 8765          # im Repo-Hauptordner
    node _tests/abnahme-app-e2e.js       # Testfotos foto1-3.jpg unter /home/user/t/ oder Pfade anpassen

Ordner mit Unterstrich werden von GitHub Pages nicht veröffentlicht.
