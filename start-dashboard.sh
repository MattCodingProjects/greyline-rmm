#!/bin/bash
echo "Starting Greyline dashboard at http://localhost:5173 ..."
cd "$(dirname "$0")/dashboard"
npm run dev
