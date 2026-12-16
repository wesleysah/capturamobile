import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8080);
const password = process.env.APP_PASSWORD || '';
const secureCookie = process.env.COOKIE_SECURE !== '0';
const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? '.venv/Scripts/python.exe' : 'python3');
const maxBytes = 1_000_000_000;
const fileLifetime = 60 * 60 * 1000;
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const domains = [
  'youtube.com', 'youtu.be', 'instagram.com', 'tiktok.com', 'facebook.com',
  'fb.watch', 'x.com', 'twitter.com', 'vimeo.com', 'dailymotion.com', 'dai.ly',
  'reddit.com', 'redd.it', 'twitch.tv', 'pinterest.com', 'pin.it', 'threads.com',
  'threads.net', 'snapchat.com', 'kwai.com', 'bsky.app',
];
const directMediaHosts = new Set(['download.blender.org', 'upload.wikimedia.org', 'media.w3.org']);
const directMediaPath = /\.(?:mp4|webm|mov|ogv|m4v)$/i;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.webmanifest', ['app.webmanifest', 'application/manifest+json']],
  ['/icon.png', ['icon.png', 'image/png']],
]);
const apiHeaders = { 'content-type': 'application/json; charset=utf-8' };
const digest = value => createHash('sha256').update(value).digest();
const passwordDigest = digest(password);
const sessions = new Map();
const jobs = new Map();
let failures = [];
let activeJob = null;

if ((!password && !['localhost', '127.0.0.1', '::1'].includes(host)) ||
    (password && password.length < 12)) {
  console.error('Para abrir na rede, defina APP_PASSWORD com pelo menos 12 caracteres.');
  process.exit(1);
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, payload, headers = {}) {
  response.writeHead(status, { ...apiHeaders, ...headers });
  response.end(JSON.stringify(payload));
}

function session(request) {
  if (!password) return 'local';
  const token = /(?:^|;\s*)captura=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '')?.[1];
  return token && sessions.get(token) > Date.now() ? token : undefined;
}

function cookie(token, maxAge) {
  return 'captura=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge +
    (secureCookie ? '; Secure' : '');
}

async function jsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Envie os dados em JSON.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 8192) {
      request.resume();
      throw new RequestError(413, 'Link muito longo.');
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new RequestError(400, 'Dados inválidos.');
  }
}

function validUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /\s/.test(value)) return;
  try {
    const url = new URL(value);
    const platform = domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
    const directMedia = directMediaHosts.has(url.hostname) && directMediaPath.test(url.pathname);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && (platform || directMedia)) {
      return url.href;
    }
  } catch {
    return;
  }
}

function runExtractor(job, url) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [
      '-m', 'yt_dlp', '--ignore-config', '--no-cache-dir', '--no-playlist', '--playlist-items', '1',
      '--match-filter', '!is_live', '--socket-timeout', '20', '--retries', '2', '--fragment-retries', '2',
      '--js-runtimes', 'node', '--newline', '--progress', '--progress-template', 'download:captura:%(progress._percent_str)s',
      '--format', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv', '--max-filesize', String(maxBytes),
      '--no-simulate', '--print', 'after_move:captura-file:%(filepath)j', '--output', join(job.dir, 'video.%(ext)s'), '--', url,
    ], { windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });

    let output = '';
    let stderr = '';
    let leftover = '';
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') {
        const kill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        kill.on('error', () => child.kill());
      } else if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
      }
    }, 15 * 60 * 1000);

    child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (leftover + chunk).split(/\r?\n/);
      leftover = lines.pop().slice(-8192);
      for (const line of lines) {
        if (line.startsWith('captura-file:')) output = line.slice(13);
        const progress = /^captura:\s*(\d+(?:\.\d+)?)%/.exec(line);
        if (progress) {
          job.percent = Math.min(99, Math.max(job.percent || 0, Number(progress[1])));
          job.message = job.percent === 99 ? 'Finalizando o arquivo…' : 'Baixando o vídeo…';
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
    child.on('error', error => {
      clearTimeout(timeout);
      reject(new Error(error.code === 'ENOENT' ? 'O extrator de vídeo ainda precisa ser instalado no servidor.' : 'O extrator não iniciou.'));
    });
    child.on('close', code => {
      clearTimeout(timeout);
      if (timedOut) return reject(new Error('O vídeo demorou demais. Tente um link mais curto.'));
      if (code !== 0) {
        if (/No module named yt_dlp|ffmpeg not found/i.test(stderr)) {
          return reject(new Error('O servidor ainda precisa do yt-dlp e do FFmpeg.'));
        }
        if (/sign in|log in|login required|cookies are|confirm you.re not a bot/i.test(stderr)) {
          return reject(new Error('A plataforma pediu login ou verificação para este vídeo. Tente outro link público.'));
        }
        if (/HTTP Error (403|429)|HTTP status (403|429)/i.test(stderr)) {
          return reject(new Error('A plataforma recusou o acesso ao vídeo a partir do servidor. Tente outro link público.'));
        }
        if (/SSL:|CERTIFICATE_VERIFY_FAILED/i.test(stderr)) {
          return reject(new Error('O servidor não conseguiu estabelecer uma conexão segura com a origem do vídeo.'));
        }
        if (/requested format is not available|no video formats/i.test(stderr)) {
          return reject(new Error('A plataforma não ofereceu uma versão de vídeo que o Captura possa salvar.'));
        }
        return reject(new Error('Não foi possível preparar este vídeo. Confirme se o link abre sem login ou tente outro.'));
      }
      try {
        resolve(JSON.parse(output || (leftover.startsWith('captura-file:') ? leftover.slice(13) : 'null')));
      } catch {
        reject(new Error('Não foi possível localizar o vídeo gerado.'));
      }
    });
  });
}

async function processJob(job, url) {
  try {
    job.dir = await mkdtemp(join(tmpdir(), 'captura-mobile-'));
    const output = await runExtractor(job, url);
    const files = await readdir(job.dir);
    const name = files.find(file => join(job.dir, file) === output && /^video\.(mp4|mkv|webm|mov|flv|avi|m4v|ogv|ts|3gp)$/.test(file));
    if (!name) throw new Error('Sem vídeo disponível. Confira se é um link avulso e se o arquivo cabe no limite de 1 GB.');
    const path = join(job.dir, name);
    const { size } = await stat(path);
    if (size > maxBytes) throw new Error('O arquivo original excede o limite de 1 GB desta instalação.');
    const { stdout } = await exec('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
      '-of', 'json', path,
    ], { timeout: 20_000, windowsHide: true }).catch(() => {
      throw new Error('O servidor não conseguiu conferir a resolução do vídeo. Verifique o FFmpeg.');
    });
    const video = JSON.parse(stdout).streams?.[0];
    if (!video?.width || !video?.height) throw new Error('O arquivo retornado não contém um vídeo válido.');
    Object.assign(job, { state: 'ready', name, path, bytes: size, width: video.width, height: video.height });
  } catch (error) {
    job.state = 'error';
    job.message = error instanceof SyntaxError ? 'Não foi possível ler o arquivo de vídeo.' : error.message;
    if (job.dir) await rm(job.dir, { recursive: true, force: true }).catch(() => {});
  } finally {
    job.expires = Date.now() + fileLifetime;
    activeJob = null;
  }
}

function expireFiles() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.expires <= now && !job.readers) {
      jobs.delete(id);
      if (job.dir) rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  for (const [token, until] of sessions) {
    if (until <= now) sessions.delete(token);
  }
}

setInterval(expireFiles, 60_000).unref();

async function route(request, response) {
  const path = request.url.split('?')[0];
  const method = request.method;
  const owner = session(request);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");

  if (method === 'GET' && staticFiles.has(path)) {
    const [name, mime] = staticFiles.get(path);
    const content = await readFile(new URL('./public/' + name, import.meta.url));
    response.writeHead(200, { 'Content-Type': mime });
    response.end(content);
    return;
  }
  if (method === 'GET' && path === '/healthz') {
    return send(response, 200, { status: 'ok' });
  }
  if (method === 'GET' && path === '/api/session') {
    return send(response, 200, { authenticated: Boolean(owner), privateAccess: Boolean(password) });
  }
  if (method === 'POST' && path === '/api/login') {
    failures = failures.filter(time => time > Date.now() - 60_000);
    if (failures.length >= 8) throw new RequestError(429, 'Aguarde um minuto antes de tentar de novo.');
    const body = await jsonBody(request);
    if (typeof body.password !== 'string' || !timingSafeEqual(digest(body.password), passwordDigest)) {
      failures.push(Date.now());
      throw new RequestError(401, 'Senha incorreta.');
    }
    expireFiles();
    if (sessions.size >= 30) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString('hex');
    if (owner) sessions.delete(owner);
    sessions.set(token, Date.now() + sessionLifetime);
    return send(response, 200, { authenticated: true }, { 'Set-Cookie': cookie(token, sessionLifetime / 1000) });
  }
  if (!owner) throw new RequestError(401, 'Entre para continuar.');
  if (method === 'POST' && path === '/api/logout') {
    await jsonBody(request);
    sessions.delete(owner);
    return send(response, 200, {}, { 'Set-Cookie': cookie('', 0) });
  }
  if (method === 'POST' && path === '/api/job') {
    const { url } = await jsonBody(request);
    const link = validUrl(url);
    if (!link) throw new RequestError(400, 'Cole um link HTTPS de uma plataforma compatível.');
    if (activeJob) throw new RequestError(409, 'Já tem um vídeo em processamento. Aguarde e tente novamente.');
    expireFiles();
    if (jobs.size >= 4) {
      const oldest = [...jobs.values()].find(job => !job.readers);
      if (!oldest) throw new RequestError(409, 'Aguarde o fim dos downloads em andamento.');
      jobs.delete(oldest.id);
      if (oldest.dir) rm(oldest.dir, { recursive: true, force: true }).catch(() => {});
    }
    const job = { id: randomUUID(), owner, state: 'working', message: 'Verificando o link…' };
    jobs.set(job.id, job);
    activeJob = job.id;
    void processJob(job, link);
    return send(response, 202, { id: job.id });
  }
  const match = /^\/(api\/job|arquivo)\/([a-f0-9-]{36})$/.exec(path);
  if (method === 'GET' && match) {
    const job = jobs.get(match[2]);
    if (!job || job.owner !== owner || job.expires <= Date.now()) {
      throw new RequestError(404, 'O arquivo expirou ou não está disponível nesta sessão.');
    }
    if (match[1] === 'api/job') {
      const { state, message, percent, width, height, bytes } = job;
      return send(response, 200, { state, message, percent, width, height, bytes });
    }
    if (job.state !== 'ready') throw new RequestError(409, 'O vídeo ainda não está pronto.');
    job.readers = (job.readers ?? 0) + 1;
    try {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': job.bytes,
        'Content-Disposition': 'attachment; filename="captura.' + job.name.split('.').at(-1) + '"',
      });
      await pipeline(createReadStream(job.path), response);
    } finally {
      job.readers--;
    }
    return;
  }
  throw new RequestError(404, 'Página não encontrada.');
}

createServer((request, response) => route(request, response).catch(error => {
  if (response.headersSent || response.destroyed) return;
  send(response, error.status || 500, { message: error.status ? error.message : 'Falha no servidor. Tente novamente.' });
})).listen(port, host, () => console.log('Captura na porta ' + port));
