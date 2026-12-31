// 本地使用 node tools/generate-icons.cjs，发布时由构建脚本指定输出目录。
const path = require('node:path');
const sharp = require('sharp');

const assets = path.resolve(__dirname, '../assets');
async function generateIcons(destination = assets) {
  const source = sharp(path.join(assets, 'shop.svg'), { density: 288 });
  const names = [];
  for (const size of [180, 192, 512]) {
    const name = 'shop-' + size + '.png';
    await source.clone().resize(size, size).removeAlpha().png()
      .toFile(path.join(destination, name));
    names.push(name);
  }
  return names;
}

module.exports = generateIcons;
if (require.main === module) {
  generateIcons().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
