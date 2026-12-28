#!/bin/sh
# Copy the connector to the two other places that need the file beside them:
# the backend (it connects a Home Assistant somebody already has, app/home/own.py)
# and the Home Assistant add-on. Run it after changing connector/promptly_box.py.
set -e
cd "$(dirname "$0")"
cp connector/promptly_box.py ../backend/app/home/box_connector.py
cp connector/promptly_box.py addon-repo/promptly_box/promptly_box.py
echo "Copied."
