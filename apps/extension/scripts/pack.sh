#!/bin/bash
# Pack the extension into dist/b1dz-sync-chrome.zip (manifest at the zip root).
# The asset name is what the TronBrowser store's b1dz-sync listing reads
# (profullstack/tronbrowser.dev apps/extensions/house.json); keep it.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist
zip -qr -X dist/b1dz-sync-chrome.zip manifest.json sidepanel.html sidepanel.css icons/icon-16.png icons/icon-48.png icons/icon-128.png src -x 'src/*.test.js'
unzip -l dist/b1dz-sync-chrome.zip
