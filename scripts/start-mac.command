#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
exec node bin/dbflow.js start
