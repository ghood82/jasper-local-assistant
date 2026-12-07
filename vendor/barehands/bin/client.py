#!/usr/bin/env python3
"""Explicitly configured loopback client for a running desktop evaluation."""
import json
import os
import sys
import urllib.parse
import urllib.request

base = os.environ.get('JASPER_BAREHANDS_API_URL', '')
token = os.environ.get('JASPER_BAREHANDS_TOKEN', '')
url = urllib.parse.urlsplit(base)
if url.scheme != 'http' or url.hostname not in ('127.0.0.1', 'localhost') or not url.port or url.username or url.password or url.query or url.fragment or url.path not in ('', '/') or len(token) < 32:
    raise SystemExit('Set the evaluation launch API URL and token explicitly; no default helper is contacted.')
route = sys.argv[1] if len(sys.argv) > 1 else ''
if route not in ('state', 'cmd'):
    raise SystemExit('Expected state or cmd')
body = None
if route == 'cmd':
    if len(sys.argv) != 3:
        raise SystemExit('Expected a JSON board command')
    body = json.dumps(json.loads(sys.argv[2])).encode()
request = urllib.request.Request(base.rstrip('/') + '/' + route, data=body,
    headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
# Disable proxy and redirect handling so a local helper cannot redirect credentials.
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
with opener.open(request, timeout=5) as response:
    print(response.status if route == 'cmd' else response.read().decode())
