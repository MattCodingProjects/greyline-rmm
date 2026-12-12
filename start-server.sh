#!/bin/bash
echo "Starting Greyline server on http://localhost:3001 ..."
# Must run from server/ — dotenv loads .env relative to cwd, and .env lives in server/.
cd "$(dirname "$0")/server"
node index.js
