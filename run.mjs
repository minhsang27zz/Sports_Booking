/**
 * SPORTY SYSTEM - ALL-IN-ONE SINGLE TERMINAL RUNNER
 * File: run.mjs
 * 
 * Chạy đồng bộ toàn bộ 6 dịch vụ trong DUY NHẤT 1 CỬA SỔ CMD/TERMINAL:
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
import os from 'os';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
console.log(`${COLORS.BOLD}${COLORS.SYSTEM} 🚀 SPORTY ALL-IN-ONE LAUNCHER (CHẠY TRONG 1 CỬA SỔ CMD DUY NHẤT)       ${COLORS.RESET}`);
console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}\n`);

// 1. Giải phóng các cổng cũ nếu có
console.log(`${COLORS.SYSTEM}[SYSTEM] Đang kiểm tra và giải phóng các cổng 5000-5004, 5173...${COLORS.RESET}`);
try {
  execSync(
    'powershell -NoProfile -Command "5000,5001,5002,5003,5004,5173 | ForEach-Object { Get-NetTCPConnection -LocalPort $_ -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }"',
    { stdio: 'ignore' }
  );
} catch {}

// 1.5. Tự động kiểm tra và bật máy chủ Local LLM Ollama (127.0.0.1:11434) nếu có
try {
  const ollamaListening = execSync(
    'powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { Write-Output \'YES\' }"',
    { encoding: 'utf-8' }
  ).trim();
  if (!ollamaListening.includes('YES')) {
    const defaultOllamaExe = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe');
    let ollamaCmd = null;
    if (fs.existsSync(defaultOllamaExe)) {
      ollamaCmd = defaultOllamaExe;
    } else {
      try {
        execSync('where.exe ollama', { stdio: 'ignore' });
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
} catch {}

const processes = [];

// Tự động tìm kiếm trình thông dịch Python phù hợp trên máy
function resolvePythonCmd() {
  const candidateExecutables = [
    'py',
    'python',
    'D:\\laragon\\laragon\\bin\\python\\python-3.10\\python.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe'),
  ];
  for (const candidate of candidateExecutables) {
    try {
      if (candidate.includes('\\')) {
        if (fs.existsSync(candidate)) return candidate;
      } else {
        execSync(`${candidate} --version`, { stdio: 'ignore' });
        return candidate;
      }
    } catch {}
  }
  return 'python';
}
const pythonCmd = resolvePythonCmd();

// Định nghĩa các dịch vụ cần chạy
const SERVICES = [
  {
    tag: 'IDENTITY',
    color: COLORS.IDENTITY,
    cmd: 'node',
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '1-identity-catalog-service'),
    shell: false,
  },
  {
    tag: 'BOOKING ',
    color: COLORS.BOOKING,
    cmd: 'node',
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '2-booking-service'),
    shell: false,
  },
  {
    tag: 'PAYMENT ',
    color: COLORS.PAYMENT,
    cmd: 'node',
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '3-payment-service'),
    shell: false,
  },
  {
    tag: 'AI-SRV  ',
    color: COLORS.AISRV,
    cmd: pythonCmd,
    args: ['-u', '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '5004'],
    cwd: path.join(__dirname, 'services', '4-ai-service'),
    shell: false,
  },
  {
    tag: 'GATEWAY ',
    color: COLORS.GATEWAY,
    cmd: 'node',
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'api-gateway'),
    shell: false,
  },
  {
    tag: 'FRONTEND',
    color: COLORS.FRONTEND,
    cmd: 'cmd.exe',
    args: ['/c', 'npm run dev'],
    cwd: path.join(__dirname, 'frontend'),
    shell: false,
  },
];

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
    buf = lines.pop();
    for (const line of lines) {
      logPrefixed(tag, color, line);
    }
  });
}

let isShuttingDown = false;

// 2. Khởi chạy từng dịch vụ (kèm cơ chế tự động khởi động lại nếu bị ngắt đột ngột)
function startService(s) {
  try {
    const child = spawn(s.cmd, s.args, {
      cwd: s.cwd,
      shell: s.shell,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '1' },
    });

    processes.push({ tag: s.tag, process: child });

    attachStream(child.stdout, s.tag, s.color);
    attachStream(child.stderr, s.tag, s.color);

    child.on('error', (err) => {
      console.error(`${s.color}[${s.tag}] Lỗi khởi chạy: ${err.message}${COLORS.RESET}`);
    });

    child.on('exit', (code) => {
      if (!isShuttingDown && code !== 0) {
        console.warn(`${s.color}[${s.tag}] Tiến trình dừng (code ${code}), tự động khởi động lại sau 1.5s...${COLORS.RESET}`);
        setTimeout(() => {
          if (!isShuttingDown) startService(s);
        }, 1500);
      }
    });
  } catch (err) {
    console.error(`${s.color}[${s.tag}] Lỗi: ${err.message}${COLORS.RESET}`);
  }
}

for (const s of SERVICES) {
  startService(s);
}

// 3. Thông báo và tự động mở trình duyệt sau 4 giây
setTimeout(() => {
  console.log(`\n${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM} ✅ TẤT CẢ DỊCH VỤ ĐÃ SẴN SÀNG TRONG 1 CỬA SỔ DUY NHẤT!                  ${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}`);
  console.log(` 🌐 ${COLORS.BOLD}Giao diện Web Frontend:${COLORS.RESET}  http://localhost:5173`);
  console.log(` 🚪 ${COLORS.BOLD}API Gateway:${COLORS.RESET}             http://localhost:5000`);
  console.log(` 📖 ${COLORS.BOLD}Tài liệu Swagger API:${COLORS.RESET}    http://localhost:5000/api/docs`);
  console.log(` 💡 ${COLORS.BOLD}Nhấn Ctrl + C để dừng tất cả dịch vụ.${COLORS.RESET}`);
  console.log(`${COLORS.BOLD}${COLORS.SYSTEM}========================================================================${COLORS.RESET}\n`);

  try {
    execSync('start http://localhost:5173', { stdio: 'ignore' });
  } catch {}
}, 4500);

// 4. Xử lý dừng sạch khi người dùng nhấn Ctrl + C
function cleanupAndExit() {
  isShuttingDown = true;
  console.log(`\n${COLORS.SYSTEM}[SYSTEM] Đang dừng tất cả dịch vụ...${COLORS.RESET}`);
  for (const p of processes) {
    try {
      p.process.kill('SIGINT');
      p.process.kill('SIGTERM');
    } catch {}
  }

  try {
    execSync(
      'powershell -NoProfile -Command "5000,5001,5002,5003,5004,5173 | ForEach-Object { Get-NetTCPConnection -LocalPort $_ -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }"',
      { stdio: 'ignore' }
    );
  } catch {}

  console.log(`${COLORS.SYSTEM}[SYSTEM] ✅ Đã dừng toàn bộ dịch vụ và giải phóng các cổng.${COLORS.RESET}`);
  process.exit(0);
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
