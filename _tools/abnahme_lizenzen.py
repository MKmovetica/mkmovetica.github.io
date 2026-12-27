"""Freischaltcodes für die MK Abnahme-App erzeugen (offline prüfbar, ECDSA P-256).

Der private Schlüssel liegt NICHT im Repo (nur bei MK Movetica). Die App enthält nur den öffentlichen Schlüssel.

  python _tools/abnahme_lizenzen.py neuer-schluessel PRIVAT.pem          # einmalig
  python _tools/abnahme_lizenzen.py codes PRIVAT.pem 1 500 > codes.txt   # Seriennummern 1..500
  python _tools/abnahme_lizenzen.py pruefen PRIVAT.pem CODE

Code-Aufbau: "MKA-" + base64url( Version(1) | Seriennr.(4) | Tag seit 2026-01-01 (2) | Signatur r||s (64) ).
Digistore24 erlaubt Schlüssel bis 511 Zeichen mit Buchstaben, Ziffern, - und _: passt (99 Zeichen).
"""
import base64
import datetime as dt
import struct
import sys

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature

EPOCH = dt.date(2026, 1, 1)


def load(path):
    with open(path, "rb") as f:
        return serialization.load_pem_private_key(f.read(), password=None)


def make_code(key, serial, day=None):
    day = (dt.date.today() - EPOCH).days if day is None else day
    payload = struct.pack(">BIH", 1, serial, day)
    r, s = decode_dss_signature(key.sign(payload, ec.ECDSA(hashes.SHA256())))
    raw = payload + r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return "MKA-" + base64.urlsafe_b64encode(raw).decode().rstrip("=")


def check(pub, code):
    raw = base64.urlsafe_b64decode(code[4:] + "=" * (-len(code[4:]) % 4))
    payload, sig = raw[:7], raw[7:]
    pub.verify(encode_dss_signature(int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:], "big")), payload, ec.ECDSA(hashes.SHA256()))
    return struct.unpack(">BIH", payload)


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "neuer-schluessel":
        k = ec.generate_private_key(ec.SECP256R1())
        with open(sys.argv[2], "xb") as f:
            f.write(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        raw = k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        print("Öffentlicher Schlüssel für app.js (LICENSE_PUBKEY):", base64.urlsafe_b64encode(raw).decode().rstrip("="))
    elif cmd == "codes":
        k = load(sys.argv[2])
        for n in range(int(sys.argv[3]), int(sys.argv[4]) + 1):
            print(make_code(k, n))
    elif cmd == "pruefen":
        print(check(load(sys.argv[2]).public_key(), sys.argv[3]))
    else:
        sys.exit(__doc__)
