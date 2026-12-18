#!/usr/bin/env node
'use strict';

const { main } = require('../src/cli');

main(process.argv.slice(2)).catch(function (err) {
  console.error('出错了：' + (err && err.message ? err.message : err));
  process.exit(1);
});
