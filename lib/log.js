'use strict';

/**
 * 日志：log/YYYY-MM-DD.log
 * 行格式 2026-11-26 15:54:00 - INFO - message
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function dayFile(d = new Date()) {
  return path.join(config.logDir, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`);
}

let echoToConsole = true;

function write(level, message) {
  const line = `${stamp()} - ${level} - ${message}\n`;
  try {
    fs.mkdirSync(config.logDir, { recursive: true });
    fs.appendFileSync(dayFile(), line, 'utf8');
  } catch {
    /* 日志失败不影响主流程 */
  }
  if (!echoToConsole) return;
  if (level === 'ERROR') process.stderr.write(line);
  else process.stdout.write(line);
}

/** 启动完成后关闭控制台输出，日志仍写入 log/ 文件 */
function silenceConsole() {
  echoToConsole = false;
}

module.exports = {
  info: (msg) => write('INFO', msg),
  warn: (msg) => write('WARN', msg),
  error: (msg) => write('ERROR', msg),
  stamp,
  silenceConsole,
};