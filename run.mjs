/**
 * SPORTY SYSTEM - ALL-IN-ONE SINGLE TERMINAL RUNNER
 * File: run.mjs
 *
 * Chạy đồng bộ toàn bộ 6 dịch vụ trong DUY NHẤT 1 CỬA SỔ TERMINAL:
 * - 1-Identity-Catalog-Service (Port 5001)
 * - 2-Booking-Service (Port 5002)
 * - 3-Payment-Service (Port 5003)
 * - 4-AI-Service (Port 5004)
 * - API Gateway (Port 5000)
 * - Frontend Web UI (Port 5173)
 *
 * Khi nhấn Ctrl + C, toàn bộ tiến trình sẽ tự động dừng sạch sẽ.
 */

import { spawn, execSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isWin = process.platform === 'win32';
const noOpen = process.argv.includes('--no-open') || process.env.NO_OPEN === '1';

// Màu sắc ANSI cho từng dịch vụ
const COLORS = {
  RESET: '\x1b[0m',
  BOLD: '\x1b[1m',
  IDENTITY: '\x1b[36m', // Cyan
  BOOKING: '\x1b[32m',  // Green
  PAYMENT: '\x1b[33m',  // Yellow
  AISRV: '\x1b[35m',    // Magenta
  GATEWAY: '\x1b[34m',  // Blue
  FRONTEND: '\x1b[95m', // Bright Purple / Pink
  SYSTEM: '\x1b[96m',   // Light Cyan
};

console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}`);
console.log(`${COLORS.BOLD}${COLORS.SYSTEM} 🚀 SPORTY ALL-IN-ONE LAUNCHER (CHẠY TOÀN BỘ DỰ ÁN TRONG 1 LỆNH ./run)  ${COLORS.RESET}`);
console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}\n`);

const TARGET_PORTS = [5000, 5001, 5002, 5003, 5004, 5173];

function freePorts(ports, stopOtherRunners = false) {
  if (isWin) {
    if (stopOtherRunners) {
      try {
        execSync(
          `powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \\"Name = 'node.exe'\\" -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.CommandLine -match 'run\\.mjs' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>&1 | Out-Null }"`,
          { stdio: 'ignore' }
        );
      } catch {}
    }
    for (const port of ports) {
      try {
        execSync(
          `powershell -NoProfile -ExecutionPolicy Bypass -Command "(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).OwningProcess | Where-Object { $_ -gt 4 -and $_ -ne ${process.pid} } | ForEach-Object { taskkill /PID $_ /T /F 2>&1 | Out-Null }"`,
          { stdio: 'ignore' }
        );
      } catch {}
    }
  } else {
    if (stopOtherRunners) {
      try {
        execSync(`pkill -f "node.*run\\.mjs"`, { stdio: 'ignore' });
      } catch {}
    }
    for (const p of ports) {
      try {
        execSync(`fuser -k ${p}/tcp`, { stdio: 'ignore' });
      } catch {}
    }
  }
}

// 1. Giải phóng tiến trình ./run cũ và các cổng cũ nếu có
console.log(`${COLORS.SYSTEM}[SYSTEM] Đang kiểm tra và giải phóng các cổng ${TARGET_PORTS.join(', ')}...${COLORS.RESET}`);
freePorts(TARGET_PORTS, true);

// 1.2. Tự động đồng bộ DB_SERVER trong các file .env nếu đang trỏ sang tên máy tính khác
function ensureValidDbServerInEnvFiles() {
  const currentHost = os.hostname().toLowerCase();
  const validLocalHosts = new Set(['localhost', '127.0.0.1', '.', '(local)', currentHost]);
  const envFiles = [
    path.join(__dirname, '.env'),
    path.join(__dirname, 'services', '1-identity-catalog-service', '.env'),
    path.join(__dirname, 'services', '2-booking-service', '.env'),
    path.join(__dirname, 'services', '3-payment-service', '.env'),
    path.join(__dirname, 'services', '4-ai-service', '.env'),
  ];

  for (const envPath of envFiles) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const content = fs.readFileSync(envPath, 'utf-8');
      const updated = content.replace(/^DB_SERVER=(.+)$/gm, (match, rawVal) => {
        const hostPart = rawVal.trim().split('\\')[0].toLowerCase();
        if (!validLocalHosts.has(hostPart)) {
          const instancePart = rawVal.trim().split('\\')[1];
          const nextServer = instancePart ? `localhost\\${instancePart}` : 'localhost';
          console.log(`${COLORS.SYSTEM}[SYSTEM] Tự động cập nhật DB_SERVER=${nextServer} trong ${path.relative(__dirname, envPath) || '.env'}${COLORS.RESET}`);
          return `DB_SERVER=${nextServer}`;
        }
        return match;
      });
      if (updated !== content) {
        fs.writeFileSync(envPath, updated, 'utf-8');
      }
    } catch {}
  }
}
ensureValidDbServerInEnvFiles();

// 1.3. Kiểm tra một cổng TCP đang lắng nghe hay chưa
function checkPortListening(port, host = '127.0.0.1', timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

// 1.5. Tự động kiểm tra và bật máy chủ Local LLM Ollama (127.0.0.1:11434) nếu có
const ollamaListening = await checkPortListening(11434, '127.0.0.1', 500);
if (!ollamaListening) {
  const defaultOllamaExe = isWin
    ? path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe')
    : '/usr/local/bin/ollama';
  let ollamaCmd = null;
  if (fs.existsSync(defaultOllamaExe)) {
    ollamaCmd = defaultOllamaExe;
  } else {
    try {
      execSync(isWin ? 'where.exe ollama' : 'which ollama', { stdio: 'ignore' });
      ollamaCmd = 'ollama';
    } catch {}
  }

  if (ollamaCmd) {
    console.log(`${COLORS.AISRV}[OLLAMA ] Đang tự động khởi động máy chủ Local LLM Ollama (Offline 127.0.0.1:11434)...${COLORS.RESET}`);
    const ollamaChild = spawn(ollamaCmd, ['serve'], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_NOPRUNE: '1' },
    });
    ollamaChild.on('error', () => {});
    ollamaChild.unref();
  } else {
    console.log(`${COLORS.AISRV}[OLLAMA ] Không phát hiện Ollama (AI Service sẽ chạy chế độ Rule-based / ML nội bộ).${COLORS.RESET}`);
  }
} else {
  console.log(`${COLORS.AISRV}[OLLAMA ] ✅ Máy chủ Local LLM Ollama đang hoạt động sẵn sàng trên 127.0.0.1:11434 (Hỗ trợ 100% Offline)${COLORS.RESET}`);
}

// 1.6. Tự động kiểm tra node_modules và bản build dist/main.js cho các dịch vụ Node/NestJS
const npmCmd = isWin ? 'npm.cmd' : 'npm';
function ensureNodeServiceReady(serviceName, serviceDir, needsDistBuild = false) {
  const nmPath = path.join(serviceDir, 'node_modules');
  if (!fs.existsSync(nmPath)) {
    console.log(`${COLORS.SYSTEM}[SYSTEM] Đang cài đặt thư viện cho ${serviceName} (npm install)...${COLORS.RESET}`);
    execSync(`${npmCmd} install`, { cwd: serviceDir, stdio: 'inherit' });
  }
  if (needsDistBuild) {
    const distMain = path.join(serviceDir, 'dist', 'main.js');
    if (!fs.existsSync(distMain)) {
      console.log(`${COLORS.SYSTEM}[SYSTEM] Đang biên dịch mã nguồn cho ${serviceName} (npm run build)...${COLORS.RESET}`);
      execSync(`${npmCmd} run build`, { cwd: serviceDir, stdio: 'inherit' });
    }
  }
}

ensureNodeServiceReady('1-identity-catalog-service', path.join(__dirname, 'services', '1-identity-catalog-service'), true);
ensureNodeServiceReady('2-booking-service', path.join(__dirname, 'services', '2-booking-service'), true);
ensureNodeServiceReady('3-payment-service', path.join(__dirname, 'services', '3-payment-service'), true);
ensureNodeServiceReady('api-gateway', path.join(__dirname, 'api-gateway'), true);
ensureNodeServiceReady('frontend', path.join(__dirname, 'frontend'), false);

// 1.7. Tự động tìm kiếm trình thông dịch Python phù hợp trên máy
function resolvePythonCmd() {
  const candidates = isWin
    ? [
        'py',
        'python',
        'python3',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python314', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe'),
      ]
    : ['python3', 'python'];

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue;
    try {
      const quoted = candidate.includes(' ') ? `"${candidate}"` : candidate;
      execSync(`${quoted} --version`, { stdio: 'ignore' });
      return candidate;
    } catch {}
  }

  return isWin ? 'py' : 'python3';
}
const pythonCmd = resolvePythonCmd();

// Đường dẫn Vite CLI trực tiếp giúp khởi chạy nhanh và dừng sạch không qua cmd.exe hay vite.ps1
const frontendDir = path.join(__dirname, 'frontend');
const viteBinJs = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');

// Định nghĩa các dịch vụ cần chạy
const SERVICES = [
  {
    tag: 'IDENTITY',
    port: 5001,
    color: COLORS.IDENTITY,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '1-identity-catalog-service'),
    shell: false,
  },
  {
    tag: 'BOOKING ',
    port: 5002,
    color: COLORS.BOOKING,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '2-booking-service'),
    shell: false,
  },
  {
    tag: 'PAYMENT ',
    port: 5003,
    color: COLORS.PAYMENT,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '3-payment-service'),
    shell: false,
  },
  {
    tag: 'AI-SRV  ',
    port: 5004,
    color: COLORS.AISRV,
    cmd: pythonCmd,
    args: ['-u', '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '5004'],
    cwd: path.join(__dirname, 'services', '4-ai-service'),
    shell: false,
  },
  {
    tag: 'GATEWAY ',
    port: 5000,
    color: COLORS.GATEWAY,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'api-gateway'),
    shell: false,
  },
  fs.existsSync(viteBinJs)
    ? {
        tag: 'FRONTEND',
        port: 5173,
        color: COLORS.FRONTEND,
        cmd: process.execPath,
        args: [viteBinJs],
        cwd: frontendDir,
        shell: false,
      }
    : {
        tag: 'FRONTEND',
        port: 5173,
        color: COLORS.FRONTEND,
        cmd: isWin ? 'cmd.exe' : 'npm',
        args: isWin ? ['/c', 'npm run dev'] : ['run', 'dev'],
        cwd: frontendDir,
        shell: false,
      },
];

const processes = [];
let isShuttingDown = false;

function logPrefixed(tag, color, line) {
  if (!line || !line.trim()) return;
  if (line.includes('DeprecationWarning')) return;
  console.log(`${color}[${tag}]${COLORS.RESET} ${line}`);
}

function attachStream(stream, tag, color) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf-8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      logPrefixed(tag, color, line);
    }
  });
}

// 2. Khởi chạy từng dịch vụ (kèm cơ chế tự động khởi động lại nếu bị ngắt đột ngột)
function startService(s) {
  try {
    const child = spawn(s.cmd, s.args, {
      cwd: s.cwd,
      shell: s.shell,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FORCE_COLOR: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
      },
    });

    processes.push({ tag: s.tag, process: child });

    attachStream(child.stdout, s.tag, s.color);
    attachStream(child.stderr, s.tag, s.color);

    child.on('error', (err) => {
      console.error(`${s.color}[${s.tag}] Lỗi khởi chạy: ${err.message}${COLORS.RESET}`);
    });

    child.on('exit', (code) => {
      if (!isShuttingDown && code !== 0 && code !== null) {
        console.warn(`${s.color}[${s.tag}] Tiến trình dừng (code ${code}), tự động khởi động lại sau 2s...${COLORS.RESET}`);
        setTimeout(() => {
          if (!isShuttingDown) startService(s);
        }, 2000);
      }
    });
  } catch (err) {
    console.error(`${s.color}[${s.tag}] Lỗi: ${err.message}${COLORS.RESET}`);
  }
}

for (const s of SERVICES) {
  startService(s);
}

// 3. Chờ tất cả cổng thực sự lắng nghe rồi thông báo & mở trình duyệt
async function waitForAllServicesAndNotify() {
  const deadline = Date.now() + 35000;
  let readyMap = new Map();

  while (!isShuttingDown && Date.now() < deadline) {
    const checks = await Promise.all(
      SERVICES.map(async (s) => [s.port, await checkPortListening(s.port, '127.0.0.1', 400)])
    );
    readyMap = new Map(checks);
    if ([...readyMap.values()].every(Boolean)) {
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (isShuttingDown) return;

  console.log(`\n${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM} ✅ TẤT CẢ DỊCH VỤ ĐÃ SẴN SÀNG TRONG 1 CỬA SỔ DUY NHẤT!                  ${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}`);
  console.log(` 🌐 ${COLORS.BOLD}Giao diện Web Frontend:${COLORS.RESET}  http://localhost:5173`);
  console.log(` 🚪 ${COLORS.BOLD}API Gateway:${COLORS.RESET}             http://localhost:5000`);
  console.log(` 📖 ${COLORS.BOLD}Tài liệu Swagger API:${COLORS.RESET}    http://localhost:5000/api/docs`);
  console.log(` 🔐 ${COLORS.BOLD}Identity & Catalog:${COLORS.RESET}      http://localhost:5001`);
  console.log(` 📅 ${COLORS.BOLD}Booking Service:${COLORS.RESET}         http://localhost:5002`);
  console.log(` 💳 ${COLORS.BOLD}Payment Service:${COLORS.RESET}         http://localhost:5003`);
  console.log(` 🤖 ${COLORS.BOLD}AI Service (FastAPI):${COLORS.RESET}    http://localhost:5004/docs`);
  console.log(` 💡 ${COLORS.BOLD}Nhấn Ctrl + C để dừng tất cả dịch vụ.${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}\n`);

  if (!noOpen) {
    try {
      if (isWin) {
        execSync('start http://localhost:5173', { stdio: 'ignore' });
      } else if (process.platform === 'darwin') {
        execSync('open http://localhost:5173', { stdio: 'ignore' });
      } else {
        execSync('xdg-open http://localhost:5173', { stdio: 'ignore' });
      }
    } catch {}
  }
}

waitForAllServicesAndNotify();

// 4. Xử lý dừng sạch khi người dùng nhấn Ctrl + C
function cleanupAndExit() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n${COLORS.SYSTEM}[SYSTEM] Đang dừng tất cả dịch vụ...${COLORS.RESET}`);
  for (const p of processes) {
    try {
      if (p.process && p.process.pid) {
        if (isWin) {
          execSync(`taskkill /PID ${p.process.pid} /T /F`, { stdio: 'ignore' });
        } else {
          p.process.kill('SIGTERM');
        }
      }
    } catch {}
  }

  freePorts(TARGET_PORTS);

  console.log(`${COLORS.SYSTEM}[SYSTEM] ✅ Đã dừng toàn bộ dịch vụ và giải phóng các cổng.${COLORS.RESET}`);
  process.exit(0);
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
