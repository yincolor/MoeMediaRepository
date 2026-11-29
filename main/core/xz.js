/**
 * xz.js - XZ 流式解压工具模块
 *
 * 基于 xz-decompress（WebAssembly 实现，无需原生依赖）将 .xz 压缩文件
 * 以流式方式解压到目标文件：整个过程中不会把压缩包或解压结果整体读入内存，
 * 适合数 GB 级别的数据库文件。
 */
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { XzReadableStream } = require('xz-decompress');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0');

/**
 * 校验文件是否为 SQLite 数据库（读取前 16 字节）
 * @param {string} filePath
 * @returns {boolean}
 */
function hasSqliteHeader(filePath) {
  const header = Buffer.alloc(SQLITE_HEADER.length);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    return bytesRead === header.length && header.equals(SQLITE_HEADER);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 流式解压 xz 文件到目标文件（先写临时文件，校验通过后再原子重命名）
 *
 * 写入过程中使用 `<destPath>.tmp`，避免解压中断（断电 / 强杀）时留下
 * 不完整的数据库文件被后续启动误判为“已解压”。
 *
 * @param {string} sourcePath - .xz 压缩文件路径
 * @param {string} destPath - 解压后的目标文件路径
 * @returns {Promise<void>}
 */
async function decompressXzFile(sourcePath, destPath) {
  const tmpPath = `${destPath}.tmp`;

  try {
    await pipeline(
      Readable.fromWeb(new XzReadableStream(Readable.toWeb(fs.createReadStream(sourcePath)))),
      fs.createWriteStream(tmpPath)
    );

    if (!hasSqliteHeader(tmpPath)) {
      throw new Error('解压结果不是有效的 SQLite 数据库（文件头校验失败）');
    }

    fs.renameSync(tmpPath, destPath);
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
}

module.exports = { decompressXzFile, hasSqliteHeader };
