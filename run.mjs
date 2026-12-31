/**
 * SPORTY local launcher. Web and Android share the same backend processes.
 * Ctrl+C only stops the services started by this terminal.
 */
import { acquireStartupLock, canReadFields, isSportyService, planServices, targetPorts } from './launcher/services.mjs';
import { spawn, spawnSync, execSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isWin = process.platform === 'win32';
const cliArgs = process.argv.slice(2);

if (cliArgs.includes('--help') || cliArgs.includes('-h')) {
  console.log(`SPORTY All-in-One Launcher (run.mjs)
Usage: ./run [options]

Options:
  --no-open       Do not open the browser
  --backend-only  Start only the shared API gateway and backend services
  --mobile        Start the shared backend and launch Android without Vite
  --skip-build    Reuse the existing Android debug APK with --mobile
  --rebuild       Rebuild NestJS services that need to be started
  -h, --help      Show this help message and exit

Services:
  5173  Frontend Web UI (Vite)
  5000  API Gateway (Swagger: http://localhost:5000/api/docs)
  5001  1-Identity-Catalog-Service
  5002  2-Booking-Service
  5003  3-Payment-Service
  5004  4-AI-Service (FastAPI: http://localhost:5004/docs)
`);
  process.exit(0);
}

const mobile = cliArgs.includes('--mobile');
const includeFrontend = !mobile && !cliArgs.includes('--backend-only');
const noOpen = !includeFrontend || cliArgs.includes('--no-open') || process.env.NO_OPEN === '1';
const forceRebuild = cliArgs.includes('--rebuild') || process.env.FORCE_REBUILD === '1';

// Màu sắc ANSI cho từng dịch vụ
const COLORS = {
  RESET: '\x1b[0m',
  BOLD: '\x1b[1m',
  RED: '\x1b[31m',
  GREEN: '\x1b[32m',
  YELLOW: '\x1b[33m',
  IDENTITY: '\x1b[36m', // Cyan
  BOOKING: '\x1b[32m',  // Green
  PAYMENT: '\x1b[33m',  // Yellow
  AISRV: '\x1b[35m',    // Magenta
  GATEWAY: '\x1b[34m',  // Blue
  FRONTEND: '\x1b[95m', // Bright Purple / Pink
  SYSTEM: '\x1b[96m',   // Light Cyan
};

const TARGET_PORTS = targetPorts(includeFrontend);
console.log(`${COLORS.SYSTEM}[SPORTY] ${mobile ? 'Android' : includeFrontend ? 'Web' : 'Backend'} • Dùng chung backend và SQL Server${COLORS.RESET}`);

function resolvePowerShellExe() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const fullPath = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(fullPath) ? fullPath : 'powershell.exe';
}

// 1.2. Tự động đồng bộ DB_SERVER trong các file .env nếu đang trỏ sang tên máy tính khác
// Bảo toàn nguyên vẹn DB_SERVER=LAPTOP-89PPR49Q (so khớp hostname không phân biệt hoa thường) và các địa chỉ local
function ensureValidDbServerInEnvFiles() {
  const currentHost = os.hostname().toLowerCase();
  const validLocalHosts = new Set([
    'localhost',
    '127.0.0.1',
    '::1',
    '.',
    '(local)',
    'localhost.localdomain',
    currentHost,
  ]);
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
      const updated = content.replace(/^([ \t]*DB_SERVER[ \t]*=[ \t]*)([^\r\n#]*)(.*)$/gm, (match, prefix, rawVal, suffix) => {
        const trimmed = rawVal.trim();
        if (!trimmed) return match;
        const quoteChar = (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))
          ? trimmed[0]
          : '';
        const unquoted = quoteChar ? trimmed.slice(1, -1).trim() : trimmed;
        const hostOnly = unquoted.split('\\')[0].split(',')[0].trim().toLowerCase();
        if (!hostOnly || validLocalHosts.has(hostOnly)) {
          return match;
        }
        const rest = unquoted.slice(hostOnly.length);
        const nextServer = `localhost${rest}`;
        const formatted = quoteChar ? `${quoteChar}${nextServer}${quoteChar}` : nextServer;
        console.log(`${COLORS.SYSTEM}[SYSTEM] Tự động cập nhật DB_SERVER=${nextServer} trong ${path.relative(__dirname, envPath) || '.env'} (trước đó: ${unquoted})${COLORS.RESET}`);
        return `${prefix}${formatted}${suffix}`;
      });
      if (updated !== content) {
        fs.writeFileSync(envPath, updated, 'utf-8');
      }
    } catch {}
  }
}
// 1.3. Kiểm tra một cổng TCP đang lắng nghe hay chưa (kiểm tra cả IPv4 127.0.0.1 và IPv6 ::1)
function checkTcpConnect(port, host, timeoutMs = 500) {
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

async function checkPortListening(port, host = '127.0.0.1', timeoutMs = 500) {
  if (await checkTcpConnect(port, host, timeoutMs)) {
    return true;
  }
  if (host === '127.0.0.1') {
    return checkTcpConnect(port, '::1', Math.min(timeoutMs, 300));
  }
  return false;
}

// Take the lock before probing ports: the other launcher may still be compiling.
const releaseStartup = await acquireStartupLock();
const { running, reservations } = await planServices(TARGET_PORTS, checkPortListening).catch(error => {
  console.error(`[SPORTY] ${error.message}`);
  process.exit(1);
});
const needsStart = port => reservations.has(port);
const needsBackend = TARGET_PORTS.some(port => port !== 5173 && needsStart(port));
if (running.size) {
  console.log(`[SPORTY] Dùng lại dịch vụ trên cổng ${[...running].sort().join(', ')}. Giữ mở terminal đã chạy các dịch vụ này.`);
}
if (needsBackend && running.size === 0) ensureValidDbServerInEnvFiles();

// 1.4. Kiểm tra SQL Server (bắt buộc cho các dịch vụ Backend)
function getConfiguredDbConfig() {
  const rootEnvPath = path.join(__dirname, '.env');
  const cfg = {
    server: process.env.DB_SERVER || 'localhost',
    port: parseInt(process.env.DB_PORT || '', 10) || 1433,
    encrypt: process.env.DB_ENCRYPT === 'true',
  };
  if (fs.existsSync(rootEnvPath)) {
    try {
      const content = fs.readFileSync(rootEnvPath, 'utf-8');
      const serverMatch = content.match(/^[ \t]*DB_SERVER[ \t]*=[ \t]*["']?([^\r\n#"']+)["']?/m);
      if (serverMatch && serverMatch[1].trim()) {
        cfg.server = serverMatch[1].trim();
      }
      const portMatch = content.match(/^[ \t]*DB_PORT[ \t]*=[ \t]*["']?(\d+)["']?/m);
      if (portMatch) {
        const parsed = parseInt(portMatch[1], 10);
        if (parsed > 0 && parsed <= 65535) cfg.port = parsed;
      }
      const encMatch = content.match(/^[ \t]*DB_ENCRYPT[ \t]*=[ \t]*["']?([^\r\n#"']+)["']?/m);
      if (encMatch) {
        cfg.encrypt = encMatch[1].trim().toLowerCase() === 'true';
      }
    } catch {}
  }
  return cfg;
}

async function checkBackendDependencies() {
  const dbCfg = getConfiguredDbConfig();
  const dbPort = dbCfg.port;
  const dbServerHost = dbCfg.server.split('\\')[0].split(',')[0].trim() || '127.0.0.1';
  let mssqlListening =
    (await checkPortListening(dbPort, '127.0.0.1', 500)) ||
    (dbServerHost.toLowerCase() !== 'localhost' && dbServerHost !== '127.0.0.1'
      ? await checkPortListening(dbPort, dbServerHost, 500)
      : false);

  if (!mssqlListening && isWin) {
    try {
      const svcRes = spawnSync('sc.exe', ['query', 'MSSQLSERVER'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      if (svcRes.stdout && /STOPPED/i.test(svcRes.stdout)) {
        console.log(`${COLORS.SYSTEM}[MSSQL  ] Dịch vụ MSSQLSERVER đang tắt, thử khởi động...${COLORS.RESET}`);
        spawnSync('net.exe', ['start', 'MSSQLSERVER'], { stdio: 'ignore', windowsHide: true });
        mssqlListening = await checkPortListening(dbPort, '127.0.0.1', 1000);
      }
    } catch {}
  }

  if (mssqlListening) {
    console.log(
      `${COLORS.SYSTEM}[MSSQL  ] ✅ SQL Server đang hoạt động (${dbCfg.server}:${dbPort}, Encrypt=${dbCfg.encrypt})${COLORS.RESET}`
    );
  } else {
    console.log(
      `${COLORS.YELLOW}[MSSQL  ] ⚠️ Không phát hiện SQL Server (${dbCfg.server}:${dbPort}) — hãy bật dịch vụ SQL Server (services.msc / net start MSSQLSERVER) hoặc Docker (docker compose up -d sqlserver).${COLORS.RESET}`
    );
  }

  // 1.5. Kiểm tra RabbitMQ (tùy chọn - Booking & Payment có cơ chế Fallback REST nội bộ)
  const rabbitListening = await checkPortListening(5672, '127.0.0.1', 400);
  if (rabbitListening) {
    console.log(`${COLORS.SYSTEM}[RABBIT ] ✅ RabbitMQ đang hoạt động trên 127.0.0.1:5672${COLORS.RESET}`);
  } else {
    console.log(`${COLORS.SYSTEM}[RABBIT ] ℹ️ Không phát hiện RabbitMQ trên 127.0.0.1:5672 (Booking/Payment sẽ chạy chế độ Fallback REST nội bộ — không bắt buộc).${COLORS.RESET}`);
  }
}
if (needsBackend) await checkBackendDependencies();

// 1.6. Tự động kiểm tra và bật máy chủ Local LLM Ollama (127.0.0.1:11434) nếu có (tùy chọn)
function resolveValidOllamaModelsDir() {
  const configured = String(process.env.OLLAMA_MODELS || '').trim();
  if (configured && fs.existsSync(configured)) {
    return { modelsDir: configured, fallbackFrom: null };
  }
  const winFallbackDir = 'D:\\OllamaModels';
  if (isWin && fs.existsSync(winFallbackDir)) {
    return {
      modelsDir: winFallbackDir,
      fallbackFrom: configured || '(chưa thiết lập)',
    };
  }
  const homeModelsDir = path.join(os.homedir(), '.ollama', 'models');
  if (fs.existsSync(homeModelsDir)) {
    return {
      modelsDir: homeModelsDir,
      fallbackFrom: configured || null,
    };
  }
  return { modelsDir: null, fallbackFrom: configured || null };
}

async function ensureOllama() {
  const ollamaListening = await checkPortListening(11434, '127.0.0.1', 400);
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
      const { modelsDir, fallbackFrom } = resolveValidOllamaModelsDir();
      const ollamaEnv = { ...process.env, OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_NOPRUNE: '1' };
      if (modelsDir) {
        ollamaEnv.OLLAMA_MODELS = modelsDir;
      } else {
        delete ollamaEnv.OLLAMA_MODELS;
      }
      if (fallbackFrom && modelsDir) {
        console.log(
          `${COLORS.YELLOW}[OLLAMA ] ⚠️ OLLAMA_MODELS=${fallbackFrom} không hợp lệ/chưa có — dùng thư mục models: ${modelsDir}${COLORS.RESET}`
        );
      } else if (modelsDir) {
        console.log(`${COLORS.AISRV}[OLLAMA ] ℹ️ Thư mục OLLAMA_MODELS đã chọn: ${modelsDir}${COLORS.RESET}`);
      }
      console.log(`${COLORS.AISRV}[OLLAMA ] Đang khởi động máy chủ Local LLM Ollama nền (127.0.0.1:11434, tùy chọn)...${COLORS.RESET}`);
      try {
        const ollamaChild = spawn(ollamaCmd, ['serve'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: ollamaEnv,
        });
        ollamaChild.on('error', () => {});
        ollamaChild.unref();

        let ollamaReady = false;
        for (let attempt = 0; attempt < 10; attempt += 1) {
          if (await checkPortListening(11434, '127.0.0.1', 300)) {
            ollamaReady = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        if (ollamaReady) {
          console.log(
            `${COLORS.AISRV}[OLLAMA ] ✅ Máy chủ Local LLM Ollama đã sẵn sàng trên 127.0.0.1:11434` +
              `${modelsDir ? ` (OLLAMA_MODELS=${modelsDir})` : ''}${COLORS.RESET}`
          );
        } else {
          console.log(
            `${COLORS.YELLOW}[OLLAMA ] ⏳ Ollama đã được khởi chạy nền (127.0.0.1:11434${modelsDir ? `, OLLAMA_MODELS=${modelsDir}` : ''}), tiếp tục khởi động dịch vụ...${COLORS.RESET}`
          );
        }
      } catch {}
    } else {
      console.log(`${COLORS.AISRV}[OLLAMA ] ℹ️ Không phát hiện Ollama (AI Service sẽ chạy chế độ Rule-based / ML nội bộ — không bắt buộc).${COLORS.RESET}`);
    }
  } else {
    const { modelsDir } = resolveValidOllamaModelsDir();
    console.log(
      `${COLORS.AISRV}[OLLAMA ] ✅ Máy chủ Local LLM Ollama đang hoạt động sẵn sàng trên 127.0.0.1:11434` +
        `${modelsDir ? ` (OLLAMA_MODELS=${modelsDir})` : ''}${COLORS.RESET}`
    );
  }
}
if (needsStart(5004)) await ensureOllama();

// 1.7. Tự động kiểm tra node_modules và bản build dist/main.js (tự động build lại nếu src/ mới hơn dist/)
function getNewestMtimeMs(targetPath, ignoreDirs = new Set(['node_modules', '.git']), includeDirMtime = false) {
  if (!fs.existsSync(targetPath)) return 0;
  let newest = 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  if (includeDirMtime && stat.mtimeMs > newest) {
    newest = stat.mtimeMs;
  }
  const stack = [targetPath];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (ignoreDirs.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (includeDirMtime) {
          try {
            const dirMtime = fs.statSync(fullPath).mtimeMs;
            if (dirMtime > newest) newest = dirMtime;
          } catch {}
        }
        stack.push(fullPath);
      } else {
        try {
          const mtime = fs.statSync(fullPath).mtimeMs;
          if (mtime > newest) newest = mtime;
        } catch {}
      }
    }
  }
  return newest;
}

function runNpmStep(args, cwd, label) {
  const res = isWin
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], {
        cwd,
        stdio: 'inherit',
        shell: false,
      })
    : spawnSync('npm', args, {
        cwd,
        stdio: 'inherit',
        shell: false,
      });
  if (res.status !== 0) {
    console.error(`${COLORS.RED}[SYSTEM] ❌ Lỗi khi chạy "npm ${args.join(' ')}" cho ${label} (exit code ${res.status}).${COLORS.RESET}`);
    process.exit(res.status || 1);
  }
}

function ensureNodeServiceReady(serviceName, serviceDir, needsDistBuild = false) {
  const nmPath = path.join(serviceDir, 'node_modules');
  if (!fs.existsSync(nmPath)) {
    console.log(`${COLORS.SYSTEM}[SYSTEM] Đang cài đặt thư viện cho ${serviceName} (npm install)...${COLORS.RESET}`);
    runNpmStep(['install'], serviceDir, serviceName);
  }
  if (needsDistBuild) {
    const distDir = path.join(serviceDir, 'dist');
    const distMain = path.join(distDir, 'main.js');
    const distExists = fs.existsSync(distMain);
    let needsRebuild = forceRebuild || !distExists;
    let reason = forceRebuild ? '--rebuild' : 'chưa có dist/main.js';

    if (!needsRebuild) {
      // Bỏ qua tsconfig.tsbuildinfo để tránh bỏ sót bản build dist/*.js bị cũ hơn src/
      const distMtime = getNewestMtimeMs(distDir, new Set(['node_modules', '.git', 'tsconfig.tsbuildinfo']));
      const srcMtime = Math.max(
        getNewestMtimeMs(path.join(serviceDir, 'src'), undefined, true),
        getNewestMtimeMs(path.join(serviceDir, 'tsconfig.json')),
        getNewestMtimeMs(path.join(serviceDir, 'nest-cli.json')),
        getNewestMtimeMs(path.join(serviceDir, 'package.json'))
      );
      if (srcMtime > distMtime) {
        needsRebuild = true;
        reason = 'mã nguồn src/ mới hơn dist/';
      }
    }

    if (needsRebuild) {
      console.log(`${COLORS.SYSTEM}[SYSTEM] Đang biên dịch mã nguồn cho ${serviceName} (${reason})...${COLORS.RESET}`);
      fs.rmSync(distDir, { recursive: true, force: true });
      runNpmStep(['run', 'build'], serviceDir, serviceName);
      if (!fs.existsSync(distMain)) {
        console.error(`${COLORS.RED}[SYSTEM] ❌ Biên dịch ${serviceName} hoàn tất nhưng không tìm thấy dist/main.js.${COLORS.RESET}`);
        process.exit(1);
      }
      try {
        const now = new Date();
        fs.utimesSync(distMain, now, now);
      } catch {}
    }
  }
}

if (needsStart(5001)) ensureNodeServiceReady('1-identity-catalog-service', path.join(__dirname, 'services', '1-identity-catalog-service'), true);
if (needsStart(5002)) ensureNodeServiceReady('2-booking-service', path.join(__dirname, 'services', '2-booking-service'), true);
if (needsStart(5003)) ensureNodeServiceReady('3-payment-service', path.join(__dirname, 'services', '3-payment-service'), true);
if (needsStart(5000)) ensureNodeServiceReady('api-gateway', path.join(__dirname, 'api-gateway'), true);
if (needsStart(5173)) ensureNodeServiceReady('frontend', path.join(__dirname, 'frontend'));

// 1.8. Tự động tìm kiếm trình thông dịch Python phù hợp và kiểm tra gói thư viện cho 4-ai-service
const aiServiceDir = path.join(__dirname, 'services', '4-ai-service');

function testPythonExecutable(candidate) {
  try {
    const res = spawnSync(
      candidate,
      ['-c', 'import sys; print(sys.executable)'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
      return res.stdout.trim();
    }
  } catch {}
  return null;
}

function pythonHasCoreAiDeps(pythonExe) {
  try {
    const res = spawnSync(
      pythonExe,
      ['-c', "import importlib.util, sys; mods = ('fastapi', 'uvicorn', 'pydantic', 'pymssql', 'httpx', 'chromadb', 'psutil', 'PIL', 'qrcode', 'multipart', 'apscheduler'); sys.exit(0 if all(importlib.util.find_spec(m) is not None for m in mods) else 1)"],
      { stdio: 'ignore', windowsHide: true }
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

function resolvePythonCmd() {
  const venvCandidates = isWin
    ? [
        path.join(aiServiceDir, '.venv', 'Scripts', 'python.exe'),
        path.join(aiServiceDir, 'venv', 'Scripts', 'python.exe'),
      ]
    : [
        path.join(aiServiceDir, '.venv', 'bin', 'python'),
        path.join(aiServiceDir, 'venv', 'bin', 'python'),
      ];

  const pyInstallMgrCandidates = [];
  if (isWin && process.env.LOCALAPPDATA) {
    const pyRoot = path.join(process.env.LOCALAPPDATA, 'Python');
    if (fs.existsSync(pyRoot)) {
      try {
        for (const entry of fs.readdirSync(pyRoot, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            const exe = path.join(pyRoot, entry.name, 'python.exe');
            if (fs.existsSync(exe)) pyInstallMgrCandidates.push(exe);
          }
        }
      } catch {}
    }
  }

  const systemCandidates = isWin
    ? [
        'python',
        'py',
        'python3',
        ...pyInstallMgrCandidates,
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python314', 'python.exe'),
      ]
    : ['python3', 'python'];

  const candidates = [...venvCandidates, ...systemCandidates];
  const validPythons = [];
  const seen = new Set();

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue;
    const resolvedExe = testPythonExecutable(candidate);
    if (resolvedExe && !seen.has(resolvedExe.toLowerCase())) {
      seen.add(resolvedExe.toLowerCase());
      validPythons.push(resolvedExe);
      if (pythonHasCoreAiDeps(resolvedExe)) {
        return resolvedExe;
      }
    }
  }

  if (validPythons.length > 0) {
    return validPythons[0];
  }

  console.error(`${COLORS.RED}[SYSTEM] ❌ Không tìm thấy trình thông dịch Python hợp lệ trên máy (cần cho 4-ai-service).${COLORS.RESET}`);
  process.exit(1);
}

function ensurePythonServiceReady(pythonExe, serviceDir) {
  const checkScript = `
import importlib.util
required = [
    ("fastapi", "fastapi>=0.110.0"),
    ("uvicorn", "uvicorn[standard]>=0.28.0"),
    ("pydantic", "pydantic>=2.6.4"),
    ("httpx", "httpx"),
    ("dotenv", "python-dotenv"),
    ("pymssql", "pymssql"),
    ("jsonschema", "jsonschema"),
    ("pandas", "pandas"),
    ("numpy", "numpy"),
    ("sklearn", "scikit-learn"),
    ("joblib", "joblib"),
    ("chromadb", "chromadb"),
    ("sentence_transformers", "sentence-transformers"),
    ("jwt", "pyjwt"),
    ("psutil", "psutil"),
    ("PIL", "pillow"),
    ("qrcode", "qrcode[pil]>=7.4.2"),
    ("multipart", "python-multipart>=0.0.9"),
    ("apscheduler", "apscheduler>=3.10.4"),
]
missing = []
for mod, pkg in required:
    try:
        if importlib.util.find_spec(mod) is None:
            missing.append(pkg)
    except Exception:
        missing.append(pkg)
if missing:
    print(",".join(missing))
    raise SystemExit(1)
try:
    from fastapi import FastAPI
    FastAPI()
except Exception:
    print("fastapi>=0.115.0")
    raise SystemExit(1)
`;

  const checkRes = spawnSync(pythonExe, ['-c', checkScript], {
    cwd: serviceDir,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  if (checkRes.status !== 0) {
    const missingPkgs = (checkRes.stdout || '')
      .trim()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const missingList = missingPkgs.join(', ') || 'requirements.txt';
    console.log(`${COLORS.AISRV}[AI-SRV  ] Phát hiện thiếu hoặc xung đột thư viện Python (${missingList}). Đang tự động cài đặt...${COLORS.RESET}`);
    const reqFile = path.join(serviceDir, 'requirements.txt');
    const pipArgs = ['-m', 'pip', 'install'];
    const coreMissing = missingPkgs.some((p) =>
      ['uvicorn[standard]>=0.28.0', 'pymssql', 'chromadb', 'sentence-transformers'].includes(p)
    );
    if (missingPkgs.length > 0 && missingPkgs.length <= 10 && !coreMissing) {
      pipArgs.push(...missingPkgs);
    } else if (fs.existsSync(reqFile)) {
      pipArgs.push('-r', reqFile, 'psutil');
    } else {
      pipArgs.push(...missingPkgs, 'psutil');
    }
    const installRes = spawnSync(pythonExe, pipArgs, {
      cwd: serviceDir,
      stdio: 'inherit',
    });
    if (installRes.status !== 0) {
      console.error(`${COLORS.RED}[AI-SRV  ] ❌ Cài đặt thư viện Python cho 4-ai-service thất bại (exit code ${installRes.status}).${COLORS.RESET}`);
      process.exit(installRes.status || 1);
    }
    const recheckRes = spawnSync(pythonExe, ['-c', checkScript], {
      cwd: serviceDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (recheckRes.status !== 0) {
      console.error(`${COLORS.RED}[AI-SRV  ] ❌ Sau khi cài đặt vẫn thiếu gói Python: ${(recheckRes.stdout || recheckRes.stderr || '').trim()}${COLORS.RESET}`);
      process.exit(1);
    }
  }
}

const pythonCmd = needsStart(5004) ? resolvePythonCmd() : null;
if (pythonCmd) {
  console.log(`${COLORS.AISRV}[AI-SRV  ] Sử dụng Python: ${pythonCmd}${COLORS.RESET}`);
  ensurePythonServiceReady(pythonCmd, aiServiceDir);
}

// Đường dẫn Vite CLI trực tiếp giúp khởi chạy nhanh và dừng sạch không qua cmd.exe hay vite.ps1
const frontendDir = path.join(__dirname, 'frontend');
const viteBinJs = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');

// Định nghĩa các dịch vụ cần chạy
const SERVICES = [
  {
    tag: 'IDENTITY',
    name: 'Identity & Catalog',
    url: 'http://localhost:5001',
    port: 5001,
    color: COLORS.IDENTITY,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '1-identity-catalog-service'),
    shell: false,
  },
  {
    tag: 'BOOKING ',
    name: 'Booking Service',
    url: 'http://localhost:5002',
    port: 5002,
    color: COLORS.BOOKING,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '2-booking-service'),
    shell: false,
  },
  {
    tag: 'PAYMENT ',
    name: 'Payment Service',
    url: 'http://localhost:5003',
    port: 5003,
    color: COLORS.PAYMENT,
    cmd: process.execPath,
    args: ['dist/main.js'],
    cwd: path.join(__dirname, 'services', '3-payment-service'),
    shell: false,
  },
  {
    tag: 'AI-SRV  ',
    name: 'AI Service (FastAPI)',
    url: 'http://localhost:5004/docs',
    port: 5004,
    color: COLORS.AISRV,
    cmd: pythonCmd,
    args: ['-u', '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '5004'],
    cwd: aiServiceDir,
    shell: false,
  },
  {
    tag: 'GATEWAY ',
    name: 'API Gateway',
    url: 'http://localhost:5000 (Swagger: http://localhost:5000/api/docs)',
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
        name: 'Web Frontend (Vite)',
        url: 'http://localhost:5173',
        port: 5173,
        color: COLORS.FRONTEND,
        cmd: process.execPath,
        args: [viteBinJs, '--strictPort'],
        cwd: frontendDir,
        shell: false,
      }
    : {
        tag: 'FRONTEND',
        name: 'Web Frontend (Vite)',
        url: 'http://localhost:5173',
        port: 5173,
        color: COLORS.FRONTEND,
        cmd: isWin ? 'cmd.exe' : 'npm',
        args: isWin ? ['/c', 'npm run dev -- --strictPort'] : ['run', 'dev', '--', '--strictPort'],
        cwd: frontendDir,
        shell: false,
      },
].filter(service => TARGET_PORTS.includes(service.port));

const activeProcesses = new Map();
function releaseService(port) {
  reservations.get(port)?.();
  reservations.delete(port);
}
const serviceState = new Map();
let isShuttingDown = false;
const MAX_FAST_CRASHES = 3;
const FAST_CRASH_WINDOW_MS = 10000;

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
  stream.on('end', () => {
    if (buf.trim()) {
      logPrefixed(tag, color, buf);
      buf = '';
    }
  });
}

const hfSbertSnapshotsDir = path.join(
  os.homedir(),
  '.cache',
  'huggingface',
  'hub',
  'models--keepitreal--vietnamese-sbert',
  'snapshots'
);
const hasLocalHfSbertCache = (() => {
  try {
    return fs.existsSync(hfSbertSnapshotsDir) && fs.readdirSync(hfSbertSnapshotsDir).length > 0;
  } catch {
    return false;
  }
})();

// 2. Khởi chạy từng dịch vụ (kèm cơ chế tự động khởi động lại có giới hạn chống vòng lặp crash)
function startService(s) {
  const state = serviceState.get(s.port) || { fastCrashes: 0, failedPermanently: false, lastExitCode: null };
  serviceState.set(s.port, state);
  const startedAt = Date.now();

  try {
    const childEnv = {
      ...process.env,
      FORCE_COLOR: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    };
    if (s.port === 5004 && hasLocalHfSbertCache && process.env.HF_HUB_OFFLINE === undefined) {
      childEnv.HF_HUB_OFFLINE = '1';
      childEnv.TRANSFORMERS_OFFLINE = '1';
    }

    const child = spawn(s.cmd, s.args, {
      cwd: s.cwd,
      shell: s.shell,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnv,
    });

    activeProcesses.set(s.port, { tag: s.tag, process: child });

    attachStream(child.stdout, s.tag, s.color);
    attachStream(child.stderr, s.tag, s.color);

    child.on('error', (err) => {
      activeProcesses.delete(s.port);
      releaseService(s.port);
      state.failedPermanently = true;
      state.lastExitCode = err.message;
      console.error(`${COLORS.RED}[${s.tag}] ❌ Lỗi khởi chạy: ${err.message}${COLORS.RESET}`);
    });

    child.on('exit', (code) => {
      activeProcesses.delete(s.port);
      if (isShuttingDown) return;
      state.lastExitCode = code;
      if (code === 0 || code === null) {
        state.failedPermanently = true;
        releaseService(s.port);
      } else {
        const ranMs = Date.now() - startedAt;
        if (ranMs < FAST_CRASH_WINDOW_MS) {
          state.fastCrashes += 1;
        } else {
          state.fastCrashes = 1;
        }

        if (state.fastCrashes >= MAX_FAST_CRASHES) {
          state.failedPermanently = true;
          releaseService(s.port);
          console.error(
            `${COLORS.RED}[${s.tag}] ❌ Tiến trình liên tục dừng (code ${code}) ${state.fastCrashes} lần liên tiếp. Ngừng tự khởi động lại — vui lòng kiểm tra log phía trên.${COLORS.RESET}`
          );
          return;
        }

        console.warn(
          `${s.color}[${s.tag}] Tiến trình dừng (code ${code}), tự động khởi động lại sau 2s (${state.fastCrashes}/${MAX_FAST_CRASHES})...${COLORS.RESET}`
        );
        setTimeout(async () => {
          if (isShuttingDown) return;
          if (await checkPortListening(s.port)) {
            releaseService(s.port);
            console.warn(`[${s.tag}] Cổng ${s.port} đã được sử dụng, bỏ qua khởi động lại.`);
            return;
          }
          if (!isShuttingDown) startService(s);
        }, 2000);
      }
    });
  } catch (err) {
    state.failedPermanently = true;
    releaseService(s.port);
    state.lastExitCode = err.message;
    console.error(`${COLORS.RED}[${s.tag}] ❌ Lỗi: ${err.message}${COLORS.RESET}`);
  }
}

// Wait for the actual SPORTY responses, including the database-backed gateway route.
async function waitForServices() {
  const deadline = Date.now() + 180_000;
  // The AI model may take a minute to load. It is independent of booking and SQL access.
  const pending = new Set(TARGET_PORTS.filter(port => port !== 5004));
  while (Date.now() < deadline) {
    await Promise.all([...pending].map(async port => {
      if (serviceState.get(port)?.failedPermanently) {
        throw new Error(`Không khởi động được dịch vụ :${port}. Xem lỗi phía trên.`);
      }
      if (await isSportyService(port)) pending.delete(port);
    }));
    if (!pending.size && await canReadFields()) return;
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  if (pending.size) throw new Error(`Chờ quá lâu trên cổng ${[...pending].join(', ')}.`);
  throw new Error('Gateway chưa đọc được /api/fields. Kiểm tra Identity và SQL Server.');
}

function openBrowser() {
  try {
    if (isWin) {
      execSync('cmd /c start "" "http://localhost:5173"', { stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      execSync('open http://localhost:5173', { stdio: 'ignore' });
    } else {
      execSync('xdg-open http://localhost:5173', { stdio: 'ignore' });
    }
  } catch {}
}

function launchAndroid() {
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'mobile', 'start-android.ps1'),
    '-ServerUrl', 'http://10.0.2.2:5000',
  ];
  if (cliArgs.includes('--skip-build')) args.push('-SkipBuild');
  const android = spawn(resolvePowerShellExe(), args, { cwd: __dirname, stdio: 'inherit' });
  android.on('error', error => {
    console.error(`[SPORTY] Không thể chạy PowerShell: ${error.message}`);
    cleanupAndExit(1);
  });
  android.on('exit', code => {
    if (code !== 0) cleanupAndExit(code || 1);
  });
}

// Only stop children owned by this launcher. Never terminate a listener by port.
function cleanupAndExit(code = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  for (const { process: child } of activeProcesses.values()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    if (isWin) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  }
  process.exit(code);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
  process.on(signal, () => cleanupAndExit());
}

try {
  for (const service of SERVICES) {
    if (needsStart(service.port)) startService(service);
  }
  await waitForServices();
} catch (error) {
  console.error(`[SPORTY] ${error.message}`);
  cleanupAndExit(1);
}
releaseStartup();

for (const service of SERVICES) {
  if (service.port === 5004 && !await isSportyService(service.port)) {
    console.log('[SPORTY] AI :5004 chưa sẵn sàng. Vẫn có thể xem và đặt sân.');
    continue;
  }
  const label = running.has(service.port) ? 'DÙNG CHUNG' : 'ĐÃ BẬT';
  console.log(`${COLORS.GREEN}[${label}]${COLORS.RESET} ${service.name}  ${service.url}`);
}
console.log('[SPORTY] Gateway đã đọc được dữ liệu sân từ SQL Server.');
if (activeProcesses.size) {
  console.log(`[SPORTY] Giữ mở terminal này. Ctrl+C dừng các dịch vụ do terminal này chạy (${[...activeProcesses.keys()].join(', ')}).`);
}

if (mobile) launchAndroid();
if (!noOpen) openBrowser();
