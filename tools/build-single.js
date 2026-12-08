#!/usr/bin/env node
// index.html이 참조하는 CSS·JS를 모두 인라인해 파일 하나짜리 dist/starfleet.html을 만든다.
// 공유·배포용(파일 하나만 보내면 바로 실행). 사용법: node tools/build-single.js
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

html = html.replace(/<link rel="stylesheet" href="([^"]+)"\s*\/?>/g, (_, href) => {
  const css = fs.readFileSync(path.join(ROOT, href), 'utf8');
  return `<style>\n${css}\n</style>`;
});
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, src) => {
  const js = fs.readFileSync(path.join(ROOT, src), 'utf8').replace(/<\/script/gi, '<\\/script');
  return `<script>\n// ── ${src} ──\n${js}\n</script>`;
});

const out = path.join(ROOT, 'dist', 'starfleet.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`${path.relative(ROOT, out)} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
