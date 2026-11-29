/**
 * lzma.js - XZ（LZMA）压缩/解压工具模块
 * 基于 node-liblzma 实现，用于与外部 xz 压缩格式交互。
 *
 * node-liblzma 是可选的本地依赖，默认不随应用安装。
 * 需要使用时执行 `npm install node-liblzma` 后即可直接调用本模块。
 */

/**
 * 懒加载 node-liblzma，避免依赖未安装时 require 本模块直接崩溃
 * @returns {{ xzSync: Function, unxzSync: Function }}
 */
function loadLiblzma() {
  try {
    return require('node-liblzma');
  } catch (error) {
    throw new Error(`node-liblzma 未安装，无法进行 xz 压缩/解压，请先执行 npm install node-liblzma（${error.message}）`);
  }
}

/**
 * 同步压缩字符串为 xz Buffer
 * @param {string} str - 需要压缩的字符串
 * @param {string} encoding - 字符串编码，默认 utf8
 * @returns {Buffer} 压缩结果
 */
function compressStringSync(str, encoding = 'utf8') {
  const { xzSync } = loadLiblzma();
  const input = Buffer.from(str, encoding);
  return xzSync(input, { preset: 9, extreme: true });
}

/**
 * 同步解压 xz Buffer 为字符串
 * @param {Buffer} buffer - xz 压缩数据
 * @param {string} encoding - 字符串编码，默认 utf8
 * @returns {string} 解压后的字符串
 */
function decompressBufferSync(buffer, encoding = 'utf8') {
  const { unxzSync } = loadLiblzma();
  const decompressed = unxzSync(buffer);
  return decompressed.toString(encoding);
}

module.exports = { compressStringSync, decompressBufferSync };
