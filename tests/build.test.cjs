const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');

test('仅从源码构建完整的离线资源，内容改变后才更新版本和包名', async t => {
  const root = path.resolve(__dirname, '..');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(tmp, 'pwa-build-'));
  t.after(() => {
    if (path.dirname(fixture) === tmp && path.basename(fixture).startsWith('pwa-build-')) {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sources = Array.from(html.matchAll(/<script src="\.\/([a-z0-9-]+\.js)"/g), m => m[1]);
  for (const file of ['index.html', 'sw.js', 'style.css', 'manifest.webmanifest', 'assets/shop.svg',
    'tools/generate-icons.cjs', 'tools/build.cjs', ...sources]) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }

  const dist = path.join(fixture, 'dist');
  const read = name => fs.readFileSync(path.join(dist, name), 'utf8');
  function build() {
    execFileSync(process.execPath, ['tools/build.cjs'], { cwd: fixture });
    const worker = read('sw.js');
    const { version, files } = vm.runInNewContext(worker + '\n;({version: VERSION, files})', {
      self: { registration: { scope: 'https://example.org/' }, addEventListener() {} }, URL,
    });
    const page = read('index.html');
    const js = page.match(/<script defer src="\.\/(bundles\/app-[a-f0-9]{16}\.js)"/)[1];
    const css = page.match(/href="\.\/(bundles\/app-[a-f0-9]{16}\.css)"/)[1];
    assert.equal(page.match(/<script [^>]*src=/g).length, 1);
    const shell = ['./', css, js, 'manifest.webmanifest', 'assets/shop.svg',
      'assets/shop-180.png', 'assets/shop-192.png', 'assets/shop-512.png'];
    assert.deepEqual(new Set(files), new Set(shell));
    const actual = fs.readdirSync(dist, { recursive: true, withFileTypes: true })
      .filter(item => item.isFile())
      .map(item => path.relative(dist, path.join(item.parentPath, item.name)).split(path.sep).join('/'));
    assert.deepEqual(actual.sort(), ['index.html', 'sw.js', ...shell.slice(1)].sort());
    assert.match(read(js), /Copyright \(c\) 2019 xiangyuecn/);
    assert.doesNotMatch(read(js), /LOCAL_CONFIG_SENTINEL/);
    return { version, css, js };
  }

  const first = build();
  for (const size of [180, 192, 512]) {
    const image = await sharp(path.join(dist, 'assets/shop-' + size + '.png')).metadata();
    assert.deepEqual([image.width, image.height, image.format], [size, size, 'png']);
  }
  fs.writeFileSync(path.join(fixture, 'config.local.js'), 'throw new Error("LOCAL_CONFIG_SENTINEL");');
  assert.deepEqual(build(), first);
  fs.appendFileSync(path.join(fixture, 'app.js'), '\nwindow.buildTest = true;');
  const next = build();
  assert.notEqual(next.version, first.version);
  assert.notEqual(next.js, first.js);
  assert.equal(next.css, first.css);
});
