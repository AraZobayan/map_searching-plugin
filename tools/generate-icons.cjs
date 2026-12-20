// 发布前在项目根目录运行 node tools/generate-icons.cjs。仅生成图标时需安装 sharp。
const path = require('node:path');
const sharp = require('sharp');

const assets = path.resolve(__dirname, '../assets');
async function generateIcons() {
  const source = sharp(path.join(assets, 'shop.svg'), { density: 288 });
  for (const size of [180, 192, 512]) {
    await source.clone().resize(size, size).removeAlpha().png()
      .toFile(path.join(assets, 'shop-' + size + '.png'));
  }
}

generateIcons().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
