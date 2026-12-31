// 只从页面入口和固定静态文件生成发布目录，不复制整个工作区。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { transformSync } = require('esbuild');
const generateIcons = require('./generate-icons.cjs');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'dist');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const write = (file, data) => fs.writeFileSync(path.join(out, file), data);
const digest = data => createHash('sha256').update(data).digest('hex').slice(0, 16);

function bundle(source, loader) {
  const { code } = transformSync(source, {
    loader, minify: true, charset: 'utf8', legalComments: 'inline',
    target: ['safari16', 'chrome100', 'firefox100'],
  });
  const file = 'bundles/app-' + digest(code) + '.' + loader;
  write(file, code);
  return file;
}

async function build() {
  for (const folder of ['assets', 'bundles']) {
    fs.mkdirSync(path.join(out, folder), { recursive: true });
  }

  const scripts = [];
  let html = read('index.html').replace(/<script src="\.\/([^"]+)"><\/script>/g, (_, file) => {
    if (!/^[a-z][a-z0-9-]*\.js$/.test(file)) throw new Error('不支持的入口脚本 ' + file);
    scripts.push(file);
    return '';
  });
  if (!scripts.includes('app.js') || !html.includes('href="./style.css"') || html.includes('<script src=')) {
    throw new Error('请检查 index.html 的脚本和样式入口');
  }
  const js = bundle(scripts.map(read).join('\n;\n'), 'js');
  const css = bundle(read('style.css'), 'css');
  html = html.replace('href="./style.css"', 'href="./' + css + '"')
    .replace('</head>', '<script defer src="./' + js + '"></script>\n</head>');
  write('index.html', html);
  for (const file of ['manifest.webmanifest', 'assets/shop.svg']) write(file, read(file));
  const icons = await generateIcons(path.join(out, 'assets'));

  // 让应用入口、图标、清单或缓存逻辑的变化都能触发版本更新。
  const files = ['./', css, js, 'manifest.webmanifest', 'assets/shop.svg', ...icons.map(name => 'assets/' + name)];
  const worker = read('sw.js');
  const marker = '// end-precache';
  if (!worker.includes(marker)) throw new Error('sw.js 缺少预缓存清单标记');
  const hash = createHash('sha256').update(worker);
  for (const file of files) {
    hash.update(file).update(fs.readFileSync(path.join(out, file === './' ? 'index.html' : file)));
  }
  const version = hash.digest('hex').slice(0, 16);
  write('sw.js', "const VERSION = '" + version + "';\nconst files = " + JSON.stringify(files) + ';\n' +
    worker.slice(worker.indexOf(marker) + marker.length));

  // 本地重复构建只清理本工具以前生成的包，其他意外文件应阻止发布。
  const allowed = new Set(['index.html', 'sw.js', 'assets', 'bundles', ...files]);
  for (const name of fs.readdirSync(out, { recursive: true })) {
    const file = name.split(path.sep).join('/');
    if (allowed.has(file)) continue;
    if (!/^bundles\/app-[a-f0-9]{16}\.(js|css)$/.test(file)) throw new Error('发布目录中有多余的文件 ' + file);
    fs.unlinkSync(path.join(out, file));
  }
  console.log('发布目录 dist，脚本 ' + scripts.length + ' → 1，预缓存 ' + files.length + ' 项，版本 ' + version);
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
