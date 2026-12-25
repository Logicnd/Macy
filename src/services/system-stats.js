import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function readCpuTotals() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.irq +
      cpu.times.idle;
  }
  return { idle, total, cores: cpus.length, model: cpus[0]?.model?.trim() || 'CPU' };
}

export class SystemStatsService {
  constructor(config) {
    this.config = config;
    this._prevCpu = readCpuTotals();
  }

  async _getDiskInfo() {
    if (typeof fs.statfs !== 'function') return null;
    try {
      const root = path.parse(this.config.rootDir).root || '/';
      const info = await fs.statfs(root);
      const total = info.blocks * info.bsize;
      const free = info.bfree * info.bsize;
      const used = total - free;
      return {
        mount: root,
        totalGb: Number((total / 1073741824).toFixed(1)),
        usedGb: Number((used / 1073741824).toFixed(1)),
        freeGb: Number((free / 1073741824).toFixed(1)),
        percent: total > 0 ? Math.round((used / total) * 100) : 0,
      };
    } catch {
      return null;
    }
  }

  async getStats() {
    const nextCpu = readCpuTotals();
    const totalDiff = nextCpu.total - this._prevCpu.total;
    const idleDiff = nextCpu.idle - this._prevCpu.idle;
    const cpuPercent =
      totalDiff > 0 ? Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100))) : 0;
    this._prevCpu = nextCpu;

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const disk = await this._getDiskInfo();

    return {
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      lanIp: this.config.publicHost,
      uptimeSec: Math.floor(os.uptime()),
      cpuPercent,
      cpuCores: nextCpu.cores,
      cpuModel: nextCpu.model,
      memory: {
        totalGb: Number((totalMem / 1073741824).toFixed(1)),
        usedGb: Number((usedMem / 1073741824).toFixed(1)),
        freeGb: Number((freeMem / 1073741824).toFixed(1)),
        percent: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
      },
      disk,
      timestamp: new Date().toISOString(),
    };
  }
}
