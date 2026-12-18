#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
exec node bin/doubao-daddy.js start
