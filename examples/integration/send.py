#!/usr/bin/env python3
"""Send a text file into RUDRM, held, addressed to one person.

    python3 send.py notes.txt bob@example.com

Settings come from the environment: RUDRM_URL (https://host[:port]), RUDRM_CERT (your certificate
and key in one PEM file), RUDRM_KEY_PASSWORD (that key's passphrase) and, for a server whose
certificate your computer doesn't already trust, RUDRM_CA (a PEM file).
Needs Python built with OpenSSL 3.5 or later. See site/reference/scripting.md.
"""
import datetime
import hashlib
import http.client
import json
import os
import ssl
import sys
import urllib.parse


def connect():
    context = ssl.create_default_context(cafile=os.environ.get("RUDRM_CA"))
    context.load_cert_chain(os.environ["RUDRM_CERT"], password=os.environ.get("RUDRM_KEY_PASSWORD"))
    url = urllib.parse.urlsplit(os.environ["RUDRM_URL"])
    return http.client.HTTPSConnection(url.hostname, url.port or 443, context=context)


def call(connection, method, path, body=None):
    headers = {"Content-Type": "application/json"} if body is not None else {}
    connection.request(method, path, json.dumps(body) if body is not None else None, headers)
    response = connection.getresponse()
    data = json.loads(response.read() or "null")
    if response.status >= 400:
        sys.exit(f"{method} {path}: {response.status} {data.get('statusMessage')}")
    return data


def main(path, email):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    rudrm = connect()

    check = call(rudrm, "POST", "/api/recipients/check", {"emails": [email]})["results"][0]
    if check["status"] != "ok":
        sys.exit(f"{email}: {check['status']}")

    now = datetime.datetime.now(datetime.timezone.utc)
    item = call(rudrm, "POST", "/api/content", {
        "title": os.path.basename(path),
        "contentType": "text",
        "text": text,
        "notBefore": now.isoformat(),
        "notAfter": (now + datetime.timedelta(days=7)).isoformat(),
        "allowedTiers": ["D"],
        "policies": [{"tier": "D"}],
        "recipients": [{"email": email, "allowedTiers": ["D"]}],
        # The same file sent again returns the same item instead of a copy.
        "externalRef": "sha256:" + hashlib.sha256(f"{email}\n{text}".encode()).hexdigest(),
        "hold": True,
    })
    print(f"held as {item['id']}: release it at {os.environ['RUDRM_URL']}/content/{item['id']}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
