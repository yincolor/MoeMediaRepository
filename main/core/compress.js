/**
 * compress.js - gzip 压缩 / 解压工具模块
 *
 * 基于 Node 内置 zlib，用于处理更新接口返回的 gzip 数据。
 * 大体积 xz 文件的流式解压见 core/xz.js。
 */
const zlib = require('node:zlib');

/**
 * 同步压缩字符串为 gzip Buffer
 * @param {string} str - 需要压缩的字符串
 * @param {string} encoding - 字符串编码，默认 utf8
 * @returns {Buffer} 压缩结果
 */
function compressStringSync(str, encoding = 'utf8') {
    const input = Buffer.from(str, encoding);
    return zlib.gzipSync(input, { level: 9 });
}

/**
 * 同步解压 gzip Buffer 为字符串
 * @param {Buffer} buffer - gzip 压缩数据
 * @param {string} encoding - 字符串编码，默认 utf8
 * @returns {string} 解压后的字符串
 */
function decompressBufferSync(buffer, encoding = 'utf8') {
    const decompressed = zlib.gunzipSync(buffer);
    return decompressed.toString(encoding);
}

module.exports = { compressStringSync, decompressBufferSync };
