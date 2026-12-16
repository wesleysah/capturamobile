const byId = id => document.getElementById(id);
const ui = {
  login: byId('login'), loginForm: byId('login-form'), loginMessage: byId('login-message'),
  workspace: byId('workspace'), signout: byId('signout'), form: byId('capture-form'),
  input: byId('url'), paste: byId('paste'), submit: byId('submit'), result: byId('result'),
  message: byId('message'), progress: byId('progress'), download: byId('download'),
};
let pollTimer;
let revision = 0;
const jobKey = 'captura-current-job';

async function api(path, data) {
  const response = await fetch(path, data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.message || 'Não foi possível concluir. Tente de novo.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function view(authenticated, privateAccess = true) {
  ui.login.hidden = authenticated;
  ui.workspace.hidden = !authenticated;
  ui.signout.hidden = !authenticated || !privateAccess;
}

function status(state, text, percent) {
  ui.result.hidden = false;
  ui.result.dataset.state = state;
  ui.message.textContent = text;
  ui.progress.hidden = state !== 'working';
  if (Number.isFinite(percent)) ui.progress.value = percent;
  else ui.progress.removeAttribute('value');
  ui.download.hidden = state !== 'ready';
  ui.submit.disabled = state === 'working';
}

function restoreJob() {
  const id = localStorage.getItem(jobKey);
  if (id) {
    status('working', 'Consultando o vídeo…');
    watch(id, ++revision);
  }
}

function failed(error) {
  if (error.status === 404) localStorage.removeItem(jobKey);
  if (error.status === 401) {
    view(false);
    ui.loginMessage.textContent = 'Entre novamente para continuar.';
  }
  status('error', error.message);
}

async function watch(id, expectedRevision) {
  try {
    const job = await api('/api/job/' + id);
    if (expectedRevision !== revision) return;
    if (job.state === 'ready') {
      ui.download.href = '/arquivo/' + id;
      const size = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(job.bytes / 1_000_000);
      status('ready', 'Vídeo pronto · ' + job.width + ' × ' + job.height + ' · ' + size + ' MB');
    } else if (job.state === 'error') {
      status('error', job.message);
    } else {
      status('working', job.message, job.percent);
      pollTimer = setTimeout(() => watch(id, expectedRevision), 1250);
    }
  } catch (error) {
    if (expectedRevision === revision) failed(error);
  }
}

ui.form.addEventListener('submit', async event => {
  event.preventDefault();
  clearTimeout(pollTimer);
  const expectedRevision = ++revision;
  status('working', 'Verificando o link…');
  try {
    const { id } = await api('/api/job', { url: ui.input.value.trim() });
    if (expectedRevision === revision) {
      localStorage.setItem(jobKey, id);
      watch(id, expectedRevision);
    }
  } catch (error) {
    if (expectedRevision === revision) failed(error);
  }
});

ui.paste.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    ui.input.value = text.trim();
  } catch {
    if (!ui.submit.disabled) status('info', 'Toque e segure no campo do link e escolha Colar.');
  }
  ui.input.focus();
});

ui.loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  ui.loginMessage.textContent = '';
  const button = ui.loginForm.querySelector('button');
  button.disabled = true;
  try {
    const password = byId('password');
    await api('/api/login', { password: password.value });
    password.value = '';
    view(true);
    restoreJob();
  } catch (error) {
    ui.loginMessage.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

ui.signout.addEventListener('click', async () => {
  try {
    await api('/api/logout', {});
    clearTimeout(pollTimer);
    revision++;
    localStorage.removeItem(jobKey);
    ui.input.value = '';
    ui.download.removeAttribute('href');
    ui.result.hidden = true;
    ui.submit.disabled = false;
    view(false);
  } catch (error) {
    failed(error);
  }
});

api('/api/session').then(({ authenticated, privateAccess }) => {
  view(authenticated, privateAccess);
  if (authenticated) restoreJob();
}).catch(error => {
  view(true, false);
  failed(error);
});
