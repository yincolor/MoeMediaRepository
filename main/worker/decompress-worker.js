/**
 * decompress-worker.js - 数据库解压线程
 *
 * 在独立的 worker 线程中执行 xz 流式解压，避免 WASM 解码阻塞主进程
 * 的事件循环（窗口操作、退出响应等）。
 */
const { parentPort, workerData } = require('node:worker_threads');
const { decompressXzFile } = require('../core/xz.js');

async function run() {
    try {
        await decompressXzFile(workerData.sourcePath, workerData.destPath);
        parentPort.postMessage({ type: 'done' });
    } catch (error) {
        parentPort.postMessage({ type: 'error', message: error.message });
    }
}

run();
